import CryptoKit
import Engine
import ImageIO
import Photos
import UIKit

/**
 * The phone's library. It is read into the database when the app comes up and
 * whenever PhotoKit says that something changed; the wall only knows the database.
 */
final class Phone: NSObject, PHPhotoLibraryChangeObserver, @unchecked Sendable {
    enum Access { case unknown, refused, some, all }
    private let store: Store
    private let work = DispatchQueue(label: "phone", qos: .userInitiated)
    private let reading = DispatchQueue(label: "phone.read", qos: .background)
    /** Beside it: the names of a large library take hours, and as long a photo that is in both would be seen twice. */
    private let matching = DispatchQueue(label: "phone.match", qos: .utility)
    private var watching = false, waiting = false, readingNow = false
    /** Photos whose picture is another now. */
    var stale: (@Sendable (Set<String>) -> Void)?
    /** The first look at a library is over. */
    var looked: (@Sendable () -> Void)?

    init(_ store: Store) { self.store = store }

    static var access: Access {
        switch PHPhotoLibrary.authorizationStatus(for: .readWrite) { case .authorized: .all; case .limited: .some; case .denied, .restricted: .refused; default: .unknown }
    }
    static func ask() async -> Access { _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite); return access }

    func start() {
        guard Phone.access == .all || Phone.access == .some else { return }
        if !watching { watching = true; PHPhotoLibrary.shared().register(self) }
        look()
    }
    func photoLibraryDidChange(_ c: PHChange) { look() }

    /** Many changes at once are one look. */
    func look() {
        work.async { [self] in
            if waiting { return }
            waiting = true
            work.asyncAfter(deadline: .now() + 0.05) { [self] in waiting = false; read() }
        }
    }
    private func read() {
        #if DEBUG
        Frames.mark("reading")
        defer { Frames.mark("read") }
        #endif
        let o = PHFetchOptions()
        o.includeAssetSourceTypes = [.typeUserLibrary, .typeCloudShared, .typeiTunesSynced]
        o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        let all = PHAsset.fetchAssets(with: o)
        let first = store.word("phone:read") == nil
        var items = [Local](), assets = [String: PHAsset](minimumCapacity: all.count)
        items.reserveCapacity(all.count)
        all.enumerateObjects { a, n, _ in
            items.append(Phone.local(a))
            assets[a.localIdentifier] = a
            // The first time, the wall fills from the newest while the rest is still read.
            if first && n > 0 && n % 1000 == 0 { Assets.shared.put(Array(assets.values)); self.store.seen(Array(items.suffix(1000)), all: false) }
        }
        Assets.shared.become(assets)
        let changed = store.changedFiles(items)
        if !changed.isEmpty { stale?(changed) }
        store.seen(items, all: true)
        store.word("phone:read", "1")
        readAlbums()
        looked?()
        // The first time, the wall's pictures come before the names of the cameras: both are asked of the same library.
        if first { reading.asyncAfter(deadline: .now() + 4) { [self] in details() } } else { details() }
    }
    private static func local(_ a: PHAsset) -> Local {
        let s = a.mediaSubtypes
        var kind = [String]()
        if s.contains(.photoScreenshot) { kind.append("screenshot") }
        if s.contains(.photoPanorama) { kind.append("panorama") }
        if s.contains(.photoDepthEffect) { kind.append("portrait") }
        if s.contains(.videoTimelapse) { kind.append("timelapse") }
        if s.contains(.videoHighFrameRate) { kind.append("slow motion") }
        if s.contains(.videoScreenRecording) { kind.append("screen recording") }
        let at = a.location?.coordinate
        return Local(id: a.localIdentifier, video: a.mediaType == .video, live: s.contains(.photoLive), taken: a.creationDate ?? a.modificationDate ?? Date(timeIntervalSince1970: 0), duration: a.duration, width: a.pixelWidth, height: a.pixelHeight, favourite: a.isFavorite, modified: a.modificationDate?.timeIntervalSince1970 ?? 0, lat: at?.latitude, lon: at?.longitude, kind: kind.joined(separator: " "))
    }
    private func readAlbums() {
        var out = [(AlbumRow, [String]?)]()
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil).enumerateObjects { c, _, _ in
            let o = PHFetchOptions()
            o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
            var ids = [String]()
            PHAsset.fetchAssets(in: c, options: o).enumerateObjects { a, _, _ in ids.append(a.localIdentifier) }
            out.append((AlbumRow(id: c.localIdentifier, title: c.localizedTitle ?? "Album", source: .phone, count: ids.count, cover: ids.last, role: c.canPerform(.addContent) ? "owner" : "viewer"), ids))
        }
        store.albums(.phone, out)
    }

    /** Names and cameras, for the details and for search. Slowly, a few at a time, and never over a network. */
    private func details() {
        reading.async { [self] in
            if readingNow { return }
            readingNow = true
            var some = false, told = CACurrentMediaTime()
            // The wall is read anew each time it is told of: now and then, not after every few names.
            defer { readingNow = false; if some { store.changed?() } }
            while true {
                Calm.wait()
                let ids = store.unread(20)
                // How large a file is can say, too, that the library has it.
                if ids.isEmpty { if some { match() }; return }
                some = true
                learn(ids)
                if CACurrentMediaTime() - told > 8 { told = CACurrentMediaTime(); store.changed?() }
                Thread.sleep(forTimeInterval: 0.1)
            }
        }
    }
    private func learn(_ ids: [String]) {
        var left = Set(ids)
        PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil).enumerateObjects { [self] a, _, _ in
            autoreleasepool {
                let all = PHAssetResource.assetResources(for: a)
                let r = all.first { $0.type == .photo || $0.type == .video } ?? all.first
                let size = all.reduce(Int64(0)) { $0 + ((($1.value(forKey: "fileSize")) as? Int64) ?? 0) }
                let (camera, lens) = a.mediaType == .image ? Phone.camera(a) : (nil, nil)
                store.read(a.localIdentifier, name: r?.originalFilename, camera: camera, lens: lens, size: size)
                left.remove(a.localIdentifier)
            }
        }
        for id in left { store.read(id, name: nil, camera: nil, lens: nil, size: 0) }
    }
    private static func camera(_ a: PHAsset) -> (String?, String?) {
        let o = PHImageRequestOptions()
        o.isSynchronous = true
        o.isNetworkAccessAllowed = false
        o.version = .original
        var out: (String?, String?) = (nil, nil)
        PHImageManager.default().requestImageDataAndOrientation(for: a, options: o) { d, _, _, _ in
            guard let d, let s = CGImageSourceCreateWithData(d as CFData, [kCGImageSourceShouldCache: false] as CFDictionary), let p = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as? [CFString: Any] else { return }
            let t = p[kCGImagePropertyTIFFDictionary] as? [CFString: Any], e = p[kCGImagePropertyExifDictionary] as? [CFString: Any]
            let make = (t?[kCGImagePropertyTIFFMake] as? String)?.trimmingCharacters(in: .whitespaces), model = (t?[kCGImagePropertyTIFFModel] as? String)?.trimmingCharacters(in: .whitespaces)
            // "Apple iPhone 16 Pro" says one thing twice; "X100V" needs its maker.
            if let model { out.0 = make == nil || make == "Apple" || model.lowercased().hasPrefix(make!.lowercased().prefix(4)) ? model : "\(make!.capitalized) \(model)" }
            var l = [String]()
            if let f = e?[kCGImagePropertyExifFNumber] as? Double { l.append("f/\(f.formatted(.number.precision(.fractionLength(0 ... 1))))") }
            if let x = e?[kCGImagePropertyExifExposureTime] as? Double, x > 0 { l.append(x < 0.5 ? "1/\(Int((1 / x).rounded())) s" : "\(x.formatted(.number.precision(.fractionLength(0 ... 1)))) s") }
            if let i = (e?[kCGImagePropertyExifISOSpeedRatings] as? [Int])?.first { l.append("ISO \(i)") }
            if !l.isEmpty { out.1 = l.joined(separator: ", ") }
        }
        return out
    }

    /** After somebody signed in again: which of the phone's photos the library has already. Nothing is sent, and nothing fetched. */
    func match() {
        matching.async { [self] in
            // Many videos do not say when they were taken, and are known again only by their size. That is read at once: they have no camera to look for.
            var last = [String]()
            while case let ids = store.unread(50, videos: true), !ids.isEmpty, ids != last { learn(ids); last = ids }
            var not = Set<String>(), any = false
            while true {
                let ids = store.twins(limit: 100 + not.count).filter { !not.contains($0) }
                if ids.isEmpty { break }
                PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil).enumerateObjects { [self] a, _, _ in
                    if let s = Phone.sum(a) { if store.hashed(a.localIdentifier, s).there { any = true } } else { not.insert(a.localIdentifier) }
                }
                // Those that are gone from the phone are not asked for again either.
                not.formUnion(Set(ids).intersection(store.twins(limit: 100 + not.count)))
                store.changed?()
            }
            if any { store.changed?() }
        }
    }
    private static func sum(_ a: PHAsset) -> String? {
        guard let r = PHAssetResource.assetResources(for: a).first(where: { $0.type == .photo || $0.type == .video }) else { return nil }
        let o = PHAssetResourceRequestOptions(), done = DispatchSemaphore(value: 0)
        o.isNetworkAccessAllowed = false
        nonisolated(unsafe) var h = Insecure.SHA1(), good = false
        PHAssetResourceManager.default().requestData(for: r, options: o, dataReceivedHandler: { h.update(data: $0) }, completionHandler: { good = $0 == nil; done.signal() })
        done.wait()
        return good ? h.finalize().map { String(format: "%02x", $0) }.joined() : nil
    }

    // Changes, which the phone's own app then has too

    private static func assets(_ ids: [String]) -> PHFetchResult<PHAsset> { PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil) }
    static func favourite(_ ids: [String], _ on: Bool) async throws {
        try await PHPhotoLibrary.shared().performChanges { assets(ids).enumerateObjects { a, _, _ in if a.canPerform(.properties) { PHAssetChangeRequest(for: a).isFavorite = on } } }
    }
    static func taken(_ id: String, _ at: Date) async throws { try await PHPhotoLibrary.shared().performChanges { if let a = assets([id]).firstObject { PHAssetChangeRequest(for: a).creationDate = at } } }
    /** Apple asks, every time. One request for all of them, so it asks once. */
    static func delete(_ ids: [String]) async throws { try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.deleteAssets(assets(ids)) } }
    static func add(_ ids: [String], to album: String) async throws {
        try await PHPhotoLibrary.shared().performChanges { if let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [album], options: nil).firstObject { PHAssetCollectionChangeRequest(for: c)?.addAssets(assets(ids)) } }
    }
    static func makeAlbum(_ name: String, _ ids: [String]) async throws { try await PHPhotoLibrary.shared().performChanges { PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: name).addAssets(assets(ids)) } }
    /** The album, never its photos. Apple asks. */
    static func deleteAlbum(_ id: String) async throws { try await PHPhotoLibrary.shared().performChanges { PHAssetCollectionChangeRequest.deleteAssetCollections(PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [id], options: nil)) } }
}
