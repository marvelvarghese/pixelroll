import AVFoundation
import Engine
import ImageIO
import Photos
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/**
 * Locked photos leave the wall, and Apple's Photos too where somebody wants that:
 * then they are in its Hidden album, which no app can look into while Apple keeps
 * it locked. So before one goes there, PixelRoll makes a copy of its own that it
 * can show: the whole of it, or a picture as large as the screen where storage has
 * the photo, checked. The original never leaves Apple's library.
 */
@MainActor @Observable final class Locked {
    static let shared = Locked()
    /** The page with them is open. It is not any more when the app leaves the screen. */
    var open = false
    /** Something is on its way into the Hidden album or out of it: nobody tidies up now. */
    @ObservationIgnored private var busy = 0
    /** The phone's own records of what was hidden since the app came up. */
    @ObservationIgnored private var held = [String: PHAsset]()

    // The copies

    nonisolated static let folder: URL = {
        var f = URL.applicationSupportDirectory.appending(path: "locked")
        try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUnlessOpen])
        var v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? f.setResourceValues(v)
        return f
    }()
    enum Part: String { case original, shown, motion, preview }
    /** What is kept beside the files, so that they are known without the database. */
    private struct Note: Codable { var id: String; var video: Bool; var live: Bool; var taken: Date; var width: Int; var height: Int; var duration: Double; var favourite: Bool; var name: String; var type: String; var parts: [String: String] }

    nonisolated private static func place(_ id: String) -> URL { folder.appending(path: id.map { $0.isLetter || $0.isNumber || $0 == "-" ? String($0) : "_" }.joined()) }
    nonisolated private static func note(_ dir: URL) -> Note? { (try? Data(contentsOf: dir.appending(path: "note.json"))).flatMap { try? JSONDecoder().decode(Note.self, from: $0) } }
    nonisolated private static func file(_ id: String, _ parts: Part...) -> URL? {
        let dir = place(id)
        guard let n = note(dir) else { return nil }
        return parts.lazy.compactMap { n.parts[$0.rawValue].map { dir.appending(path: $0) } }.first
    }
    /** The best there is to look at. */
    nonisolated static func picture(_ id: String) -> URL? { file(id, .shown, .original, .preview) }
    nonisolated static func film(_ id: String) -> URL? { file(id, .shown, .original) }
    nonisolated static func motion(_ id: String) -> (URL, URL)? { if let a = picture(id), let b = file(id, .motion) { (a, b) } else { nil } }
    /** The file as it came from the camera, for the backup, which takes it away afterwards. */
    nonisolated static func original(_ id: String) throws -> DiskFile? {
        guard let f = file(id, .original), let n = note(place(id)) else { return nil }
        let dir = FileManager.default.temporaryDirectory.appending(path: "up-\(UUID().uuidString)"), to = dir.appending(path: "file")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: f, to: to)
        return DiskFile(url: to, name: n.name, type: n.type, taken: n.taken, folder: nil, deviceAssetId: n.id)
    }
    /** What of it is no larger than it is drawn. */
    nonisolated static func image(_ f: URL, _ video: Bool, side: CGFloat) -> UIImage? {
        if video, f.pathExtension.lowercased() != "jpg" {
            let g = AVAssetImageGenerator(asset: AVURLAsset(url: f))
            g.appliesPreferredTrackTransform = true
            g.maximumSize = CGSize(width: side, height: side)
            return (try? g.copyCGImage(at: .zero, actualTime: nil)).map { UIImage(cgImage: $0) }
        }
        guard let s = CGImageSourceCreateWithURL(f as CFURL, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(s, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side] as CFDictionary).map { UIImage(cgImage: $0) }
    }

    /** Whole, or not at all: it is made beside its place and moved there. */
    nonisolated private static func copy(_ p: Photo, _ a: PHAsset) async throws {
        let files = FileManager.default, dir = folder.appending(path: "new-\(UUID().uuidString)")
        try files.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUnlessOpen])
        do {
            let all = PHAssetResource.assetResources(for: a)
            var n = Note(id: p.id, video: p.video, live: p.live, taken: a.creationDate ?? p.taken, width: p.width, height: p.height, duration: p.duration, favourite: p.favourite, name: "photo", type: "application/octet-stream", parts: [:])
            func write(_ r: PHAssetResource, _ part: Part) async throws {
                let name = part.rawValue + "." + (r.originalFilename as NSString).pathExtension.lowercased(), to = dir.appending(path: name)
                let o = PHAssetResourceRequestOptions()
                o.isNetworkAccessAllowed = true
                try await PHAssetResourceManager.default().writeData(for: r, toFile: to, options: o)
                guard let size = try files.attributesOfItem(atPath: to.path)[.size] as? Int64, size > 0 else { throw NoNetwork() }
                try files.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: to.path)
                n.parts[part.rawValue] = name
            }
            guard let first = all.first(where: { $0.type == .photo || $0.type == .video }) else { throw NoNetwork() }
            n.name = first.originalFilename
            n.type = UTType(first.uniformTypeIdentifier)?.preferredMIMEType ?? n.type
            if p.safe {
                guard try await preview(a, dir) else { throw NoNetwork() }
                n.parts[Part.preview.rawValue] = "preview.jpg"
            } else {
                try await write(first, .original)
                if let r = all.first(where: { $0.type == (p.video ? .fullSizeVideo : .fullSizePhoto) }) { try await write(r, .shown) }
                if p.live, let r = all.first(where: { $0.type == .fullSizePairedVideo }) ?? all.first(where: { $0.type == .pairedVideo }) { try await write(r, .motion) }
                // One that cannot be opened is no copy.
                if image(dir.appending(path: n.parts[Part.shown.rawValue] ?? n.parts[Part.original.rawValue]!), p.video, side: 60) == nil { throw NoNetwork() }
            }
            try JSONEncoder().encode(n).write(to: dir.appending(path: "note.json"), options: [.atomic, .completeFileProtectionUnlessOpen])
            let to = place(p.id)
            if files.fileExists(atPath: to.path) { try files.removeItem(at: to) }
            try files.moveItem(at: dir, to: to)
        } catch { try? files.removeItem(at: dir); throw error }
    }
    nonisolated private static func preview(_ a: PHAsset, _ dir: URL) async throws -> Bool {
        let o = PHImageRequestOptions()
        o.deliveryMode = .highQualityFormat; o.resizeMode = .exact; o.isNetworkAccessAllowed = true
        let i: UIImage? = await withCheckedContinuation { c in PHImageManager.default().requestImage(for: a, targetSize: CGSize(width: 2000, height: 2000), contentMode: .aspectFit, options: o) { i, _ in c.resume(returning: i) } }
        guard let d = i?.jpegData(compressionQuality: 0.85) else { return false }
        try d.write(to: dir.appending(path: "preview.jpg"), options: [.atomic, .completeFileProtectionUnlessOpen])
        return true
    }

    // In and out

    /** They are locked here at once. - Returns: how many of them Apple's Photos still shows, though it should not. */
    func hide(_ photos: [Photo]) async -> Int {
        busy += 1
        defer { busy -= 1 }
        let store = Model.shared.store
        var ready = [PHAsset](), left = 0
        for p in photos {
            guard let id = p.localId, let a = Model.shared.pictures.asset(id) else { continue }
            guard a.canPerform(.properties), (try? await Locked.copy(p, a)) != nil else { left += 1; continue }
            ready.append(a)
        }
        // Somebody pressed Undo meanwhile.
        let still = Set(store.wall(.locked).map(\.id))
        ready.removeAll { !still.contains($0.localIdentifier) }
        if ready.isEmpty { return left }
        let ids = ready.map(\.localIdentifier)
        for a in ready { held[a.localIdentifier] = a }
        // Marked first: whatever ends the app in between, a photo that is not hidden after all is seen to be there.
        store.hide(ids, Date())
        do { try await Phone.hide(ready, true) } catch { store.hide(ids, nil); return left + ids.count }
        store.hide(ids, Date())
        Model.shared.pictures.forget(Set(ids))
        return left
    }
    /** - Returns: how many stay in the Hidden album, because Apple lets no app near it. */
    func bringBack(_ photos: [Photo]) async -> Int {
        let hid = Set(Model.shared.store.hidden().map(\.id)), ids = photos.map(\.id).filter(hid.contains)
        if ids.isEmpty { return 0 }
        busy += 1
        defer { busy -= 1 }
        var some = Phone.hidden(ids)
        let found = Set(some.map(\.localIdentifier))
        some += ids.filter { !found.contains($0) }.compactMap { held[$0] }
        if some.isEmpty { return ids.count }
        do { try await Phone.hide(some, false) } catch { return ids.count }
        // The mark goes when the phone's library shows them again (Store.seen), and the copy after it.
        Model.shared.phone.look()
        return ids.count - some.count
    }

    /** Copies that nobody needs any more go, whole ones become small once storage has the photo, and a database that was made anew hears of those that are hidden. */
    func tidy() {
        guard busy == 0, Phone.access == .all || Phone.access == .some else { return }
        busy += 1
        let store = Model.shared.store
        Task {
            await Task.detached(priority: .utility) {
                let files = FileManager.default, hid = Dictionary(uniqueKeysWithValues: store.hidden().map { ($0.id, $0) })
                for dir in (try? files.contentsOfDirectory(at: Locked.folder, includingPropertiesForKeys: nil)) ?? [] {
                    // Half made when the app was ended.
                    if dir.lastPathComponent.hasPrefix("new-") { try? files.removeItem(at: dir); continue }
                    guard var n = Locked.note(dir) else { continue }
                    if let h = hid[n.id] {
                        guard h.safe, let whole = n.parts[Part.original.rawValue], n.parts[Part.preview.rawValue] == nil, let i = Locked.image(dir.appending(path: n.parts[Part.shown.rawValue] ?? whole), n.video, side: 2000), let d = i.jpegData(compressionQuality: 0.85) else { continue }
                        let old = n.parts.values
                        n.parts = [Part.preview.rawValue: "preview.jpg"]
                        guard (try? d.write(to: dir.appending(path: "preview.jpg"), options: [.atomic, .completeFileProtectionUnlessOpen])) != nil, let j = try? JSONEncoder().encode(n), (try? j.write(to: dir.appending(path: "note.json"), options: [.atomic, .completeFileProtectionUnlessOpen])) != nil else { continue }
                        for f in old { try? files.removeItem(at: dir.appending(path: f)) }
                    } else if PHAsset.fetchAssets(withLocalIdentifiers: [n.id], options: nil).count == 1 {
                        // Apple's Photos shows it: the copy has done its work.
                        try? files.removeItem(at: dir)
                    } else {
                        store.putBack(Local(id: n.id, video: n.video, live: n.live, taken: n.taken, duration: n.duration, width: n.width, height: n.height, favourite: n.favourite, modified: 0), hidden: Date())
                    }
                }
            }.value
            busy -= 1
        }
    }
}

extension Phone {
    static func hide(_ some: [PHAsset], _ on: Bool) async throws { try await PHPhotoLibrary.shared().performChanges { for a in some { PHAssetChangeRequest(for: a).isHidden = on } } }
    /** Those of the Hidden album that this app may see: none, while Apple keeps it locked. */
    static func hidden(_ ids: [String]) -> [PHAsset] {
        let o = PHFetchOptions()
        o.includeHiddenAssets = true
        var out = [PHAsset]()
        PHAsset.fetchAssets(withLocalIdentifiers: ids, options: o).enumerateObjects { a, _, _ in out.append(a) }
        return out
    }
}

/** Asked once, before photos are locked. */
struct LockPage: View {
    let photos: [Photo]
    let after: () -> Void
    @Bindable private var s = Model.shared.settings
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared
    private var here: Bool { photos.contains { $0.localId != nil } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if Unlock.possible {
                    Text("Move \(Said.photos(photos.count)) to Locked?").mona(20, 720, 112).accessibilityAddTraits(.isHeader).padding(.top, 28)
                    Text("They leave your photos, albums and search, and open only with this phone's lock.").mona(16).foregroundStyle(Color.soft).padding(.top, 4).padding(.bottom, 16)
                    if here {
                        Rows { SwitchRow(icon: .photo, title: "Hide them in the Photos app too", more: "They go to its Hidden album, and stay there if you remove PixelRoll.", on: $s.hides).accessibilityIdentifier("lock.hide") }
                    }
                    if photos.contains(where: { $0.assetId != nil }) { Text("Your storage keeps them as before: whoever can open it can see them, unless the library is encrypted.").mona(14).foregroundStyle(Color.soft).padding(.bottom, 16) }
                    Button("Move to Locked") { dismiss(); after(); m.lock(photos, hide: here && s.hides) }.buttonStyle(Big()).accessibilityIdentifier("lock.go")
                } else {
                    Text("Set a passcode first").mona(20, 720, 112).accessibilityAddTraits(.isHeader).padding(.top, 28)
                    Text("Locked photos open with this phone's own lock, and it has none yet. Nothing is locked until then. You set one in the phone's Settings.").mona(16).foregroundStyle(Color.soft).padding(.top, 4).padding(.bottom, 16)
                    Button("OK") { dismiss() }.buttonStyle(Big(kind: .plain))
                }
            }
            .foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.bottom, 20)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}
