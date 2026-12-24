import CryptoKit
import Foundation

/** A file on the phone that can be read from any place, as often as needed. */
public protocol FileSource: Sendable {
    var name: String { get }
    var type: String { get }
    var size: Int64 { get }
    var taken: Date { get }
    var folder: String? { get }
    var deviceAssetId: String { get }
    /** Fewer bytes than asked for: it is not what it was. */
    func read(_ from: Int64, _ to: Int64) throws -> Data
}
/** A file on disk; read as it is needed, never whole. */
public struct DiskFile: FileSource {
    public let url: URL, name: String, type: String, size: Int64, taken: Date, folder: String?, deviceAssetId: String
    public init(url: URL, name: String, type: String, taken: Date, folder: String?, deviceAssetId: String) {
        self.url = url; self.name = name; self.type = type; self.taken = taken; self.folder = folder; self.deviceAssetId = deviceAssetId
        size = ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int64) ?? 0
    }
    public func read(_ from: Int64, _ to: Int64) throws -> Data {
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        try h.seek(toOffset: UInt64(from))
        return try h.read(upToCount: Int(to - from)) ?? Data()
    }
}

/** The file is no longer what it was when its upload began. */
public struct FileChanged: Error {}
/** The upload ended without a photo. */
public struct UploadEnded: Error, Equatable { public let code: String }
/** The person's storage answered this, to a request that carried nothing of theirs. */
public struct StorageRefused: Error { public let status: Int }
public struct Sent: Sendable { public let asset: Asset; public let duplicate: Bool }

/** SHA-1 of a file, in hex: how PixelRoll knows a photo it has. */
public func sha1(_ f: FileSource) throws -> String {
    var h = Insecure.SHA1(), at: Int64 = 0
    while at < f.size {
        try Task.checkCancellation()
        let d = try f.read(at, min(f.size, at + 1 << 20))
        if d.isEmpty { throw FileChanged() }
        h.update(data: d)
        at += Int64(d.count)
    }
    return h.finalize().map { String(format: "%02x", $0) }.joined()
}

/**
 * Brings a file into a library (large-uploads design §2). A small one goes in one
 * request. A larger one goes in parts, to the person's storage itself where that
 * takes them, and through PixelRoll where not.
 *
 * What has arrived is asked, never remembered. So a file that was cut off, by the
 * network, by the phone or by a restart, goes on when this is called again.
 */
public struct Uploader: Sendable {
    let api: Api, org: String, library: String, device: String
    /** For the person's storage: knows no session and sends none. */
    let storage: Net
    let small: Int64
    let pause: @Sendable (Double) async throws -> Void
    /** In a row, without getting further. */
    private static let tries = 5
    private static let links = 4
    private static let over: Set<String> = ["upload_complete", "upload_not_found", "upload_lost"]

    public init(_ api: Api, org: String, library: String, device: String, storage: Net? = nil, small: Int64 = 16 << 20, pause: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) {
        self.api = api; self.org = org; self.library = library; self.device = device; self.storage = storage ?? api.net; self.small = small; self.pause = pause
    }

    public func send(_ f: FileSource, sha1: String, progress: @Sendable (Int64) -> Void = { _ in }) async throws -> Sent {
        if f.size <= small { return try await whole(f, sha1, progress) }
        do { return try await inParts(f, sha1, progress) } catch let e as UploadEnded where e.code == "upload_lost" {
            // Some storage keeps half an upload for a day only. It is sent anew, once.
            return try await inParts(f, sha1, progress)
        }
    }

    /** What goes with a file that is sent in one request; the phone's own uploads (UploadExtension) say the same. */
    public static func headers(name: String, type: String, taken: Date, device: String, deviceAssetId: String, folder: String?) -> [String: String] {
        var h = ["content-type": type, "x-pixelroll-filename": Api.enc(name), "x-pixelroll-taken-at": Iso.string(taken), "x-pixelroll-device-id": device, "x-pixelroll-device-asset-id": Api.enc(deviceAssetId)]
        if let folder { h["x-pixelroll-folder"] = Api.enc(folder) }
        return h
    }
    public static func path(org: String, library: String) -> String { "/v1/organizations/\(Api.enc(org))/photos/libraries/\(Api.enc(library))/assets" }

    private func piece(_ f: FileSource, _ from: Int64, _ to: Int64) throws -> Data {
        let d = try f.read(from, to)
        if Int64(d.count) != to - from { throw FileChanged() }
        return d
    }

    private func whole(_ f: FileSource, _ sum: String, _ progress: (Int64) -> Void) async throws -> Sent {
        let h = Uploader.headers(name: f.name, type: f.type, taken: f.taken, device: device, deviceAssetId: f.deviceAssetId, folder: f.folder)
        // The same bytes twice are one photo, so this may be asked again.
        let up = try await again { try await api.uploadWhole(org, library, try piece(f, 0, f.size), headers: h) }
        progress(f.size)
        // Another file is not taken for this one.
        if up.asset.sizeBytes != f.size || (up.asset.sha1 != nil && up.asset.sha1 != sum) { throw UploadEnded(code: "other_file") }
        return Sent(asset: up.asset, duplicate: up.duplicate ?? false)
    }

    private func inParts(_ f: FileSource, _ sum: String, _ progress: (Int64) -> Void) async throws -> Sent {
        let new = NewUpload(filename: f.name, type: f.type, sizeBytes: f.size, checksum: sum, takenAt: Iso.string(f.taken), folder: f.folder, deviceId: device, deviceAssetId: f.deviceAssetId)
        let started = try await again { try await api.uploadStart(org, library, new) }
        if started.duplicate, let a = started.asset { return Sent(asset: a, duplicate: true) }
        guard var up = started.upload else { throw UploadEnded(code: "nothing_started") }
        var direct = up.direct ?? false, proven = false, refusals = 0, tries = 0
        if up.known { progress(up.held) }
        while up.state == "open" && up.held < up.sizeBytes {
            if !up.known {
                tries += 1
                if tries >= Uploader.tries { throw NoNetwork() }
                try await pause(wait(tries))
                up = try await again { try await api.upload(org, up.id) }
                continue
            }
            let before = up.held
            var failed: Error?
            do {
                if direct { try await sendDirect(f, up) { proven = true; progress($0) } } else {
                    let to = min(up.sizeBytes, up.receivedBytes + max(up.sendBytes ?? 0, 1))
                    _ = try await api.uploadSend(org, up.id, offset: up.receivedBytes, piece(f, up.receivedBytes, to))
                }
            } catch let e where e is FileChanged || e is CancellationError {
                throw e
            } catch {
                if let e = error as? ApiError {
                    if !e.passing && !Uploader.over.contains(e.code) { if e.code == "direct_unsupported" { direct = false } else { throw e } }
                } else if direct && !proven {
                    // PixelRoll answers and the storage does not: the way there is closed.
                    refusals += 1
                    if refusals >= 2 { direct = false }
                }
                failed = error
            }
            up = try await again { [id = up.id] in try await api.upload(org, id) }
            if up.known { progress(up.held) }
            tries = up.held > before ? 0 : tries + 1
            if tries >= Uploader.tries { throw failed ?? NoNetwork() }
            if failed != nil { try await pause(wait(tries)) }
        }
        var asked = 0
        while up.state == "open" || up.state == "checking" {
            let id = up.id
            up = up.state == "open" ? try await again { try await api.uploadComplete(org, id, sum) } : try await again { try await api.upload(org, id) }
            if up.state == "checking" { try await pause(min(15, Double(1 << min(asked, 4)))); asked += 1 }
        }
        if up.state == "done", let a = up.asset { return Sent(asset: a, duplicate: up.duplicate ?? false) }
        throw UploadEnded(code: up.error?.code ?? "upload_\(up.state)")
    }

    /** One part at a time: a phone's line gains little from more, and a stop then loses one part at most. */
    private func sendDirect(_ f: FileSource, _ up: Upload, _ sent: (Int64) -> Void) async throws {
        let have = Set(up.parts ?? [])
        let missing = (1 ... max(1, up.partCount)).filter { !have.contains($0) && up.partEnd($0) > (up.parts != nil ? 0 : up.receivedBytes) }
        var bytes = up.held, at = 0
        while at < missing.count {
            // Addresses are asked for as they are needed: on a slow line the last would be too old.
            let some = Array(missing[at ..< min(at + Uploader.links, missing.count)])
            at += some.count
            let links = try await api.uploadLinks(org, up.id, some)
            if links.kind == "session" {
                guard let url = links.url else { throw NoNetwork() }
                var from = up.receivedBytes
                while from < up.sizeBytes {
                    let to = min(up.sizeBytes, from + max(links.sendBytes ?? 0, 1))
                    from = try await put(url, f, from, to, range: "bytes \(from)-\(to - 1)/\(up.sizeBytes)")
                    sent(from)
                }
                return
            }
            for l in links.parts ?? [] {
                let from = Int64(l.n - 1) * up.partBytes
                _ = try await put(l.url, f, from, up.partEnd(l.n), range: nil)
                bytes += up.partEnd(l.n) - from
                sent(bytes)
            }
        }
    }

    /** - Returns: how far the storage is, by its own word where it gives one. */
    private func put(_ url: String, _ f: FileSource, _ from: Int64, _ to: Int64, range: String?) async throws -> Int64 {
        guard let u = URL(string: url) else { throw NoNetwork() }
        var r = URLRequest(url: u)
        r.httpMethod = "PUT"
        if let range { r.setValue(range, forHTTPHeaderField: "content-range") }
        let (_, res) = try await storage.send(r, piece(f, from, to))
        if !(200 ..< 300).contains(res.statusCode) && res.statusCode != 308 { throw StorageRefused(status: res.statusCode) }
        if res.statusCode == 308, let said = res.value(forHTTPHeaderField: "range"), said.hasPrefix("bytes=0-"), let n = Int64(said.dropFirst(8)) { return n + 1 }
        return to
    }

    private func again<T>(_ ask: () async throws -> T) async throws -> T {
        var tries = 1
        while true {
            try Task.checkCancellation()
            do { return try await ask() } catch {
                if error is CancellationError || error is FileChanged || error is DecodingError { throw error }
                if let e = error as? ApiError, !e.passing { throw e }
                if tries >= Uploader.tries { throw error }
                try await pause(wait(tries))
                tries += 1
            }
        }
    }
    private func wait(_ tries: Int) -> Double { min(30, Double(1 << min(max(tries - 1, 0), 5))) }
}
