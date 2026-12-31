import BackgroundTasks
import Engine
import Photos
import SwiftUI
import UserNotifications

/**
 * What can go, and journeys. Each photo on the phone is looked at once, for how sharp it is and
 * a small picture to compare with those beside it: while the phone charges, or while somebody
 * has the page open. Nothing of it leaves the phone, and nothing goes without a press.
 */
@MainActor @Observable final class Cleaning: NSObject {
    static let shared = Cleaning()
    nonisolated static let task = "app.pixelroll.ios.cleanup"
    private(set) var untidy = Untidy()
    /** Journeys that nobody has answered for yet, the newest first. Home is worked out here each time, and written down nowhere. */
    private(set) var trips = [Trip]()
    /** How many are left to look at, while it looks. */
    private(set) var left: Int?
    private(set) var found = false
    @ObservationIgnored private let work = DispatchQueue(label: "cleaning", qos: .utility)
    @ObservationIgnored private var due = false
    @ObservationIgnored private var run: Task<Bool, Never>?
    /** A notification was tapped. */
    @ObservationIgnored private var wanted = false

    /** Works it out anew, once for many changes. */
    func find() {
        if due { return }
        due = true
        let store = Model.shared.store
        work.asyncAfter(deadline: .now() + 0.2) {
            Calm.wait(4)
            DispatchQueue.main.async { MainActor.assumeIsolated { Cleaning.shared.due = false } }
            let now = Date(), u = Cleaning.what(store, now), t = Trips.find(store.taken(), today: Cleaning.day(now), answered: store.answered())
            DispatchQueue.main.async { MainActor.assumeIsolated {
                let c = Cleaning.shared
                if c.untidy != u { c.untidy = u }
                if c.trips != t { c.trips = t }
                c.found = true
            } }
        }
    }
    nonisolated private static func what(_ store: Store, _ now: Date) -> Untidy {
        let u = Tidying.find(store.loose(), now: Int64(now.timeIntervalSince1970 * 1000))
        store.offered = Set(u.offered)
        return u
    }
    nonisolated static func day(_ d: Date) -> Int { Int(((d.timeIntervalSince1970 + Double(TimeZone.current.secondsFromGMT(for: d))) / 86_400).rounded(.down)) }

    /** Goes on where it was stopped, the newest first. - Returns: whether all of it is done. */
    @discardableResult func look() async -> Bool {
        if let run { return await run.value }
        guard Phone.access == .all || Phone.access == .some else { return false }
        let store = Model.shared.store
        left = store.leftToLook()
        let t = Task.detached(priority: .utility) { () -> Bool in
            for ids in Cleaning.some(store.sameSize(), 20) { if Task.isCancelled { return false }; Phone.sums(ids, into: store) }
            var told = Date()
            while !Task.isCancelled {
                Calm.wait()
                let some = store.toLook(20)
                if some.isEmpty { return true }
                Cleaning.see(some, store)
                let n = store.leftToLook(), tell = Date().timeIntervalSince(told) > 3
                if tell { told = Date() }
                await MainActor.run { Cleaning.shared.left = n; if tell { Cleaning.shared.find() } }
            }
            return false
        }
        run = t
        let done = await t.value
        run = nil
        left = nil
        find()
        return done
    }
    func stop() { run?.cancel() }
    nonisolated private static func some<T>(_ all: [T], _ n: Int) -> [[T]] { stride(from: 0, to: all.count, by: n).map { Array(all[$0 ..< min($0 + n, all.count)]) } }

    nonisolated private static func see(_ some: [(String, Double)], _ store: Store) {
        let when = Dictionary(some, uniquingKeysWith: { a, _ in a })
        var not = Set(when.keys)
        PHAsset.fetchAssets(withLocalIdentifiers: some.map(\.0), options: nil).enumerateObjects { a, _, _ in
            autoreleasepool {
                let id = a.localIdentifier
                guard let at = when[id] else { return }
                not.remove(id)
                // Edited, or in somebody's shared album: neither is offered.
                let fixed = a.sourceType != .typeUserLibrary || !a.canPerform(.delete) || PHAssetResource.assetResources(for: a).contains { $0.type == .adjustmentData }
                let s = a.mediaType == .image && !fixed ? picture(a) : nil
                store.looked(id, at, s?.0, sharp: s?.1, fixed: fixed)
            }
        }
        // Gone meanwhile, and not asked for again.
        for id in not { store.looked(id, when[id] ?? 0, nil, sharp: nil, fixed: true) }
    }
    /** Never over a network: of a photo that is only in iCloud nothing is known. */
    nonisolated private static func picture(_ a: PHAsset) -> (SmallPicture, Double?)? {
        let k = min(1, 512 / Double(max(a.pixelWidth, a.pixelHeight, 1))), w = max(1, Int((Double(a.pixelWidth) * k).rounded())), h = max(1, Int((Double(a.pixelHeight) * k).rounded()))
        let o = PHImageRequestOptions()
        o.isSynchronous = true
        o.isNetworkAccessAllowed = false
        o.deliveryMode = .highQualityFormat
        o.resizeMode = .exact
        var image: UIImage?
        PHImageManager.default().requestImage(for: a, targetSize: CGSize(width: w, height: h), contentMode: .aspectFit, options: o) { i, _ in image = i }
        guard let image, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        let drawn = bytes.withUnsafeMutableBytes { b -> Bool in
            guard let c = CGContext(data: b.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
            c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
            UIGraphicsPushContext(c)
            image.draw(in: CGRect(x: 0, y: 0, width: w, height: h))
            UIGraphicsPopContext()
            return true
        }
        return drawn ? Tidying.see(bytes, w, h) : nil
    }

    // iOS gives it time while the phone charges

    nonisolated static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: task, using: .main) { t in
            MainActor.assumeIsolated {
                t.expirationHandler = { DispatchQueue.main.async { MainActor.assumeIsolated { Cleaning.shared.stop() } } }
                Task { let done = await Cleaning.shared.look(); if done { await Cleaning.shared.nudge() }; plan(); t.setTaskCompleted(success: done) }
            }
        }
        DispatchQueue.main.async { MainActor.assumeIsolated { UNUserNotificationCenter.current().delegate = Cleaning.shared } }
    }
    nonisolated static func plan() {
        let r = BGProcessingTaskRequest(identifier: task)
        r.requiresExternalPower = true
        r.earliestBeginDate = Date().addingTimeInterval(12 * 3600)
        try? BGTaskScheduler.shared.submit(r)
    }

    /** Says that there is much to clean up: once a week at most, and never where that is switched off. iOS puts it quietly into its list, without a question. */
    func nudge(_ now: Date = Date()) async {
        guard Model.shared.settings.nudges else { return }
        let d = UserDefaults.standard, store = Model.shared.store, ms = Int64(now.timeIntervalSince1970 * 1000), last = d.object(forKey: "nudged") as? Double
        let n = await Task.detached { Cleaning.what(store, now).count }.value
        guard Tidying.worthANudge(n, now: ms, last: last.map { Int64($0 * 1000) }) else { return }
        let center = UNUserNotificationCenter.current()
        guard (try? await center.requestAuthorization(options: [.alert, .provisional])) == true else { return }
        let c = UNMutableNotificationContent()
        c.title = "\(n.formatted()) to look through"
        c.body = "Copies, blurry photos and old screenshots"
        d.set(now.timeIntervalSince1970, forKey: "nudged")
        try? await center.add(UNNotificationRequest(identifier: "cleanup", content: c, trigger: nil))
    }
    func lead() {
        guard wanted, let root = Root.shared, root.viewIfLoaded?.window != nil else { return }
        wanted = false
        root.cleanup()
    }
}
extension Cleaning: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let ours = r.notification.request.identifier == "cleanup"
        DispatchQueue.main.async { MainActor.assumeIsolated { if ours { Cleaning.shared.wanted = true; Cleaning.shared.lead() } } }
        done()
    }
}

/** Everything that can go, in one list. Only of exact copies is anything ticked beforehand. */
struct CleanupPage: View {
    private let m = Model.shared, c = Cleaning.shared
    @Bindable private var s = Model.shared.settings
    /** What somebody ticked or did not want ticked; of the rest the exact copies are. */
    @State private var chosen = [String: Bool]()
    @State private var photos = [String: Photo]()
    @State private var near: Photo?
    @State private var busy = false
    /** Those that were kept just now, to take that back. */
    @State private var stayed = [String]()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let u = c.untidy, same = Set(u.copies.flatMap(\.others)), going = u.offered.filter { chosen[$0] ?? same.contains($0) }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 12) { RoundButton(sign: .chev, label: "Back") { dismiss() }; Text("Cleanup").mona(24, 740, 116, most: 36).accessibilityAddTraits(.isHeader) }.padding(.top, 6).padding(.bottom, 14)
                if u.count > 0 {
                    Text("\(u.count.formatted()) to look through").mona(26, 740, 116, most: 40).accessibilityAddTraits(.isHeader).accessibilityIdentifier("cleanup.sum")
                    Text("Only what you tick goes, into Recently deleted for 30 days, and out of your library with it.").mona(15).foregroundStyle(Color.soft).padding(.top, 6)
                } else if c.left == nil, c.found {
                    Text("Nothing to clean up").mona(26, 740, 116, most: 40).accessibilityAddTraits(.isHeader).accessibilityIdentifier("cleanup.sum")
                    Text("Copies, blurry photos and screenshots older than 30 days come up here. PixelRoll looks for them on this phone, while it charges or while this page is open.").mona(15).foregroundStyle(Color.soft).padding(.top, 6)
                }
                if let n = c.left, n > 0 { Text("Looking through your photos, \(n.formatted()) left").mona(15, 600).contentTransition(.numericText()).padding(.top, 10).accessibilityIdentifier("cleanup.left") }
                several("Exact copies", "The same file more than once. One of each stays.", u.copies, same)
                several("Near copies", "Taken within a minute, and nearly the same. The best one stays.", u.alike, same)
                single("Blurry", "Nothing in them is sharp.", u.blurry, same)
                single("Screenshots", "Older than 30 days.", u.screenshots, same)
                Rows { SwitchRow(icon: .bell, title: "Remind me", more: "Once a week at most, when there is much to look through", on: $s.nudges) }.padding(.top, 26)
            }
            .padding(.horizontal, 18).padding(.bottom, 30)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 8) {
                if !stayed.isEmpty {
                    HStack { Text(stayed.count == 1 ? "It stays, and won't come up again" : "\(stayed.count.formatted()) stay, and won't come up again").mona(15, 600); Spacer(minLength: 8); Button("Undo") { m.store.stay(stayed, false); stayed = []; Haptic.undo.play(); c.find() }.mona(15, 700).foregroundStyle(Color.petrol) }
                        .padding(.horizontal, 18).padding(.vertical, 12).background(Color.group, in: .capsule)
                }
                if !going.isEmpty { Button("Delete \(going.count.formatted())") { Task { await go(going) } }.buttonStyle(Big(kind: .red)).disabled(busy).accessibilityIdentifier("cleanup.delete") }
            }
            .padding(.horizontal, 18).padding(.vertical, 8)
        }
        .foregroundStyle(Color.ink).background(Color.page)
        .overlay { if let p = near { Nearer(photo: p) { near = nil } } }
        .task { c.find(); await c.look() }
        .onChange(of: m.version) { c.find() }
        .onChange(of: u, initial: true) { let all = u.offered + (u.copies + u.alike).map(\.best); photos = Dictionary(m.store.photos(ids: all).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a }) }
    }

    private func kind(_ name: String, _ more: String, _ ids: [String], _ same: Set<String>) -> some View {
        let all = ids.allSatisfy { chosen[$0] ?? same.contains($0) }
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(name)  \(ids.count.formatted())").mona(19, 700, 112).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                small(all ? "Select none" : "Select all") { for i in ids { chosen[i] = !all } }
            }
            Text(more).mona(14).foregroundStyle(Color.soft)
        }
        .padding(.top, 24).padding(.bottom, 10)
    }
    private func small(_ t: String, _ f: @escaping () -> Void) -> some View { Button(action: f) { Text(t).mona(15, 650).foregroundStyle(Color.petrol).padding(.vertical, 12).contentShape(.rect) }.buttonStyle(Press()) }
    @ViewBuilder private func several(_ name: String, _ more: String, _ all: [Several], _ same: Set<String>) -> some View {
        if !all.isEmpty {
            kind(name, more, all.flatMap(\.others), same)
            ForEach(all, id: \.best) { g in
                VStack(alignment: .leading, spacing: 0) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 4) {
                            if let p = photos[g.best] { Square(photo: p, picked: nil, closer: { near = p }) { near = p }.frame(width: 112) }
                            ForEach(g.others, id: \.self) { k in if let p = photos[k] { square(p, same).frame(width: 112) } }
                        }
                    }
                    small("Keep all of these") { stay(g.others, g.best) }
                }
                .padding(.bottom, 8)
            }
        }
    }
    @ViewBuilder private func single(_ name: String, _ more: String, _ all: [String], _ same: Set<String>) -> some View {
        if !all.isEmpty {
            kind(name, more, all, same)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4)], spacing: 4) { ForEach(all, id: \.self) { k in if let p = photos[k] { square(p, same) } } }
            // Those that are not ticked were looked at, and stay.
            let rest = all.filter { !(chosen[$0] ?? same.contains($0)) }
            if !rest.isEmpty { small(rest.count == all.count ? (rest.count == 1 ? "Keep it" : "Keep all \(rest.count.formatted())") : rest.count == 1 ? "Keep the other one" : "Keep the other \(rest.count.formatted())") { stay(rest) } }
        }
    }
    private func square(_ p: Photo, _ same: Set<String>) -> some View {
        let on = chosen[p.id] ?? same.contains(p.id)
        return Square(photo: p, picked: on, closer: { near = p }) { chosen[p.id] = !on }
    }
    /** - Parameter best: Kept along with the others: otherwise it would be the one too many from then on. */
    private func stay(_ ids: [String], _ best: String? = nil) {
        m.store.stay(ids + (best.map { [$0] } ?? []), true)
        for i in ids { chosen[i] = nil }
        withAnimation(Animation(.menus)) { stayed = ids }
        Haptic.done.play()
        c.find()
    }
    private func go(_ ids: [String]) async {
        busy = true
        defer { busy = false }
        stayed = []
        if await m.delete(m.store.photos(ids: ids)) { for i in ids { chosen[i] = nil }; c.find() }
    }
}

/** `picked`: whether it is ticked; nil: it stays, and there is nothing to tick. */
struct Square: View {
    let photo: Photo, picked: Bool?
    let closer: () -> Void, act: () -> Void
    var body: some View {
        Button { if picked != nil { Haptic.pick.play() }; act() } label: {
            Cut(id: photo.id, side: 120).aspectRatio(1, contentMode: .fit)
                .overlay { if picked == true { Color.black.opacity(0.35) } }
                .overlay(alignment: .bottomTrailing) {
                    if let picked { ZStack { Circle().fill(picked ? Color.petrol : Color.black.opacity(0.55)); if picked { Icon(.check, 18).foregroundStyle(Color.onPetrol) } else { Circle().strokeBorder(.white.opacity(0.8), lineWidth: 1.5) } }.frame(width: 26, height: 26).padding(6) }
                }
                .overlay(alignment: .bottomLeading) { if picked == nil { Text("Stays").mona(13, 650, most: 20).foregroundStyle(Color.ink).padding(.horizontal, 9).padding(.vertical, 3).background(Color.plate, in: .capsule).padding(6) } }
                .clipShape(.rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .simultaneousGesture(LongPressGesture(minimumDuration: 0.4).onEnded { _ in Haptic.hold.play(); closer() })
        .accessibilityElement().accessibilityLabel(picked == nil ? "\(Said.aloud(photo)), stays" : Said.aloud(photo))
        .accessibilityAddTraits(picked == true ? [.isButton, .isSelected] : .isButton).accessibilityAction(.default, act).accessibilityAction(named: "Look closer", closer).accessibilityIdentifier("square")
    }
}
/** The whole photo, to see whether it is worth keeping. */
struct Nearer: View {
    let photo: Photo, close: () -> Void
    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black
            Picture(id: photo.id, side: 1000, whole: true).frame(maxWidth: .infinity, maxHeight: .infinity)
            RoundButton(sign: .close, label: "Close", act: close).padding(.top, 60).padding(.leading, 14)
        }
        .ignoresSafeArea().contentShape(.rect).onTapGesture(perform: close).accessibilityAddTraits(.isModal)
    }
}
extension Root { func cleanup() { let h = UIHostingController(rootView: CleanupPage()); h.modalPresentationStyle = .fullScreen; top.present(h, animated: true) } }
