import Engine
import LinkPresentation
import Photos
import SwiftUI
import UIKit

/** Share: the phone's own drawer, at once. PixelRoll adds two rows to it, for what the library has. */
@MainActor enum Share {
    /** Both rows work only with what the server has. */
    static func mayLink(_ photos: [Photo]) -> Bool { Model.shared.account != nil && !Locked.shared.open && !photos.isEmpty && photos.count <= 500 && photos.allSatisfy { $0.assetId != nil } }

    /** `after`: it was shared. Whoever closes the drawer keeps what they picked. */
    static func open(_ photos: [Photo], from: UIView? = nil, after: @escaping () -> Void = {}) {
        guard !photos.isEmpty else { return }
        Task {
            let lives = await living(photos)
            let sent = photos.filter { lives[$0.id] == nil }.map { Sent($0, first: $0.id == photos.first?.id, of: photos) }
            let items: [Any] = photos.compactMap { p in lives[p.id] ?? sent.first { $0.photo.id == p.id } }
            let link = OwnRow("link", "Make a PixelRoll link", .sign(.link, 28)), album = OwnRow("album", "Add to a shared album", .sign(.people, 28))
            let v = UIActivityViewController(activityItems: items, applicationActivities: mayLink(photos) ? [link, album] : nil)
            v.completionWithItemsHandler = { type, done, _, _ in
                for s in sent { s.over() }
                if !done { return }
                if type == link.activityType { Root.shared?.sheet(LinkPage(photos: photos, after: after)) } else if type == album.activityType { Root.shared?.sheet(AddPage(photos: photos, shared: true, after: after)) } else { Haptic.done.play(); after() }
            }
            guard let top = Root.shared?.top else { return }
            // An iPad's drawer hangs on what was pressed.
            v.popoverPresentationController?.sourceView = from ?? top.view
            top.present(v, animated: true)
            // What is only on storage is fetched now. Where there is no way to it, the drawer would have nothing to give.
            for s in sent where s.photo.localId == nil || s.photo.there != nil {
                if await s.file() == nil, v.presentingViewController != nil { v.dismiss(animated: true); Model.shared.say("Full size comes when you're connected"); return }
            }
        }
    }
    /** Live Photos go as such, where the phone has them at hand; it does not wait long for that. */
    private static func living(_ photos: [Photo]) async -> [String: PHLivePhoto] {
        let some = photos.filter { $0.live && $0.localId != nil }.prefix(10)
        if some.isEmpty { return [:] }
        return await withCheckedContinuation { c in
            let all = Lives(some.count) { c.resume(returning: $0) }
            for p in some { Model.shared.pictures.live(p, size: PHImageManagerMaximumSize) { l in DispatchQueue.main.async { MainActor.assumeIsolated { all.came(p.id, l) } } } }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { MainActor.assumeIsolated { all.tell() } }
        }
    }
    @MainActor private final class Lives {
        private var all = [String: PHLivePhoto](), left: Int, then: (([String: PHLivePhoto]) -> Void)?
        init(_ n: Int, _ then: @escaping ([String: PHLivePhoto]) -> Void) { left = n; self.then = then }
        func came(_ id: String, _ l: PHLivePhoto?) { all[id] = l; left -= 1; if left == 0 { tell() } }
        func tell() { let t = then; then = nil; t?(all) }
    }
}

/** A photo or a video that is written to a file when somebody has chosen where it goes. */
private final class Sent: UIActivityItemProvider, @unchecked Sendable {
    let photo: Photo
    private let first: Bool, of: [Photo]
    private var work: Task<URL?, Never>?
    private var ended = false

    init(_ p: Photo, first: Bool, of all: [Photo]) {
        photo = p; self.first = first; of = all
        // By its name the drawer knows what kind of thing it is; the file comes later.
        super.init(placeholderItem: URL.temporaryDirectory.appending(path: p.video ? "video.mov" : "photo.jpg"))
    }
    @MainActor func file() async -> URL? {
        let p = photo
        if work == nil { work = Task { try? await Model.shared.pictures.file(p) } }
        let f = await work?.value ?? nil
        if ended { clear(f) }
        return f
    }
    /** No file of ours stays behind. */
    @MainActor func over() { ended = true; if let w = work { Task { clear(await w.value) } } }
    private func clear(_ f: URL?) { if let f { try? FileManager.default.removeItem(at: f.deletingLastPathComponent()) } }

    /** Asked beside the main thread, once somebody has chosen. Our own rows need no file. */
    override var item: Any {
        let none = placeholderItem ?? URL.temporaryDirectory
        if Thread.isMainThread || activityType?.rawValue.hasPrefix(OwnRow.prefix) == true { return none }
        let done = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var out: URL?
        Task { @MainActor in out = await self.file(); done.signal() }
        done.wait()
        return out ?? none
    }
    /** The small picture and the count at its top. */
    override func activityViewControllerLinkMetadata(_ c: UIActivityViewController) -> LPLinkMetadata? {
        guard first else { return nil }
        let d = LPLinkMetadata()
        MainActor.assumeIsolated {
            d.title = Share.said(of)
            if let i = Model.shared.pictures.atOnce(photo.id) { d.iconProvider = NSItemProvider(object: i); d.imageProvider = NSItemProvider(object: i) }
        }
        return d
    }
}
extension Share {
    static func said(_ p: [Photo]) -> String {
        let v = p.count { $0.video }
        return v == p.count ? (v == 1 ? "1 video" : "\(v.formatted()) videos") : Said.photos(p.count)
    }
}

/** A row of PixelRoll's among the phone's own. Its page opens when the drawer has gone. */
private final class OwnRow: UIActivity {
    static let prefix = "app.pixelroll.row."
    private let id: String, words: String, image: UIImage
    init(_ id: String, _ words: String, _ image: UIImage) { self.id = id; self.words = words; self.image = image; super.init() }
    override class var activityCategory: UIActivity.Category { .action }
    override var activityType: UIActivity.ActivityType? { UIActivity.ActivityType(OwnRow.prefix + id) }
    override var activityTitle: String? { words }
    override var activityImage: UIImage? { image }
    override func canPerform(withActivityItems items: [Any]) -> Bool { true }
    override func perform() { activityDidFinish(true) }
}

/** A link to some photos: with a password, with an end, and copied. */
struct LinkPage: View {
    let photos: [Photo]
    let after: () -> Void
    @State private var password = false
    @State private var word = ""
    @State private var ends = true
    @State private var busy = false
    @State private var wrong: String?
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("PixelRoll link").mona(20, 720, 112).accessibilityAddTraits(.isHeader).padding(.top, 28)
                Text("Whoever has it sees \(Share.said(photos))").mona(15).foregroundStyle(Color.soft).padding(.bottom, 14)
                Rows {
                    SwitchRow(icon: .lock, title: "Password", on: $password)
                    if password { SecureField("At least 4 characters", text: $word).mona(16).padding(.horizontal, 16).padding(.vertical, 14) }
                    SwitchRow(icon: .calendar, title: "Ends in 30 days", on: $ends)
                }
                if let wrong { Text(wrong).mona(15).foregroundStyle(Color.bad).padding(.bottom, 10) }
                Button(busy ? "Making the link" : "Copy link") { Task { await link() } }.buttonStyle(Big()).disabled(busy || (password && word.count < 4)).accessibilityIdentifier("link.copy")
            }
            .foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.bottom, 20)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
    private func link() async {
        guard let api = m.api, let a = m.account else { return }
        busy = true
        defer { busy = false }
        do {
            let l = try await api.makeLink(a.org, NewLink(assetIds: photos.compactMap(\.assetId), password: password ? word : nil, expiresAt: ends ? Iso.string(Date().addingTimeInterval(30 * 86_400)) : nil))
            guard let key = l.key, let page = Servers.page(of: a.server) else { wrong = "The link is made. Your server's web page shows it."; return }
            UIPasteboard.general.url = URL(string: "\(page)/share#\(key)")
            Haptic.done.play()
            m.say("Link copied")
            dismiss(); after()
        } catch { wrong = Model.words(error) }
    }
}
