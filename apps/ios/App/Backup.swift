import BackgroundTasks
import Engine
import Network
import os
import Photos
import SwiftUI
import UniformTypeIdentifiers

/**
 * The backup. The phone itself sends photos while the app is closed (Uploads/):
 * that needs the whole library and a real phone. While the app is open, and when
 * iOS gives it time, this sends what is left, the long videos above all. Both ask
 * the server what is there, so a photo that both send is one photo.
 */
@MainActor @Observable final class Backup {
    enum State: Equatable { case off, idle, sending, waiting(String), needs(String) }
    static let task = "app.pixelroll.ios.backup"
    /** A video this large waits for the charger, unless someone asked for it now. */
    nonisolated static let large: Int64 = 200 << 20

    nonisolated private static let log = Logger(subsystem: "app.pixelroll.ios", category: "backup")
    private(set) var state = State.off
    private(set) var name = ""
    private(set) var sent: Int64 = 0
    private(set) var size: Int64 = 0
    @ObservationIgnored private unowned let model: Model
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private let path = NWPathMonitor()
    @ObservationIgnored private var way: NWPath?

    init(_ m: Model) {
        model = m
        UIDevice.current.isBatteryMonitoringEnabled = true
        path.pathUpdateHandler = { p in DispatchQueue.main.async { MainActor.assumeIsolated { let had = self.way?.status; self.way = p; if had != nil, had != .satisfied, p.status == .satisfied { self.model.catchUp(); self.start() } } } }
        path.start(queue: .global(qos: .utility))
    }

    /** From 0 to 1, of what is to be safe; nil while there is no backup. */
    var share: Double? {
        guard model.settings.backup, model.account != nil else { return nil }
        let all = model.counts.safe + model.counts.unsafe + model.counts.onlyHere
        return all == 0 ? 1 : Double(model.counts.safe) / Double(all)
    }
    var line: String {
        switch state {
        case .off: "Off"
        case .idle: model.counts.onlyHere == 0 ? "All sent" : "\(model.counts.onlyHere.formatted()) not sent yet, tried again by itself"
        case .sending: "\(model.counts.onlyHere.formatted()) on their way"
        case let .waiting(s), let .needs(s): s
        }
    }

    func turn(_ on: Bool) {
        if on, Servers.trial { return }
        model.settings.backup = on
        // Refused where the app has only part of the library, and in a simulator. The app's own way goes on then.
        if on, Phone.access != .all { try? PHPhotoLibrary.shared().setUploadJobExtensionEnabled(false) } else { try? PHPhotoLibrary.shared().setUploadJobExtensionEnabled(on) }
        if on { start() } else { stop() }
    }
    func stop() { work?.cancel(); work = nil; state = .off }

    /** `asked`: somebody pressed the button. Large videos go too then, and what failed is tried at once. */
    func start(asked: Bool = false) {
        guard !Servers.trial, model.settings.backup, let a = model.account, let api = model.api else { state = .off; return }
        guard a.hasStorage, let library = a.library else { state = .needs("Connect storage first"); return }
        if asked { model.store.tryAgain(); work?.cancel(); work = nil }
        if work != nil { return }
        work = Task { [self] in await run(api, a, library, asked); if !Task.isCancelled { work = nil } }
        Backup.plan()
    }

    /** Why nothing is sent just now, or nil. */
    func hold(_ asked: Bool) -> String? {
        guard let way else { return nil }
        if way.status != .satisfied { return "Waiting for a network" }
        if way.isExpensive || way.isConstrained, model.settings.wifiOnly, !asked { return "Waiting for Wi-Fi" }
        return nil
    }

    private func run(_ api: Api, _ a: Account, _ library: String, _ asked: Bool) async {
        let store = model.store, up = Uploader(api, org: a.org, library: library, device: Account.device)
        var later = Set<String>()
        while !Task.isCancelled {
            if let h = hold(asked) { state = .waiting(h); return }
            guard let d = store.due(not: later).first else { state = later.isEmpty ? .idle : .waiting("Long videos wait for the charger"); model.catchUp(); again(); return }
            let asset = model.pictures.asset(d.id)
            // Hidden in Apple's Photos: the copy in the app goes.
            if asset == nil, Locked.film(d.id) == nil { later.insert(d.id); continue }
            state = .sending
            do {
                let f: DiskFile
                if let asset { f = try await Backup.file(asset) } else if let own = try Locked.original(d.id) { f = own } else { throw NoFile() }
                defer { try? FileManager.default.removeItem(at: f.url.deletingLastPathComponent()) }
                if f.size > Backup.large, model.settings.largeCharging, !asked, UIDevice.current.batteryState == .unplugged { later.insert(d.id); continue }
                name = f.name; sent = 0; size = f.size
                let sum = try await Task.detached { try sha1(f) }.value
                let had = store.hashed(d.id, sum)
                if had.there || had.removed { continue }
                let r = try await up.send(f, sha1: sum) { n in DispatchQueue.main.async { MainActor.assumeIsolated { self.sent = n } } }
                store.sent(d.id, r.asset, sha1: sum)
            } catch is CancellationError { return } catch is NoNetwork {
                state = .waiting("Waiting for a network"); return
            } catch let e as ApiError where e.signedOut {
                state = .needs("Sign in again"); return
            } catch {
                #if DEBUG
                Backup.log.error("not sent: \(String(describing: error), privacy: .public)")
                #endif
                let code = (error as? ApiError)?.code ?? (error as? UploadEnded)?.code ?? "changed"
                store.failed(d.id, code, next: Date().addingTimeInterval(min(86_400, 60 * pow(4, Double(min(d.tries, 6))))))
                // Nothing else would go either.
                if ["storage_full", "quota_exceeded", "no_storage", "storage_unavailable"].contains(code) { state = .needs(code == "storage_unavailable" ? "Your storage does not answer" : "Your storage is full"); return }
            }
        }
    }

    /** What failed is tried again while the app is open, too. */
    private func again() {
        if model.store.due(now: Date().addingTimeInterval(3600)).isEmpty { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 61) { [weak self] in self?.start() }
    }

    /** The first photo as it came from the camera: edits are kept beside it by the phone. */
    nonisolated private static func file(_ a: PHAsset) async throws -> DiskFile {
        let all = PHAssetResource.assetResources(for: a)
        guard let r = all.first(where: { $0.type == .photo || $0.type == .video }) else { throw NoFile() }
        let dir = FileManager.default.temporaryDirectory.appending(path: "up-\(UUID().uuidString)"), to = dir.appending(path: "file")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let o = PHAssetResourceRequestOptions()
        o.isNetworkAccessAllowed = true
        do { try await PHAssetResourceManager.default().writeData(for: r, toFile: to, options: o) } catch { try? FileManager.default.removeItem(at: dir); throw NoNetwork() }
        return DiskFile(url: to, name: r.originalFilename, type: UTType(r.uniformTypeIdentifier)?.preferredMIMEType ?? "application/octet-stream", taken: a.creationDate ?? Date(), folder: nil, deviceAssetId: a.localIdentifier)
    }
    struct NoFile: Error {}

    // iOS gives it time at night, on the charger

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: task, using: .main) { t in
            MainActor.assumeIsolated {
                let b = Model.shared.backup
                b.start()
                let w = b.work
                t.expirationHandler = { w?.cancel() }
                Task { await w?.value; plan(); t.setTaskCompleted(success: true) }
            }
        }
    }
    static func plan() {
        let r = BGProcessingTaskRequest(identifier: task)
        r.requiresNetworkConnectivity = true
        r.requiresExternalPower = false
        try? BGTaskScheduler.shared.submit(r)
    }
}
