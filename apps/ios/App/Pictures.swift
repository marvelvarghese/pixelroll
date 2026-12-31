import Engine
import Photos
import UIKit
import UniformTypeIdentifiers

/** The phone's own records of its photos, by id. Read once for all of them, so that no tile has to ask for its own while the wall runs; from any thread. */
final class Assets: @unchecked Sendable {
    static let shared = Assets()
    private let lock = NSLock()
    private var all = [String: PHAsset]()
    subscript(_ id: String) -> PHAsset? { lock.withLock { all[id] } }
    func put(_ some: [PHAsset]) { lock.withLock { for a in some { all[a.localIdentifier] = a } } }
    /** Every photo there is: what is not among them is gone. */
    func become(_ some: [String: PHAsset]) { let had = lock.withLock { () -> [String: PHAsset] in let h = all; all = some; return h }; _ = had.count }
    func drop(_ ids: Set<String>) { lock.withLock { for id in ids { all[id] = nil } } }
}

/** Whether a finger, or what it set going, moves something. Work that can wait does. */
enum Calm {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var last = 0.0
    static func stir() { lock.withLock { last = CACurrentMediaTime() } }
    static var now: Bool { lock.withLock { CACurrentMediaTime() - last > 0.35 } }
    /** Not on the main thread. For whoever cannot wait for ever, not longer than `most` seconds. */
    static func wait(_ most: Double = .infinity) { let from = CACurrentMediaTime(); while !now, CACurrentMediaTime() - from < most { Thread.sleep(forTimeInterval: 0.1) } }
}

/**
 * Gets the pictures. The phone's come from PhotoKit at the size they are drawn;
 * those that are only on storage from the server, and then they stay on the phone.
 * What is in memory already, at whatever size, is there at once, and before that
 * a very small one from the database, so that a tile is never empty.
 */
@MainActor final class Pictures {
    private let store: Store
    private let images = PHCachingImageManager()
    private let ready = NSCache<NSString, UIImage>()
    /** The largest there is of each, whatever it was asked for. */
    private let any = NSCache<NSString, UIImage>()
    private let assets = Assets.shared
    private let ahead = DispatchQueue(label: "ahead", qos: .userInitiated)
    private let disk: URL
    /** Of photos that are no longer on the phone: iOS may not take these away. */
    private let kept: URL
    /** A finger is on the wall: nothing is fetched until it is gone. */
    var touched = false
    private var filling = false
    private let making = DispatchQueue(label: "tiny", qos: .utility)
    private var made = Set<String>()
    /** Where the library's pictures come from; nil while nobody is signed in. */
    var server: (api: Api, org: String)?

    init(_ store: Store) {
        self.store = store
        // A few screens there and back; what iOS needs it takes away from these first.
        ready.countLimit = 2000
        ready.totalCostLimit = Int(min(320 << 20, ProcessInfo.processInfo.physicalMemory / 24))
        any.countLimit = 5000
        any.totalCostLimit = 60 << 20
        disk = URL.cachesDirectory.appending(path: "pictures")
        kept = URL.applicationSupportDirectory.appending(path: "kept")
        for d in [disk, kept] { try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        var k = kept, v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? k.setResourceValues(v)
    }

    /** Before the phone's own file goes: a picture for the wall and one for the whole screen stay. How many bytes they are, or nil where one could not be made. */
    func keep(_ id: String, as asset: String) async -> Int64? {
        guard let a = self.asset(id) else { return nil }
        let there = store.editThere(asset)
        var all: Int64 = 0
        for (part, side) in [("preview", 2000.0), ("thumbnail", 420.0)] {
            let o = PHImageRequestOptions()
            o.deliveryMode = .highQualityFormat; o.resizeMode = .exact; o.isNetworkAccessAllowed = true
            let i: UIImage? = await withCheckedContinuation { c in images.requestImage(for: a, targetSize: CGSize(width: side, height: side), contentMode: .aspectFit, options: o) { i, _ in c.resume(returning: i) } }
            guard let i, let d = await Task.detached(operation: { i.jpegData(compressionQuality: 0.8) }).value else { return nil }
            do { try d.write(to: kept.appending(path: Pictures.name(asset, there, part)), options: .atomic) } catch { return nil }
            all += Int64(d.count)
        }
        return all
    }
    /** Small pictures of what is only on storage, the newest first, so that the wall has them without a connection. Not over a line that costs. */
    func fill() {
        guard !filling, let server else { return }
        filling = true
        let want = store.onlyThere(limit: 3000), disk = disk, kept = kept
        Task {
            defer { filling = false }
            for id in want {
                let name = "\(id)-thumbnail"
                if await Task.detached(operation: { FileManager.default.fileExists(atPath: disk.appending(path: name).path) || FileManager.default.fileExists(atPath: kept.appending(path: name).path) }).value { continue }
                await still()
                guard self.server?.org == server.org, var r = try? await server.api.signed(Api.file(server.org, id, "thumbnail")) else { return }
                r.allowsExpensiveNetworkAccess = false; r.allowsConstrainedNetworkAccess = false
                guard let (d, res) = try? await server.api.net.send(r, nil) else { return }
                if res.statusCode == 200 { try? d.write(to: disk.appending(path: name)) } else if res.statusCode == 401 { return }
            }
        }
    }
    private func still() async { while touched { try? await Task.sleep(for: .milliseconds(80)) } }

    // What the phone has

    func asset(_ id: String) -> PHAsset? {
        if let a = assets[id] { return a }
        let a = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject
        if let a { assets.put([a]) }
        return a
    }
    /** Looked up together: one by one is slow. */
    func prepare(_ ids: [String]) {
        let missing = ids.filter { assets[$0] == nil }
        if missing.isEmpty { return }
        var some = [PHAsset]()
        PHAsset.fetchAssets(withLocalIdentifiers: missing, options: nil).enumerateObjects { a, _, _ in some.append(a) }
        assets.put(some)
    }
    func forget(_ ids: Set<String>) {
        for id in ids { any.removeObject(forKey: id as NSString) }
        // The keys have the size in them.
        if !ids.isEmpty { ready.removeAllObjects() }
    }

    /** The same, and the very small ones that are kept of them. */
    func looksNew(_ ids: Set<String>) { forget(ids); made.subtract(ids) }

    // Something to show now

    func atOnce(_ id: String) -> UIImage? {
        if let i = any.object(forKey: id as NSString) { return i }
        guard let d = store.tiny(id), let i = UIImage(data: d) else { return nil }
        any.setObject(i, forKey: id as NSString, cost: 4096)
        return i
    }

    /** A request that can be taken back. */
    final class Asked { fileprivate var ended = false; fileprivate var phone: PHImageRequestID?; fileprivate var task: Task<Void, Never>? }
    func stop(_ a: Asked?) {
        guard let a, !a.ended else { return }
        a.ended = true
        if let p = a.phone { images.cancelImageRequest(p) }
        a.task?.cancel()
    }

    /**
     * - Parameters:
     *   - side: the longer or, for a square, the only side it is drawn at, in pixels.
     *   - square: only its middle is shown.
     *   - give: called more than once where a rough one is there first. `whole`: nothing better comes.
     */
    @discardableResult func ask(_ p: Photo, side: CGFloat, square: Bool, exact: Bool = false, give: @escaping (UIImage, _ whole: Bool) -> Void, fail: ((Bool) -> Void)? = nil) -> Asked {
        let asked = Asked()
        let step = Pictures.step(side)
        let key = "\(p.id) \(Int(step)) \(square)" as NSString
        if let i = ready.object(forKey: key) { asked.ended = true; give(i, true); return asked }
        let took = { [weak self] (i: UIImage, whole: Bool) in
            guard let self else { return }
            let cost = Int(i.size.width * i.scale * i.size.height * i.scale) * 4
            if whole && cost < 16 << 20 { self.ready.setObject(i, forKey: key, cost: cost) }
            if !square || p.width == p.height, (self.any.object(forKey: p.id as NSString)?.size.width ?? 0) < i.size.width, cost < 8 << 20 { self.any.setObject(i, forKey: p.id as NSString, cost: cost) }
            if whole { self.small(p, i) }
            if !asked.ended { if whole { asked.ended = true }; give(i, whole) }
        }
        if let id = p.localId, p.there == nil, let a = asset(id) {
            // The smallest are taken as they lie there. A library that has none yet makes them.
            func request(_ fast: Bool) {
                let o = Pictures.how(fast: fast, exact: exact), long = square ? Pictures.long(p, step) : step
                asked.phone = images.requestImage(for: a, targetSize: CGSize(width: long, height: long), contentMode: .aspectFit, options: o) { i, info in
                    let rough = info?[PHImageResultIsDegradedKey] as? Bool ?? false
                    let cloud = info?[PHImageResultIsInCloudKey] as? Bool ?? false
                    MainActor.assumeIsolated {
                        if let i {
                            // A large one is unpacked before it is drawn, and not while it is.
                            if !rough, step > 1300 { i.prepareForDisplay { j in DispatchQueue.main.async { MainActor.assumeIsolated { took(j ?? i, true) } } } } else { took(i, !rough) }
                        } else if fast, !asked.ended { request(false) } else if !rough { asked.ended = true; fail?(cloud || info?[PHImageErrorKey] != nil) }
                    }
                }
            }
            request(step <= 160)
            return asked
        }
        // Apple keeps it where no app sees it: PixelRoll has a copy of its own.
        if let id = p.localId, p.there == nil, let f = Locked.picture(id) {
            let long = square ? Pictures.long(p, step) : step
            asked.task = Task {
                let i = await Task.detached { Locked.image(f, p.video, side: long) }.value
                if Task.isCancelled { return }
                if let i { took(i, true) } else { fail?(false) }
            }
            return asked
        }
        guard let id = p.assetId else { return asked }
        // The small pictures of an edit may not be made yet, and the library gives the original's in their place without a word: for a while its whole picture is taken.
        let young = p.there.flatMap(Iso.date).map { Date().timeIntervalSince($0) < 600 } ?? false
        let part = young ? "full" : step <= 420 ? "thumbnail" : "preview", name = Pictures.name(id, p.there, part), file = disk.appending(path: name), whole = kept.appending(path: name), server = self.server
        asked.task = Task {
            var d = await Task.detached { (try? Data(contentsOf: file)) ?? (try? Data(contentsOf: whole)) }.value
            if d == nil, let server {
                do {
                    if square { await still(); try Task.checkCancellation() }
                    let path = Api.file(server.org, id, part)
                    var (b, r) = try await server.api.net.send(server.api.signed(path), nil)
                    if r.statusCode == 401 { (b, r) = try await server.api.net.send(server.api.signed(path, refused: "again"), nil) }
                    if r.statusCode == 200 { d = b; try? b.write(to: file) }
                } catch { if !Task.isCancelled { fail?(true) }; return }
            }
            guard !Task.isCancelled, let d, let i = UIImage(data: d), let shown = await i.byPreparingForDisplay() else { if !Task.isCancelled { fail?(server != nil) }; return }
            took(shown, true)
        }
        return asked
    }

    /** The same for a page: each picture as it comes, the best at the end. */
    func some(_ p: Photo, side: CGFloat) -> AsyncStream<UIImage> {
        AsyncStream { c in
            let a = self.ask(p, side: side, square: false, give: { i, whole in c.yield(i); if whole { c.finish() } }, fail: { _ in c.finish() })
            c.onTermination = { why in if case .cancelled = why { DispatchQueue.main.async { MainActor.assumeIsolated { self.stop(a) } } } }
        }
    }

    /** Kept in the database, for the next time before anything else is there. */
    private func small(_ p: Photo, _ i: UIImage) {
        guard made.insert(p.id).inserted else { return }
        let store = store, id = p.id
        making.async {
            if store.tiny(id) != nil { return }
            let k = 28 / max(i.size.width, i.size.height)
            let size = CGSize(width: max(1, i.size.width * k), height: max(1, i.size.height * k))
            let f = UIGraphicsImageRendererFormat()
            f.scale = 1; f.opaque = true
            let d = UIGraphicsImageRenderer(size: size, format: f).jpegData(withCompressionQuality: 0.6) { _ in i.draw(in: CGRect(origin: .zero, size: size)) }
            store.tiny(id, d)
        }
    }

    private static func step(_ side: CGFloat) -> CGFloat { side <= 160 ? 160 : side <= 420 ? 420 : side <= 1300 ? 1300 : side }
    /** An edit makes other pictures of a photo; those from before do not stand for them. */
    nonisolated private static func name(_ asset: String, _ there: String?, _ part: String) -> String { there.map { "\(asset)-\($0.filter(\.isNumber))-\(part)" } ?? "\(asset)-\(part)" }
    /** The same words every time: the phone knows a picture that it made ready by them. */
    private static func how(fast: Bool, exact: Bool) -> PHImageRequestOptions {
        let o = PHImageRequestOptions()
        o.deliveryMode = fast ? .fastFormat : .opportunistic
        o.resizeMode = exact ? .exact : .fast
        o.isNetworkAccessAllowed = true
        return o
    }
    /** The crop is done by the tile, which then grows into its photo without another picture. */
    private static func long(_ p: Photo, _ step: CGFloat) -> CGFloat { min(step * CGFloat(max(p.width, p.height)) / CGFloat(min(p.width, p.height)), step * 3).rounded() }

    /** The wall comes near these, and goes away from those: the phone gets the first ready. */
    func soon(_ come: [Photo], away: [Photo], side: CGFloat) {
        let step = Pictures.step(side), store = store, any = any, assets = assets
        func each(_ some: [Photo], _ f: ([PHAsset], CGSize, PHImageRequestOptions) -> Void) {
            var by = [CGFloat: [PHAsset]]()
            for p in some { if let id = p.localId, p.there == nil, let a = assets[id] { by[Pictures.long(p, step), default: []].append(a) } }
            for (l, a) in by { f(a, CGSize(width: l, height: l), Pictures.how(fast: step <= 160, exact: false)) }
        }
        each(away) { images.stopCachingImages(for: $0, targetSize: $1, contentMode: .aspectFit, options: $2) }
        each(come) { images.startCachingImages(for: $0, targetSize: $1, contentMode: .aspectFit, options: $2) }
        let ids = come.map(\.id), unknown = come.compactMap { p in p.localId.flatMap { assets[$0] == nil ? $0 : nil } }
        ahead.async {
            if !unknown.isEmpty {
                var some = [PHAsset]()
                PHAsset.fetchAssets(withLocalIdentifiers: unknown, options: nil).enumerateObjects { a, _, _ in some.append(a) }
                assets.put(some)
            }
            for id in ids where any.object(forKey: id as NSString) == nil {
                if let d = store.tiny(id), let i = UIImage(data: d)?.preparingForDisplay() { any.setObject(i, forKey: id as NSString, cost: 4096) }
            }
        }
    }
    /** The very small ones, before a pinch needs hundreds of them at once. */
    func near(_ ids: [String]) {
        let store = store, any = any
        ahead.async { for id in ids where any.object(forKey: id as NSString) == nil { if let d = store.tiny(id), let i = UIImage(data: d)?.preparingForDisplay() { any.setObject(i, forKey: id as NSString, cost: 4096) } } }
    }
    /** Another size, or other photos. */
    func letGo() { images.stopCachingImagesForAllAssets() }

    // Files, to share, to back up and to play

    /** `near`: only what is on the phone already, for a video that nobody has turned to yet. */
    func player(_ p: Photo, near: Bool = false, done: @escaping (AVPlayerItem?) -> Void) {
        if let id = p.localId, let a = asset(id) {
            let o = PHVideoRequestOptions()
            o.isNetworkAccessAllowed = !near
            o.deliveryMode = .automatic
            images.requestPlayerItem(forVideo: a, options: o) { i, _ in
                DispatchQueue.main.async { done(i) }
            }
            return
        }
        if let id = p.localId, let f = Locked.film(id) { return done(AVPlayerItem(url: f)) }
        guard !near, let id = p.assetId, let server else { return done(nil) }
        Task {
            guard let r = try? await server.api.signed(Api.file(server.org, id, "playback")), let url = r.url else { return done(nil) }
            done(AVPlayerItem(asset: AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": r.allHTTPHeaderFields ?? [:]])))
        }
    }
    func live(_ p: Photo, size: CGSize, done: @escaping (PHLivePhoto?) -> Void) {
        guard p.live, let id = p.localId else { return done(nil) }
        guard let a = asset(id) else {
            guard let (a, b) = Locked.motion(id) else { return done(nil) }
            PHLivePhoto.request(withResourceFileURLs: [a, b], placeholderImage: nil, targetSize: size, contentMode: .aspectFit) { l, info in if !(info[PHLivePhotoInfoIsDegradedKey] as? Bool ?? false) { done(l) } }
            return
        }
        let o = PHLivePhotoRequestOptions()
        o.isNetworkAccessAllowed = true
        o.deliveryMode = .highQualityFormat
        images.requestLivePhoto(for: a, targetSize: size, contentMode: .aspectFit, options: o) { l, _ in done(l) }
    }

    /** The file as it is now, edits included, for somebody else. */
    func file(_ p: Photo) async throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: "share-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let id = p.localId, p.there == nil, let a = asset(id) {
            let all = PHAssetResource.assetResources(for: a)
            let want: [PHAssetResourceType] = p.video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
            guard let r = want.lazy.compactMap({ t in all.first { $0.type == t } }).first else { throw NoNetwork() }
            let name = (all.first { $0.type == .photo || $0.type == .video } ?? r).originalFilename
            let ext = (r.originalFilename as NSString).pathExtension
            let to = dir.appending(path: ((name as NSString).deletingPathExtension as NSString).appendingPathExtension(ext) ?? name)
            let o = PHAssetResourceRequestOptions()
            o.isNetworkAccessAllowed = true
            try await PHAssetResourceManager.default().writeData(for: r, toFile: to, options: o)
            return to
        }
        if let id = p.localId, p.there == nil, let f = Locked.film(id) {
            let to = dir.appending(path: ((store.details(id)?.name ?? "photo") as NSString).deletingPathExtension + "." + f.pathExtension)
            try FileManager.default.copyItem(at: f, to: to)
            return to
        }
        guard let id = p.assetId, let server else { throw NoNetwork() }
        let (d, res) = try await server.api.net.send(server.api.signed(Api.file(server.org, id, p.there == nil ? "original" : "full")), nil)
        guard res.statusCode == 200 else { throw NoNetwork() }
        var called = store.details(p.id)?.name.map { ($0 as NSString).lastPathComponent } ?? "photo.jpg"
        // The picture that was made of it may be of another kind than the photo.
        if p.there != nil, let e = res.mimeType.flatMap({ UTType(mimeType: $0) })?.preferredFilenameExtension { called = ((called as NSString).deletingPathExtension as NSString).appendingPathExtension(e) ?? called }
        let to = dir.appending(path: called)
        try d.write(to: to)
        return to
    }
}
