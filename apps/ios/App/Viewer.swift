import AVFoundation
import Engine
import Photos
import PhotosUI
import SwiftUI
import UIKit

/** One page of the viewer: a photo that can be cropped to its tile. */
final class PageView: UIView {
    let photo: Photo
    /** Its place among the others. */
    var n = 0
    let picture = UIImageView()
    private(set) var zoom: Zoom
    private var asked: Pictures.Asked?
    private var had: CGFloat = 0
    /** The best there is of it could not be had. */
    private(set) var missing = false
    private(set) var reel: Reel?
    private var asking = false
    var live: PHLivePhotoView?

    init(_ p: Photo, screen: CGSize, scale: CGFloat) {
        photo = p
        zoom = Zoom(photo: CGSize(width: p.width, height: p.height), screen: screen, scale: Double(scale))
        super.init(frame: CGRect(origin: .zero, size: zoom.fit))
        clipsToBounds = true
        picture.contentMode = .scaleAspectFill
        picture.image = Model.shared.pictures.atOnce(p.id)
        addSubview(picture)
        crop(0, 0)
        load(side: max(zoom.fit.width, zoom.fit.height) * scale)
        isAccessibilityElement = true
        accessibilityLabel = Said.aloud(p)
        accessibilityTraits = .image
        accessibilityIdentifier = "page"
    }
    required init?(coder: NSCoder) { fatalError() }

    /** So much is cut off on each side, in points of the fitted photo. */
    func crop(_ x: CGFloat, _ y: CGFloat) {
        bounds.size = CGSize(width: max(1, zoom.fit.width - 2 * x), height: max(1, zoom.fit.height - 2 * y))
        picture.frame = CGRect(x: -x, y: -y, width: zoom.fit.width, height: zoom.fit.height)
        reel?.screen.frame = picture.frame
        live?.frame = picture.frame
    }
    /** The best copy there is shows at once; a sharper one takes its place without a jump. */
    func load(side: CGFloat) {
        let most = CGFloat(max(photo.width, photo.height)), want = min(side, most, 8192)
        guard want > had * 1.05 || had == 0 else { return }
        had = want
        Model.shared.pictures.stop(asked)
        asked = Model.shared.pictures.ask(photo, side: want, square: false, exact: want > 1300, give: { [weak self] i, _ in
            guard let self else { return }
            self.missing = false
            if i.size.width * i.scale >= (self.picture.image.map { $0.size.width * $0.scale } ?? 0) { self.picture.image = i }
        }, fail: { [weak self] _ in self?.missing = true })
    }
    /** Its video, there before it is played. `near`: not over a network. */
    func film(near: Bool, then: ((Reel?) -> Void)? = nil) {
        guard photo.video else { return }
        if let reel { then?(reel); return }
        if near, asking { return }
        asking = true
        Model.shared.pictures.player(photo, near: near) { [weak self] item in
            guard let self else { return }
            asking = false
            if gone { return }
            if reel == nil, let item {
                let r = Reel(item, length: photo.duration)
                r.screen.frame = picture.frame
                addSubview(r.screen)
                reel = r
            }
            then?(reel)
        }
    }
    private var gone = false
    func rest() { gone = true; Model.shared.pictures.stop(asked); reel?.end(); reel = nil; live?.removeFromSuperview(); live = nil }
}

/** Shows what is behind it to a finger that touches nothing of it. */
final class Clear: UIView {
    override func hitTest(_ p: CGPoint, with e: UIEvent?) -> UIView? { let v = super.hitTest(p, with: e); return v === self ? nil : v }
}

/**
 * One photo: it opens from its tile, and goes back into it. Zoom, pan, the next
 * and the one before, pulled down to let go, pulled up for its details.
 */
final class Viewer: UIView {
    // What moves. t: to the next page; i: details; h: the buttons; f: the strip; b: what is behind; c: the crop.
    private enum K { static let x = 0, y = 1, s = 2, c = 3, b = 4, i = 5, t = 6, h = 7, f = 8 }
    private static let gap: CGFloat = 20
    /** How much of the screen the photo keeps while its details are there. */
    private var up: CGFloat { bounds.height * 0.355 }

    private let back = UIView(), stage = UIView(), chrome = Clear(), info = UIView(), badge = UILabel(), note = UILabel()
    private let reel = ReelBar()
    private let strip = Strip()
    private var heart = UIButton(), date = UIButton()
    private var bars = [UIView]()
    private var details: UIHostingController<DetailsPage>?
    private var pages = [String: PageView]()
    private(set) var photos: [Photo] = []
    private(set) var at = 0
    private(set) weak var wall: WallView?
    private var crop: Crop?
    private var bare = false, wasBare = false
    private var speed: CGFloat = 0
    private let fingers = Fingers()
    private lazy var b = Mover([0, 0, 1, 0, 0, 0, 0, 0, 0], near: [0.2, 0.2, 0.0009, 0.0009, 0.0009, 0.0009, 0.2, 0.0009, 0.004]) { [weak self] v in self?.draw(v) }
    private var v: [Double] { b.v }
    /** Buttons that lead somewhere are for the root to answer. */
    var act: (Act, Photo, UIView) -> Void = { _, _, _ in }
    enum Act { case share, edit, delete, add, archive, lock, unlock, copy, copyEdit }
    var onClose: () -> Void = {}
    var onOpen: (Bool) -> Void = { _ in }
    private(set) var isOpen = false { didSet { isHidden = !isOpen; if isOpen != oldValue { onOpen(isOpen) } } }
    var photo: Photo? { photos.indices.contains(at) ? photos[at] : nil }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        accessibilityViewIsModal = true
        accessibilityIdentifier = "viewer"
        back.backgroundColor = .page
        for v in [back, stage, info, chrome] as [UIView] { addSubview(v) }
        chrome.isUserInteractionEnabled = true
        stage.clipsToBounds = true
        info.backgroundColor = .page
        info.layer.cornerRadius = 30
        info.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        info.layer.shadowOpacity = 0.12; info.layer.shadowRadius = 30; info.layer.shadowOffset = CGSize(width: 0, height: -8)
        buttons()
        addGestureRecognizer(fingers)
        fingers.takes = { [weak self] t in
            var v = t.view
            while let w = v, w !== self { if w is UIControl { return false }; v = w.superview }
            return true
        }
        fingers.down = { [weak self] _ in self?.rest?.invalidate(); guard let self, v[K.s] > 1.02 else { return }; b.hold([K.x, K.y, K.s]) }
        fingers.tap = { [weak self] in self?.tapped($0) }
        fingers.drag = { [weak self] in self?.dragged($0, $1, $2) }
        fingers.pinch = { [weak self] in self?.pinch($0) }
        fingers.hold = { [weak self] _ in self?.held() }
    }
    required init?(coder: NSCoder) { fatalError() }

    private func glass(_ s: Sign, _ label: String, _ id: String, line: CGFloat = 2, _ f: @escaping (UIView) -> Void) -> UIButton {
        var c = UIButton.Configuration.glass()
        c.image = .sign(s, line: line)
        c.baseForegroundColor = .ink
        c.cornerStyle = .capsule
        let b = UIButton(configuration: c)
        b.addAction(UIAction { [weak b] _ in b.map(f) }, for: .touchUpInside)
        b.accessibilityLabel = label
        b.accessibilityIdentifier = id
        return b
    }
    private func buttons() {
        let away = glass(.chev, "Back", "viewer.back") { [weak self] _ in self?.close() }
        let more = glass(.more, "More", "viewer.more", line: 3) { _ in }
        more.showsMenuAsPrimaryAction = true
        more.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] give in MainActor.assumeIsolated {
            guard let self, let p = self.photo else { return give([]) }
            @MainActor func one(_ t: String, _ s: Sign, _ a: Act) -> UIAction { UIAction(title: t, image: .sign(s, 22)) { [weak self] _ in self.map { $0.act(a, p, more) } } }
            if Locked.shared.open { return give([p.video ? nil : one("Copy photo", .copy, .copy), one("Take out of Locked", .lock, .unlock)].compactMap { $0 }) }
            give([one("Add to album", .plus, .add), p.video ? nil : one("Copy photo", .copy, .copy), !p.video && (p.there != nil || p.localId.flatMap(Model.shared.pictures.asset)?.hasAdjustments == true) ? one("Copy edits", .looks, .copyEdit) : nil, one("Archive", .archive, .archive), one("Move to Locked", .lock, .lock)].compactMap { $0 })
        } }])
        let share = glass(.out, "Share", "viewer.share") { [weak self] v in self.map { s in s.photo.map { s.act(.share, $0, v) } } }
        let bin = glass(.bin, "Delete", "viewer.delete") { [weak self] v in self.map { s in s.photo.map { s.act(.delete, $0, v) } } }
        let cap = UIVisualEffectView(effect: { let g = UIGlassEffect(style: .regular); g.isInteractive = true; return g }())
        cap.cornerConfiguration = .capsule()
        func plain(_ s: Sign, _ label: String, _ id: String, _ f: @escaping () -> Void) -> UIButton {
            var c = UIButton.Configuration.plain(); c.image = .sign(s); c.baseForegroundColor = .ink
            let b = UIButton(configuration: c, primaryAction: UIAction { _ in f() })
            b.accessibilityLabel = label; b.accessibilityIdentifier = id
            return b
        }
        heart = plain(.heart, "Favourite", "viewer.heart") { [weak self] in self?.love() }
        let row = [heart, plain(.info, "Details", "viewer.info") { [weak self] in self?.showInfo(nil) }, plain(.edit, "Edit", "viewer.edit") { [weak self] in self.map { s in s.photo.map { s.act(.edit, $0, s) } } }]
        for (n, r) in row.enumerated() { r.frame = CGRect(x: 6 + CGFloat(n) * 58, y: 0, width: 58, height: 48); cap.contentView.addSubview(r) }
        var d = UIButton.Configuration.glass()
        d.baseForegroundColor = .ink; d.cornerStyle = .capsule; d.titleAlignment = .center
        // Words on a photo: enough of the page behind them for any photo.
        d.background.backgroundColor = .page.withAlphaComponent(0.55)
        d.contentInsets = NSDirectionalEdgeInsets(top: 4, leading: 18, bottom: 4, trailing: 18)
        date = UIButton(configuration: d, primaryAction: UIAction { [weak self] _ in self?.showInfo(true) })
        date.accessibilityIdentifier = "viewer.date"
        date.accessibilityHint = "Shows the details"
        bars = [away, date, more, share, cap, bin]
        for v in bars { chrome.addSubview(v) }
        strip.pick = { [weak self] n in _ = self?.go(n, strip: true) }
        chrome.addSubview(strip)
        chrome.addSubview(reel)
        reel.play.addAction(UIAction { [weak self] _ in self?.press() }, for: .touchUpInside)
        reel.sound.addAction(UIAction { [weak self] _ in self?.hush() }, for: .touchUpInside)
        reel.track.drag = { [weak self] s, ended in self?.scrub(s, ended) }
        for l in [badge, note] { l.backgroundColor = .dark; l.textColor = .white; l.textAlignment = .center; l.clipsToBounds = true; l.alpha = 0; l.font = Mona.scaled(15, 680, most: 22); addSubview(l) }
        note.numberOfLines = 0
        note.accessibilityIdentifier = "viewer.note"
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        for v in [back, stage, chrome] { v.frame = bounds }
        let W = bounds.width, H = bounds.height, top = safeAreaInsets.top + 2, low = H - max(26, safeAreaInsets.bottom - 6) - 48
        let d = date.sizeThatFits(CGSize(width: W - 150, height: 48))
        bars[0].frame = CGRect(x: 12, y: top, width: 48, height: 48)
        date.frame = CGRect(x: (W - min(d.width, W - 140)) / 2, y: top, width: min(d.width, W - 140), height: max(48, d.height))
        bars[2].frame = CGRect(x: W - 60, y: top, width: 48, height: 48)
        bars[3].frame = CGRect(x: 16, y: low, width: 48, height: 48)
        bars[4].frame = CGRect(x: (W - 186) / 2, y: low, width: 186, height: 48)
        bars[5].frame = CGRect(x: W - 64, y: low, width: 48, height: 48)
        strip.frame = CGRect(x: 0, y: low - 62, width: W, height: 44)
        reel.frame = CGRect(x: 16, y: low - 62 - 54, width: W - 32, height: 46)
        badge.center = CGPoint(x: W / 2, y: top + 80)
        info.bounds = CGRect(x: 0, y: 0, width: W, height: H - up)
        if isOpen { draw(v) }
    }

    // Drawing

    private func page(_ n: Int) -> PageView? {
        guard photos.indices.contains(n) else { return nil }
        let p = photos[n]
        if let v = pages[p.id] {
            // Cut to another shape, it is another page: the one there is as large as the old picture.
            if v.photo.width == p.width && v.photo.height == p.height { return v }
            v.rest(); v.removeFromSuperview()
        }
        let v = PageView(p, screen: bounds.size, scale: max(1, traitCollection.displayScale))
        pages[p.id] = v
        stage.addSubview(v)
        return v
    }
    private var now: PageView? { page(at) }
    private func slots() {
        let want = Set([at - 1, at, at + 1].filter { photos.indices.contains($0) }.map { photos[$0].id })
        for (id, p) in pages where !want.contains(id) { p.rest(); p.removeFromSuperview(); pages[id] = nil }
        for n in [at - 1, at + 1, at] { if let p = page(n) { p.n = n; stage.bringSubviewToFront(p) } }
    }
    private func draw(_ v: [Double]) {
        guard isOpen, let p = now else { return }
        let W = bounds.width, H = bounds.height, mid = CGPoint(x: W / 2, y: H / 2), i = CGFloat(v[K.i])
        // With its details the photo stands higher, and is no larger than what is left for it.
        func small(_ z: Zoom) -> CGFloat { 1 + (min(1, (up + 24) / z.fit.height) - 1) * i }
        let lift = -i * (H / 2 - (up + 24) / 2)
        if let c = crop, v[K.c] > 0.001 { p.crop(CGFloat(c.ex * v[K.c]), CGFloat(c.ey * v[K.c])) } else if p.bounds.size != p.zoom.fit { p.crop(0, 0) }
        // Along the strip a page takes over that was out of sight beside the last one.
        p.isHidden = false
        p.center = CGPoint(x: mid.x + CGFloat(v[K.x] + v[K.t]), y: mid.y + CGFloat(v[K.y]) + lift)
        let k = CGFloat(v[K.s]) * small(p.zoom)
        p.transform = CGAffineTransform(scaleX: k, y: k)
        for (id, o) in pages where id != p.photo.id {
            let n = o.n
            o.isHidden = abs(v[K.t]) < 1
            o.center = CGPoint(x: mid.x + CGFloat(v[K.t]) + CGFloat(n - at) * (W + Viewer.gap), y: mid.y + lift)
            let s = small(o.zoom)
            o.transform = CGAffineTransform(scaleX: s, y: s)
        }
        back.alpha = CGFloat(v[K.b])
        chrome.alpha = bare ? 0 : clamp(CGFloat(v[K.h]), 0, 1)
        chrome.isUserInteractionEnabled = !bare && v[K.h] > 0.5
        info.center = CGPoint(x: W / 2, y: up + info.bounds.height / 2 + (1 - i) * (H - up + 40))
        info.isHidden = i <= 0.01
        strip.place(CGFloat(v[K.f]))
    }
    private func say() {
        guard let p = photo else { return }
        var c = date.configuration
        c?.attributedTitle = AttributedString(Said.day(p.day), attributes: AttributeContainer([.font: Mona.scaled(16, 680, most: 22)]))
        c?.attributedSubtitle = AttributedString([p.place, Said.time(p.taken)].compactMap { $0 }.joined(separator: ", "), attributes: AttributeContainer([.font: Mona.scaled(13, most: 18), .foregroundColor: UIColor.soft]))
        date.configuration = c
        heart.configuration?.image = p.favourite ? .solid(.heart) : .sign(.heart)
        heart.configuration?.baseForegroundColor = p.favourite ? .petrol : .ink
        heart.accessibilityLabel = p.favourite ? "Take out of favourites" : "Favourite"
        (bars[4] as? UIVisualEffectView)?.contentView.subviews.last?.isHidden = p.video
        if v[K.i] > 0.01 { tell() }
        if reel.isUserInteractionEnabled != p.video {
            reel.isUserInteractionEnabled = p.video; reel.accessibilityElementsHidden = !p.video
            UIView.animate(withDuration: 0.2, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState]) { self.reel.alpha = p.video ? 1 : 0 }
        }
        film()
        setNeedsLayout()
    }
    /** The details are written when somebody asks for them, or rests on a photo: not while pages turn. */
    private var told: Photo?
    private func tell() {
        guard isOpen, let p = photo, told != p || details == nil else { return }
        told = p
        let page = DetailsPage(photo: p) { [weak self] in self?.showInfo(false) }
        if let d = details { d.rootView = page } else {
            let d = UIHostingController(rootView: page)
            d.view.backgroundColor = .clear
            d.safeAreaRegions = []
            info.addSubview(d.view)
            details = d
        }
        details?.view.frame = CGRect(x: 0, y: 0, width: bounds.width, height: bounds.height - up)
    }

    // Open and close

    /** The tile itself becomes the photo. */
    func show(_ p: Photo, of all: [Photo], from w: WallView?) {
        stop()
        for q in pages.values { q.rest(); q.removeFromSuperview() }
        pages = [:]
        photos = all
        at = all.firstIndex { $0.id == p.id } ?? 0
        wall = w
        bare = false; wasBare = false
        superview?.layoutIfNeeded()
        isOpen = true
        back.backgroundColor = .page
        slots()
        strip.show(all, at)
        say()
        layoutIfNeeded()
        let r = tile()
        w?.hide(p.id)
        guard let r, let z = now?.zoom, !UIAccessibility.isReduceMotionEnabled else {
            b.set([K.x: 0, K.y: 0, K.s: 1, K.c: 0, K.b: 1, K.i: 0, K.t: 0, K.h: 1, K.f: Double(at)])
            alpha = 0
            UIView.animate(withDuration: 0.18) { self.alpha = 1 }
            arrived()
            return
        }
        let c = Crop(tile: r, fit: z.fit, screen: bounds.size)
        crop = c
        b.set([K.x: c.x, K.y: c.y, K.s: c.s, K.c: 1, K.b: 0, K.i: 0, K.t: 0, K.h: 0, K.f: Double(at)])
        b.to([K.x: 0, K.y: 0, K.s: 1, K.c: 0, K.b: 1, K.h: 1], .zoom) { [weak self] there in if there { self?.arrived() } }
    }
    private func tile() -> CGRect? {
        guard let w = wall, let p = photo, w.window != nil, let r = w.rect(p.id) else { return nil }
        return w.convert(r, to: self)
    }
    private func arrived() {
        rest?.invalidate()
        rest = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.settled() } }
        UIAccessibility.post(notification: .screenChanged, argument: now)
        auto()
    }
    private var rest: Timer?
    /** At once: the app leaves the screen, and nobody sees it go. */
    func leave() {
        guard isOpen else { return }
        stop()
        ended()
    }
    private func ended() {
        if Viewer.loud { Reel.sound(false) }
        isOpen = false; isUserInteractionEnabled = true; alpha = 1
        wall?.hide(nil)
        for q in pages.values { q.rest(); q.removeFromSuperview() }
        pages = [:]
        onClose()
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }
    func close(speed s: CGPoint = .zero) {
        guard isOpen else { return }
        stop()
        if let p = photo { wall?.reveal(p.id); wall?.hide(p.id) }
        isUserInteractionEnabled = false
        let end = { [weak self] in if let self, isOpen { ended() } }
        guard let r = tile(), let z = now?.zoom, !UIAccessibility.isReduceMotionEnabled else {
            UIView.animate(withDuration: 0.18, animations: { self.alpha = 0 }) { _ in end() }
            return
        }
        let c = Crop(tile: r, fit: z.fit, screen: bounds.size)
        crop = c
        b.to([K.x: c.x, K.y: c.y, K.s: c.s, K.c: 1, K.b: 0, K.h: 0, K.i: 0, K.t: 0], .zoom, speed: [K.x: Double(s.x), K.y: Double(s.y)]) { _ in end() }
    }

    /** The library changed under it. */
    func follow(_ all: [Photo]) {
        guard isOpen, let p = photo else { return }
        let had = photos
        let byId = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let left = had.compactMap { byId[$0.id] }
        if left.isEmpty { photos = []; close(); return }
        if let n = left.firstIndex(where: { $0.id == p.id }) {
            photos = left; at = n
            slots()
            if left != had { strip.show(left, n); b.set([K.f: Double(n)]); say() }
        } else {
            // The one that was there is gone: the next one comes.
            let n = min(at, left.count - 1)
            photos = left; at = n
            slots(); strip.show(left, n); say()
            wall?.hide(photos[n].id)
            b.set([K.t: Double(bounds.width + Viewer.gap) / 2, K.f: Double(n), K.x: 0, K.y: 0, K.s: 1])
            b.to([K.t: 0], .pages)
        }
    }
    /** Edited: the picture is another. */
    func again() { guard let p = photo, let q = pages[p.id] else { return }; q.rest(); q.removeFromSuperview(); pages[p.id] = nil; slots(); draw(v) }

    // Turning pages

    @discardableResult private func go(_ n: Int, strip by: Bool = false) -> Bool {
        guard photos.indices.contains(n), n != at else { return false }
        stop()
        let d = n - at
        at = n
        slots()
        say()
        strip.mark(n)
        b.hold([K.t, K.x, K.y, K.s])
        b.set([K.x: 0, K.y: 0, K.s: 1, K.t: by ? 0 : v[K.t] + Double(CGFloat(d) * (bounds.width + Viewer.gap))])
        if by { Haptic.strip.play(); b.set([K.f: Double(n)]); arrivedLater() } else { b.to([K.t: 0, K.f: Double(n)], .pages, speed: [K.t: Double(speed)]) { [weak self] there in if there { self?.arrived() } }; soonPlays() }
        return true
    }
    private var later: Timer?
    private func arrivedLater() { later?.invalidate(); later = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.arrived() } } }
    override func accessibilityScroll(_ d: UIAccessibilityScrollDirection) -> Bool { d == .left ? go(at + 1) : d == .right ? go(at - 1) : false }
    override func accessibilityPerformEscape() -> Bool { if v[K.i] > 0.5 { showInfo(false) } else { close() }; return true }

    // Fingers

    private var lastTap: (CGPoint, Double)?, single: Timer?
    private func fromMiddle(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x - bounds.midX, y: p.y - bounds.midY) }

    private func tapped(_ p: CGPoint) {
        if v[K.i] > 0.5 { if p.y < up { showInfo(false) }; return }
        // The strip knows what to do with this itself.
        if !bare, strip.frame.contains(p) || (photo?.video == true && reel.frame.contains(p)) { return }
        let t = CACurrentMediaTime()
        if let l = lastTap, t - l.1 < 0.3, hypot(p.x - l.0.x, p.y - l.0.y) < 40 {
            single?.invalidate(); lastTap = nil
            twice(p)
            return
        }
        lastTap = (p, t)
        single?.invalidate()
        single = Timer.scheduledTimer(withTimeInterval: 0.26, repeats: false) { [weak self] _ in MainActor.assumeIsolated {
            guard let self, self.isOpen else { return }
            self.setBare(!self.bare)
            self.wasBare = self.bare
        } }
    }
    private func twice(_ p: CGPoint) {
        guard let z = now?.zoom else { return }
        if v[K.s] > 1.05 { setBare(wasBare); b.to([K.s: 1, K.x: 0, K.y: 0], .zoom); return }
        let s = z.double, q = z.toward(fromMiddle(p), s)
        setBare(true)
        sharpen(s)
        b.to([K.s: s, K.x: Double(q.x), K.y: Double(q.y)], .zoom)
        tell(s)
    }
    private func setBare(_ on: Bool) {
        guard on != bare else { return }
        bare = on
        UIView.animate(withDuration: 0.2, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState]) { self.chrome.alpha = on ? 0 : clamp(CGFloat(self.v[K.h]), 0, 1); self.back.backgroundColor = on ? .black : .page }
        chrome.isUserInteractionEnabled = !on
        (window?.rootViewController)?.setNeedsStatusBarAppearanceUpdate()
    }
    var hidesStatus: Bool { isOpen && bare }

    private func tell(_ s: Double) {
        badge.text = "\(s.formatted(.number.precision(.fractionLength(1))))×"
        let n = badge.sizeThatFits(bounds.size)
        badge.bounds = CGRect(x: 0, y: 0, width: n.width + 30, height: n.height + 14)
        badge.layer.cornerRadius = badge.bounds.height / 2
        badge.layer.removeAllAnimations()
        badge.alpha = 1
        UIView.animate(withDuration: 0.25, delay: 0.7, options: .allowUserInteraction) { self.badge.alpha = 0 }
    }
    /** The full size is asked for when somebody zooms past what is there. */
    private func sharpen(_ s: Double) {
        guard let p = now else { return }
        p.load(side: max(p.zoom.fit.width, p.zoom.fit.height) * traitCollection.displayScale * CGFloat(min(s, 4)))
        if s > 1.3 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self, weak p] in if p?.missing == true { self?.waits() } } }
    }
    private func waits() {
        note.text = "Full size comes when you're connected"
        let n = note.sizeThatFits(CGSize(width: bounds.width - 80, height: 200))
        note.frame = CGRect(x: (bounds.width - n.width - 32) / 2, y: bounds.height - safeAreaInsets.bottom - n.height - 40, width: n.width + 32, height: n.height + 16)
        note.layer.cornerRadius = 16
        note.alpha = 1
        UIView.animate(withDuration: 0.3, delay: 2.4, options: .allowUserInteraction) { self.note.alpha = 0 }
    }

    /** Also for a pinch that began on the wall and goes on here. */
    func pinch(_ p: CGPoint) -> Fingers.Pinch? {
        guard v[K.i] < 0.4, let z = now?.zoom else { return nil }
        let s0 = v[K.s], x0 = v[K.x], y0 = v[K.y], f0 = fromMiddle(p)
        b.hold([K.s, K.x, K.y, K.t])
        // Made smaller it goes back to the wall, which is where the photo is by then.
        if let p = photo { wall?.reveal(p.id); wall?.hide(p.id) }
        if v[K.c] > 0 || v[K.b] < 1 { b.to([K.c: 0, K.b: 1, K.h: 1], .zoom) }
        var last = s0
        setBare(true)
        return Fingers.Pinch(move: { [self] r, c in
            let s = z.soft(s0 * r), k = s / s0, f = fromMiddle(c)
            var to = [K.x: Double(f.x) - (Double(f0.x) - x0) * k, K.y: Double(f.y) - (Double(f0.y) - y0) * k, K.s: s]
            if s < 1 { to[K.b] = clamp(1 - (1 - s) * 2.2, 0, 1) }
            if z.passes(last, s) { Haptic.stop.play() }
            last = s
            b.set(to)
            tell(s)
        }, end: { [self] in if v[K.s] < 0.8 { close() } else { settle() } })
    }
    /** Comes to rest within its ends, with the speed the finger had. */
    private func settle(_ vx: CGFloat = 0, _ vy: CGFloat = 0) {
        guard let z = now?.zoom else { return }
        let s = clamp(v[K.s], 1, Zoom.most), k = s / v[K.s], r = z.room(s)
        if s == 1 { setBare(wasBare) }
        sharpen(s)
        b.to([K.s: s, K.x: clamp(v[K.x] * k + Double(vx) * 0.18, -Double(r.width), Double(r.width)), K.y: clamp(v[K.y] * k + Double(vy) * 0.18, -Double(r.height), Double(r.height)), K.b: 1], .pages, speed: [K.x: Double(vx), K.y: Double(vy)])
    }

    private func dragged(_ from: CGPoint, _ d: CGPoint, _ axis: Fingers.Axis) -> Fingers.Drag? {
        guard isOpen, let z = now?.zoom else { return nil }
        let x0 = v[K.x], y0 = v[K.y], t0 = v[K.t], W = bounds.width, H = Double(bounds.height)
        if !bare, v[K.i] < 0.1, strip.frame.insetBy(dx: 0, dy: -6).contains(from), axis == .x { return along() }
        // Tap, tap and slide: one finger zooms. Down is closer.
        if let l = lastTap, CACurrentMediaTime() - l.1 < 0.42, v[K.s] < 1.02, axis == .y, hypot(from.x - l.0.x, from.y - l.0.y) < 40 {
            single?.invalidate(); lastTap = nil
            guard let p = pinch(from) else { return nil }
            return Fingers.Drag(move: { _, dy, _ in p.move(exp(Double(dy) / 160), from) }, end: { _, _, _ in p.end() })
        }
        if v[K.s] > 1.02 {
            b.hold([K.x, K.y])
            return Fingers.Drag(move: { [self] dx, dy, _ in
                let r = z.room(v[K.s])
                func soft(_ q: Double, _ m: Double) -> Double { abs(q) <= m ? q : (q < 0 ? -1 : 1) * (m + rubber(abs(q) - m, Double(W)) * 0.9) }
                b.set([K.x: soft(x0 + Double(dx), Double(r.width)), K.y: soft(y0 + Double(dy), Double(r.height))])
            }, end: { [self] vx, vy, _ in
                // At the edge, going on turns the page.
                let past = abs(v[K.x]) - Double(z.room(v[K.s]).width)
                if past > 70, abs(vx) > 200 { speed = vx; if go(at - (v[K.x] > 0 ? 1 : -1)) { setBare(wasBare); return } }
                settle(vx, vy)
            })
        }
        if v[K.i] > 0.02 || (axis == .y && d.y < 0) {
            if axis == .x { return nil }
            let i0 = v[K.i]
            tell()
            return Fingers.Drag(move: { [self] _, dy, _ in
                var i = i0 - Double(dy) / 420
                if i > 1 { i = 1 + rubber((i - 1) * 420, H) / 420 * 0.5 }
                b.set([K.i: max(0, i), K.h: 1 - clamp(i * 2, 0, 1)])
            }, end: { [self] _, vy, _ in showInfo(vy < -300 ? true : vy > 300 ? false : v[K.i] > 0.5, speed: -Double(vy) / 420) })
        }
        if axis == .x {
            b.hold([K.t])
            return Fingers.Drag(move: { [self] dx, _, _ in
                var t = t0 + Double(dx)
                if (t > 0 && at == 0) || (t < 0 && at == photos.count - 1) { t = rubber(t, Double(W)) }
                b.set([K.t: t])
            }, end: { [self] vx, _, cancelled in
                let far = CGFloat(v[K.t])
                // A light flick is enough, and one back takes it back.
                let by = cancelled || far == 0 ? 0 : far < 0 ? (vx < -300 || (far < -W / 2 && vx < 300) ? 1 : 0) : (vx > 300 || (far > W / 2 && vx > -300) ? -1 : 0)
                speed = vx
                if by == 0 || !go(at + by) { b.to([K.t: 0], .pages, speed: [K.t: Double(vx)]) }
            })
        }
        // Pulled down: it follows and shrinks, and the wall is behind it.
        var past = false
        let f0 = fromMiddle(from)
        if let p = photo { wall?.reveal(p.id); wall?.hide(p.id) }
        return Fingers.Drag(move: { [self] dx, dy, _ in
            // It shrinks towards the finger, so that what the finger is on stays under it.
            let q = Double(max(0, dy)), s = 1 - min(0.42, q / 1100)
            b.set([K.x: Double(dx) + Double(f0.x) * (1 - s), K.y: Double(dy) + Double(f0.y) * (1 - s), K.s: s, K.b: clamp(1 - q / 330, 0, 1), K.h: clamp(1 - q / 90, 0, 1)])
            if (q > 96) != past { past.toggle(); if past { Haptic.letGo.play() } }
        }, end: { [self] vx, vy, cancelled in
            if !cancelled, (past && vy > -200) || vy > 650 { if !past { Haptic.letGo.play() }; close(speed: CGPoint(x: vx, y: vy)) } else {
                b.to([K.x: 0, K.y: 0, K.s: 1, K.b: 1, K.h: 1], .zoom, speed: [K.x: Double(vx), K.y: Double(vy)])
            }
        })
    }
    private func along() -> Fingers.Drag {
        let f0 = v[K.f]
        return Fingers.Drag(move: { [self] dx, _, _ in
            let f = clamp(f0 - Double(dx) / Double(Strip.step), -0.4, Double(photos.count) - 0.6)
            let n = clamp(Int(f.rounded()), 0, photos.count - 1)
            if n != at { go(n, strip: true) }
            b.set([K.f: f])
        }, end: { [self] _, _, _ in b.to([K.f: Double(at)], .pages) })
    }

    func showInfo(_ on: Bool?, speed s: Double = 0) {
        let on = on ?? (v[K.i] < 0.5)
        if on { setBare(false); tell() }
        b.to([K.i: on ? 1 : 0, K.h: on ? 0 : 1, K.x: 0, K.y: 0, K.s: 1], .sheets, speed: [K.i: s]) { there in if there, on { UIAccessibility.post(notification: .screenChanged, argument: nil) } }
    }
    private func love() {
        guard var p = photo else { return }
        p.favourite.toggle()
        photos[at] = p
        Haptic.heart.play()
        say()
        heart.imageView?.transform = CGAffineTransform(scaleX: 0.4, y: 0.4)
        UIView.animate(withDuration: 0.5, delay: 0, usingSpringWithDamping: 0.42, initialSpringVelocity: 0, options: .allowUserInteraction) { self.heart.imageView?.transform = .identity }
        Model.shared.favourite([p], p.favourite)
    }

    // Videos and live photos

    /** Once somebody turned the sound on, the next video has it too, for as long as the app is open. */
    private static var loud = false
    /** The photo that was played by itself: once each time it comes. */
    private var began: String?
    private func film() { if let p = now, p.photo.video { reel.show(p.reel, length: p.photo.duration, muted: !Viewer.loud) } }
    private func auto() {
        guard let p = photo, p.video, began != p.id else { return }
        began = p.id
        if Model.shared.settings.playVideos { start() }
    }
    /** It plays as soon as its page is there, not only when the last bit of the spring is over. */
    private func soonPlays() { later?.invalidate(); later = Timer.scheduledTimer(withTimeInterval: 0.22, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.auto() } } }
    /** Nobody turned the page for a moment: what comes next is made ready, and what is behind begins anew. */
    private func settled() {
        tell()
        for p in pages.values { if p.photo.id == photo?.id { p.film(near: true) } else { p.film(near: true) { r in if let r, r.at > 0 { r.seek(0) } } } }
    }
    private func start(then: ((Reel) -> Void)? = nil) {
        guard isOpen, let p = now, p.photo.video else { return }
        p.film(near: false) { [weak self, weak p] r in
            guard let self, let p, p === self.now, self.isOpen else { return }
            guard let r else { self.note.alpha = 0; self.waits(); return }
            r.muted = !Viewer.loud
            Reel.sound(Viewer.loud)
            r.tell = { [weak self, weak p] in if let self, let p, p === self.now { self.film() } }
            if let then { then(r) } else { r.play(true) }
        }
    }
    private func press() {
        if let r = now?.reel, r.plays { r.play(false); return }
        // Who starts it by hand wants to hear it.
        if !Model.shared.settings.playVideos, now?.reel?.at ?? 0 == 0 { Viewer.loud = true }
        start()
    }
    private func hush() {
        Viewer.loud.toggle()
        now?.reel?.muted = !Viewer.loud
        Reel.sound(Viewer.loud)
        film()
    }
    private func scrub(_ s: Double, _ ended: Bool) {
        func go(_ r: Reel) { r.hold(); r.seek(s, exact: ended); if ended { r.go() } }
        if let r = now?.reel { go(r) } else { start(then: go) }
    }
    private func stop() {
        later?.invalidate()
        for p in pages.values { if p.reel?.plays == true { p.reel?.play(false) } }
        began = nil
    }
    private func held() -> Fingers.Drag? {
        guard let p = now, p.photo.live, v[K.i] < 0.1 else { return nil }
        Model.shared.pictures.live(p.photo, size: p.zoom.fit) { [weak p] l in
            guard let p, let l else { return }
            let v = p.live ?? PHLivePhotoView(frame: p.picture.frame)
            v.isUserInteractionEnabled = false
            v.contentMode = .scaleAspectFill
            v.livePhoto = l
            if p.live == nil { p.live = v; p.addSubview(v) }
            v.startPlayback(with: .full)
        }
        return Fingers.Drag(move: { _, _, _ in }, end: { [weak p] _, _, _ in p?.live?.stopPlayback(); p?.live?.removeFromSuperview(); p?.live = nil })
    }
}

/** All photos in a row at the bottom; a finger along it runs through them. */
final class Strip: UIView {
    static let step: CGFloat = 30
    private var photos: [Photo] = [], at = 0, x: CGFloat = 0
    private var tiles = [Int: UIImageView]()
    private let fade = CAGradientLayer()
    var pick: (Int) -> Void = { _ in }
    override init(frame: CGRect) {
        super.init(frame: frame)
        fade.colors = [UIColor.clear.cgColor, UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
        fade.locations = [0, 0.12, 0.88, 1]; fade.startPoint = CGPoint(x: 0, y: 0.5); fade.endPoint = CGPoint(x: 1, y: 0.5)
        layer.mask = fade
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
        isAccessibilityElement = true
        accessibilityLabel = "All photos"
        accessibilityTraits = .adjustable
        accessibilityIdentifier = "strip"
    }
    required init?(coder: NSCoder) { fatalError() }
    override var accessibilityValue: String? { get { "\(at + 1) of \(photos.count)" } set {} }
    override func accessibilityIncrement() { if at + 1 < photos.count { pick(at + 1) } }
    override func accessibilityDecrement() { if at > 0 { pick(at - 1) } }
    override func layoutSubviews() { super.layoutSubviews(); fade.frame = bounds }
    @objc private func tapped(_ g: UITapGestureRecognizer) {
        let p = g.location(in: self).x
        if let n = tiles.first(where: { $0.value.frame.insetBy(dx: -1, dy: -4).contains(CGPoint(x: p, y: 20)) })?.key { pick(n) }
    }

    func show(_ all: [Photo], _ n: Int) {
        for t in tiles.values { t.removeFromSuperview() }
        tiles = [:]; photos = all; at = n
        place(CGFloat(n))
    }
    func mark(_ n: Int) { at = n; UIView.animate(withDuration: 0.2, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState]) { self.place(self.x) } }
    /** `f`: which photo is in the middle, with what lies between two. */
    func place(_ f: CGFloat) {
        x = f
        guard !photos.isEmpty, bounds.width > 0 else { return }
        let half = Int(bounds.width / Strip.step / 2) + 2, c = min(photos.count - 1, max(0, Int(f.rounded())))
        // Never outside of them: where a page with few photos opens, `f` is for a moment that of a longer one.
        let want = max(0, c - half) ... min(photos.count - 1, c + half)
        for (n, t) in tiles where !want.contains(n) { t.removeFromSuperview(); tiles[n] = nil }
        for n in want {
            let on = n == at, w: CGFloat = on ? 44 : 28
            let mid = bounds.midX + (CGFloat(n) - f) * Strip.step + (n > at ? 9 : n < at ? -9 : 0)
            let r = CGRect(x: mid - w / 2, y: 2, width: w, height: 40)
            if let t = tiles[n] { t.frame = r; t.layer.cornerRadius = on ? 7 : 3 } else {
                let t = UIImageView(frame: r), p = photos[n]
                t.contentMode = .scaleAspectFill; t.clipsToBounds = true; t.backgroundColor = .pressed; t.layer.cornerRadius = on ? 7 : 3
                t.image = Model.shared.pictures.atOnce(p.id)
                Model.shared.pictures.ask(p, side: 130, square: true, give: { [weak t] i, _ in t?.image = i })
                UIView.performWithoutAnimation { addSubview(t) }
                tiles[n] = t
            }
        }
    }
}
