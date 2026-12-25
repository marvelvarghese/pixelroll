import Engine
import Photos
import UIKit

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
    private var assets = [String: PHAsset]()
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
        ready.countLimit = 900
        ready.totalCostLimit = 120 << 20
        any.countLimit = 600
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
        var all: Int64 = 0
        for (part, side) in [("preview", 2000.0), ("thumbnail", 420.0)] {
            let o = PHImageRequestOptions()
            o.deliveryMode = .highQualityFormat; o.resizeMode = .exact; o.isNetworkAccessAllowed = true
            let i: UIImage? = await withCheckedContinuation { c in images.requestImage(for: a, targetSize: CGSize(width: side, height: side), contentMode: .aspectFit, options: o) { i, _ in c.resume(returning: i) } }
            guard let i, let d = await Task.detached(operation: { i.jpegData(compressionQuality: 0.8) }).value else { return nil }
            do { try d.write(to: kept.appending(path: "\(asset)-\(part)"), options: .atomic) } catch { return nil }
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
        if let a { assets[id] = a }
        return a
    }
    /** Looked up together: one by one is slow. */
    func prepare(_ ids: [String]) {
        let missing = ids.filter { assets[$0] == nil }
        if missing.isEmpty { return }
        PHAsset.fetchAssets(withLocalIdentifiers: missing, options: nil).enumerateObjects { a, _, _ in self.assets[a.localIdentifier] = a }
    }
    func forget(_ ids: Set<String>) {
        for id in ids { assets[id] = nil; any.removeObject(forKey: id as NSString) }
        // The keys have the size in them.
        if !ids.isEmpty { ready.removeAllObjects() }
    }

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
        let step = side <= 160 ? 160 : side <= 420 ? 420 : side <= 1300 ? 1300 : side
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
        if let id = p.localId, let a = asset(id) {
            // The smallest are taken as they lie there. A library that has none yet makes them.
            func request(_ fast: Bool) {
                let o = PHImageRequestOptions()
                o.deliveryMode = fast ? .fastFormat : .opportunistic
                o.resizeMode = exact ? .exact : .fast
                o.isNetworkAccessAllowed = true
                // The crop is done here: a tile then grows into its photo without another picture.
                let ratio = CGFloat(max(p.width, p.height)) / CGFloat(min(p.width, p.height))
                let long = square ? min(step * ratio, step * 3) : step
                asked.phone = images.requestImage(for: a, targetSize: CGSize(width: long, height: long), contentMode: .aspectFit, options: o) { i, info in
                    let rough = info?[PHImageResultIsDegradedKey] as? Bool ?? false
                    let cloud = info?[PHImageResultIsInCloudKey] as? Bool ?? false
                    MainActor.assumeIsolated {
                        if let i { took(i, !rough) } else if fast, !asked.ended { request(false) } else if !rough { asked.ended = true; fail?(cloud || info?[PHImageErrorKey] != nil) }
                    }
                }
            }
            request(step <= 160)
            return asked
        }
        guard let id = p.assetId else { return asked }
        let part = step <= 420 ? "thumbnail" : "preview", file = disk.appending(path: "\(id)-\(part)"), whole = kept.appending(path: "\(id)-\(part)"), server = self.server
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

    /** The phone gets these ready while the wall comes near them. */
    func soon(_ photos: ArraySlice<Photo>, side: CGFloat) { prepare(photos.compactMap(\.localId)) }

    // Files, to share, to back up and to play

    func player(_ p: Photo, done: @escaping (AVPlayerItem?) -> Void) {
        if let id = p.localId, let a = asset(id) {
            let o = PHVideoRequestOptions()
            o.isNetworkAccessAllowed = true
            o.deliveryMode = .automatic
            images.requestPlayerItem(forVideo: a, options: o) { i, _ in
                DispatchQueue.main.async { done(i) }
            }
            return
        }
        guard let id = p.assetId, let server else { return done(nil) }
        Task {
            guard let r = try? await server.api.signed(Api.file(server.org, id, "playback")), let url = r.url else { return done(nil) }
            done(AVPlayerItem(asset: AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": r.allHTTPHeaderFields ?? [:]])))
        }
    }
    func live(_ p: Photo, size: CGSize, done: @escaping (PHLivePhoto?) -> Void) {
        guard p.live, let id = p.localId, let a = asset(id) else { return done(nil) }
        let o = PHLivePhotoRequestOptions()
        o.isNetworkAccessAllowed = true
        o.deliveryMode = .highQualityFormat
        images.requestLivePhoto(for: a, targetSize: size, contentMode: .aspectFit, options: o) { l, _ in done(l) }
    }

    /** The file as it is now, edits included, for somebody else. */
    func file(_ p: Photo) async throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: "share-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let id = p.localId, let a = asset(id) {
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
        guard let id = p.assetId, let server else { throw NoNetwork() }
        let (d, res) = try await server.api.net.send(server.api.signed(Api.file(server.org, id, "original")), nil)
        guard res.statusCode == 200 else { throw NoNetwork() }
        let to = dir.appending(path: store.details(id)?.name.map { ($0 as NSString).lastPathComponent } ?? "photo.jpg")
        try d.write(to: to)
        return to
    }
}
