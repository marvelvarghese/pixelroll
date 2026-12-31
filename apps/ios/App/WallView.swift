import Engine
import UIKit

/** One photo on the wall. It is never empty: a very small picture is there before the right one. There can be six hundred on the screen, so what only some of them show is made for those. */
final class TileView: UIView {
    private let picture = UIImageView()
    private var length: UILabel?
    private var tick: UIImageView?
    private(set) var photo: Photo?
    private var asked: Pictures.Asked?
    private var side: CGFloat = 0
    private(set) var picked = false
    var act: ((TileView, Act) -> Bool)?
    enum Act { case open, pick, look }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .pressed
        clipsToBounds = true
        picture.contentMode = .scaleAspectFill
        picture.clipsToBounds = true
        addSubview(picture)
        isAccessibilityElement = true
        accessibilityIdentifier = "photo"
    }
    required init?(coder: NSCoder) { fatalError() }
    /** Only made for whoever asks: it takes longer than all the rest of a tile. */
    override var accessibilityLabel: String? { get { photo.map { Said.aloud($0) } } set {} }

    /** - Returns: whether the right picture is still to be asked for, with `fetch`. */
    @discardableResult func show(_ p: Photo, side s: CGFloat, picked on: Bool, later: Bool = false) -> Bool {
        let same = photo?.id == p.id
        if !same || s != side {
            if !same {
                Model.shared.pictures.stop(asked)
                asked = nil
                picture.image = Model.shared.pictures.atOnce(p.id)
            }
            side = s
            // What is there may do; one that is much larger glitters as it moves.
            let want = s * traitCollection.displayScale
            waits = picture.image.map { let had = min($0.size.width, $0.size.height) * $0.scale; return had < want || had > want * 4 } ?? true
        }
        photo = p
        pick(on, animated: false)
        setNeedsLayout()
        if waits, !later { fetch() }
        return waits
    }
    private var waits = false
    /** The picture at the size it is drawn. */
    func fetch() {
        guard waits, let p = photo else { return }
        waits = false
        Model.shared.pictures.stop(asked)
        asked = Model.shared.pictures.ask(p, side: side * traitCollection.displayScale, square: true, give: { [weak self] i, _ in
            guard let self, self.photo?.id == p.id else { return }
            self.picture.image = i
            #if DEBUG
            if Frames.first == nil { Frames.photos() }
            #endif
        })
    }
    /** Its picture is another now. */
    func again() { guard let p = photo else { return }; side = 0; photo = nil; let was = picture.image; show(p, side: bounds.width, picked: picked); if picture.image == nil { picture.image = was } }
    var drawn: Bool { picture.image != nil }
    func rest() { Model.shared.pictures.stop(asked); asked = nil; waits = false; photo = nil; side = 0; picture.image = nil; layer.removeAllAnimations(); alpha = 1; transform = .identity; isHidden = false; pick(false, animated: false) }

    func pick(_ on: Bool, animated: Bool, after: Double = 0) {
        accessibilityTraits = on ? [.image, .selected] : .image
        guard on != picked else { return }
        picked = on
        let tick = self.tick ?? made()
        tick.isHidden = false
        let change = { [self] in
            picture.transform = on ? CGAffineTransform(scaleX: 0.88, y: 0.88) : .identity
            picture.layer.cornerRadius = on ? 8 : 0
            tick.transform = on ? (bounds.width < 70 ? CGAffineTransform(scaleX: 0.7, y: 0.7) : .identity) : CGAffineTransform(scaleX: 0.001, y: 0.001)
        }
        guard animated else { change(); tick.isHidden = !on; return }
        if after > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in if self?.picked == on { glide(.menus, change) } } } else { glide(.menus, change) }
    }
    private func label() -> UILabel {
        let l = UILabel()
        l.font = Mona.scaled(13, 620, most: 18)
        l.textColor = .white
        l.backgroundColor = .dark
        l.textAlignment = .center
        l.clipsToBounds = true
        picture.addSubview(l)
        length = l
        return l
    }
    private func made() -> UIImageView {
        let t = UIImageView(image: .sign(.check, 15, line: 3))
        t.contentMode = .center
        t.backgroundColor = .petrol
        t.tintColor = .onPetrol
        t.layer.borderWidth = 2
        t.layer.cornerRadius = 13
        t.bounds = CGRect(x: 0, y: 0, width: 26, height: 26)
        t.transform = CGAffineTransform(scaleX: 0.001, y: 0.001)
        addSubview(t)
        tick = t
        UIView.performWithoutAnimation { place(t) }
        return t
    }
    private func place(_ t: UIImageView) {
        let small = bounds.width < 70
        t.center = CGPoint(x: bounds.width - (small ? 11 : 19), y: bounds.height - (small ? 11 : 19))
        t.layer.borderColor = UIColor.page.resolvedColor(with: traitCollection).cgColor
    }
    /** It was held: it gives a little jump before it steps back. */
    func jump() { picture.transform = CGAffineTransform(scaleX: 1.1, y: 1.1); glide(.menus) { self.picture.transform = CGAffineTransform(scaleX: 0.88, y: 0.88) } }

    override func layoutSubviews() {
        super.layoutSubviews()
        picture.bounds = bounds
        picture.center = CGPoint(x: bounds.midX, y: bounds.midY)
        let says = bounds.width >= 70 && photo?.video == true
        if says, let p = photo {
            let l = length ?? label()
            l.text = Said.length(p.duration)
            let s = l.sizeThatFits(bounds.size)
            l.frame = CGRect(x: bounds.width - s.width - 20, y: bounds.height - s.height - 8, width: s.width + 14, height: s.height + 2)
            l.layer.cornerRadius = l.bounds.height / 2
        }
        length?.isHidden = !says
        if let tick { place(tick) }
    }
    override func accessibilityActivate() -> Bool { act?(self, .open) ?? false }
    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { [UIAccessibilityCustomAction(name: picked ? "Let go" : "Pick") { [weak self] _ in self.map { $0.act?($0, .pick) ?? false } ?? false }, UIAccessibilityCustomAction(name: "Look closer") { [weak self] _ in self.map { $0.act?($0, .look) ?? false } ?? false }] }
        set {}
    }
}

/** The name of a day, a month or a year between the photos. */
final class HeadView: UIView {
    private let name = UILabel(), more = UILabel(), circle = UIImageView()
    private(set) var head: WallHead?
    var toggle: (() -> Void)?
    override init(frame: CGRect) {
        super.init(frame: frame)
        name.font = Mona.scaled(17, 680, 110, most: 24); name.textColor = .ink
        more.font = Mona.scaled(14, most: 18); more.textColor = .soft; more.textAlignment = .right
        circle.contentMode = .center; circle.layer.cornerRadius = 13; circle.layer.borderWidth = 2; circle.tintColor = .onPetrol
        for v in [name, more, circle] { addSubview(v) }
        isAccessibilityElement = true
        accessibilityIdentifier = "section"
    }
    required init?(coder: NSCoder) { fatalError() }
    func show(_ h: WallHead, _ photos: [Photo], columns: Int, picking: Bool, all: Bool) {
        if head != h {
            head = h
            name.text = columns > 6 ? String(h.key.year) : columns > 4 ? Said.month(h.key) : Said.day(h.key)
            if columns > 4 { more.text = Said.photos(h.photos.count) } else {
                var seen = [String]()
                for i in h.photos { if let p = photos[i].place, !seen.contains(p) { seen.append(p); if seen.count == 3 { break } } }
                more.text = seen.joined(separator: ", ")
            }
            accessibilityLabel = [name.text, more.text].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
        }
        circle.isHidden = !picking
        circle.backgroundColor = all ? .petrol : .clear
        circle.image = all ? .sign(.check, 15, line: 3) : nil
        circle.layer.borderColor = (all ? UIColor.petrol : .soft).resolvedColor(with: traitCollection).cgColor
        accessibilityTraits = all && picking ? [.header, .selected] : .header
        accessibilityHint = picking ? "Picks them all" : nil
        setNeedsLayout()
    }
    override func accessibilityActivate() -> Bool { toggle?(); return toggle != nil }
    override func layoutSubviews() {
        super.layoutSubviews()
        let right: CGFloat = circle.isHidden ? 16 : 50
        let n = name.sizeThatFits(bounds.size)
        name.frame = CGRect(x: 16, y: bounds.height - n.height - 7, width: min(n.width, bounds.width - 32 - right), height: n.height)
        let m = more.sizeThatFits(bounds.size)
        more.frame = CGRect(x: name.frame.maxX + 12, y: name.frame.maxY - m.height - 1, width: max(0, bounds.width - right - name.frame.maxX - 12), height: m.height)
        circle.frame = CGRect(x: bounds.width - 38, y: bounds.height - 32, width: 26, height: 26)
    }
}

/** Shows as much of a layout as is asked for, with live tiles. */
final class TileHost: UIView {
    fileprivate(set) var tiles = [String: TileView]()
    fileprivate(set) var heads = [Day: HeadView]()
    private var spare: TileSpare
    private var shown: (Range<Int>, Range<Int>, WallLayout)?
    /** Their pictures are still to be asked for: more at once than fit in one frame. */
    private var late = [TileView](), asking = false
    /** The fingers are the wall's: a tile that goes away under one would take the movement with it. */
    override func hitTest(_ p: CGPoint, with e: UIEvent?) -> UIView? { nil }
    /** Something lies over them. */
    var quiet = false
    /** Read aloud in the order they are seen in, whichever was put here first. */
    override var accessibilityElements: [Any]? {
        get { quiet ? [] : (Array(heads.values) as [UIView] + Array(tiles.values) as [UIView]).filter { !$0.isHidden }.sorted { ($0.frame.minY.rounded(), $0.frame.minX) < ($1.frame.minY.rounded(), $1.frame.minX) } }
        set {}
    }
    init(_ s: TileSpare) { spare = s; super.init(frame: .zero); layer.anchorPoint = .zero }
    required init?(coder: NSCoder) { fatalError() }

    /** Nothing is done where the same photos are to be seen as before. */
    func fill(_ L: WallLayout, _ photos: [Photo], _ a: CGFloat, _ b: CGFloat, wall: WallView, again: Bool = false) {
        let see = L.visible(a, b), names = L.headsVisible(a, b)
        if !again, let s = shown, s.0 == see, s.1 == names, s.2 === L { return }
        // Those that were there already, in this very layout, have nothing to do.
        let stays = !again && shown?.2 === L
        shown = (see, names, L)
        Model.shared.pictures.prepare(see.compactMap { tiles[photos[$0].id] == nil ? photos[$0].localId : nil })
        var left = tiles
        for i in see { left[photos[i].id] = nil }
        for (id, t) in left { tiles[id] = nil; spare.put(t) }
        var new = 0
        UIView.performWithoutAnimation {
            for i in see {
                let p = photos[i], f = L.frames[i]
                if stays, let had = tiles[p.id], had.frame == f { continue }
                let t: TileView
                if let had = tiles[p.id] { t = had } else { t = spare.take(); tiles[p.id] = t; insertSubview(t, at: 0); t.act = { [weak wall] t, a in wall?.act(t, a) ?? false } }
                if t.frame != f { t.frame = f }
                new += 1
                if t.show(p, side: L.columns == 1 ? max(f.width, f.height) : f.width, picked: wall.chosen.contains(p.id), later: new > 40) { late.append(t) }
                t.isHidden = wall.hiddenPhoto == p.id
                t.layoutIfNeeded()
            }
            var gone = heads
            for h in L.heads[names] { gone[h.key] = nil }
            for (k, v) in gone { heads[k] = nil; v.removeFromSuperview() }
            for h in L.heads[names] {
                let v = heads[h.key] ?? HeadView()
                if v.superview == nil { heads[h.key] = v; addSubview(v); v.toggle = { [weak wall] in wall?.toggle(h) } }
                v.frame = CGRect(x: 0, y: h.y, width: wall.bounds.width, height: WallHead.height)
                v.show(h, photos, columns: L.columns, picking: wall.picking, all: wall.picking && h.photos.allSatisfy { wall.chosen.contains(photos[$0].id) })
                v.layoutIfNeeded()
            }
        }
        more()
    }
    private func more() {
        guard !asking, !late.isEmpty else { return }
        asking = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.012) { [weak self] in
            guard let self else { return }
            asking = false
            for t in late.suffix(40) { t.fetch() }
            late.removeLast(min(40, late.count))
            more()
        }
    }
    func empty() { late = []; for t in tiles.values { spare.put(t) }; tiles = [:]; for h in heads.values { h.removeFromSuperview() }; heads = [:]; shown = nil }
    fileprivate func lose(_ id: String) -> TileView? { tiles.removeValue(forKey: id) }
    fileprivate func forgetWhatIsShown() { shown = nil }
}
/** Tiles that are not needed just now. */
final class TileSpare {
    private var all = [TileView]()
    func take() -> TileView { all.popLast() ?? TileView() }
    func put(_ t: TileView) { t.removeFromSuperview(); t.rest(); if all.count < 700 { all.append(t) } }
    /** The small sizes need hundreds: they are made while nothing moves, so that no pinch waits for them. */
    func prepare() {
        guard all.count < 420 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            if Calm.now { for _ in 0 ..< 12 { self?.all.append(TileView()) } }
            self?.prepare()
        }
    }
}
/** A layout that is drawn at another size: where its rows go on, they do so beside it, so that there is no end to it. */
private final class Flowing: UIView {
    let host: TileHost
    override class var layerClass: AnyClass { CAReplicatorLayer.self }
    init(_ s: TileSpare) { host = TileHost(s); super.init(frame: .zero); addSubview(host) }
    required init?(coder: NSCoder) { fatalError() }
    func put(_ l: WallPinch.Layer, _ L: WallLayout) {
        guard let all = layer as? CAReplicatorLayer else { return }
        let k = CGFloat(l.scale), across = (L.width + L.gap) * k, down = L.step * k
        // The first is the one on the left, and each after it stands a row higher.
        let goesOn = L.flows && (l.move.x > 0 || l.move.x + L.width * k < L.width)
        all.instanceCount = goesOn ? 3 : 1
        all.instanceTransform = CATransform3DMakeTranslation(across, -down, 0)
        host.layer.setAffineTransform(CGAffineTransform(a: k, b: 0, c: 0, d: k, tx: l.move.x - (goesOn ? across : 0), ty: l.move.y + (goesOn ? down : 0)))
        alpha = l.alpha
    }
}

/**
 * The wall: photos that touch, in several sizes, with a pinch that runs through
 * them. It scrolls as every iPhone list does; where the photos are is its own.
 */
final class WallView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    let scroll = UIScrollView()
    private let spare = TileSpare()
    private lazy var host = TileHost(spare)
    /** The two sizes, while two fingers move. */
    private let over = UIView()
    private lazy var rowsA = Flowing(spare)
    private lazy var rowsB = Flowing(spare)
    private let foot = UILabel()
    private let years = YearsHandle()
    private(set) var header: UIView?
    private var headerHeight: CGFloat = 0

    /** In the order they are shown in. */
    private(set) var photos: [Photo] = []
    private var index = [String: Int]()
    private var layouts = [Int: (WallPlan, WallLayout)]()
    let sizes: [Int]
    private(set) var size: Int
    /** The size somebody chose. It comes back when there are photos enough for it again. */
    private var wanted: Int
    private(set) var newestLast: Bool
    private(set) var sections: Bool
    private(set) var bigFavourites: Bool
    var room = UIEdgeInsets.zero { didSet { if room != oldValue { relay(keepEnd: true) } } }
    var saysHowMany = false
    var showsYears = false
    private(set) var hiddenPhoto: String?

    private(set) var picking = false
    private(set) var chosen = Chosen()
    var onOpen: (Photo) -> Void = { _ in }
    /** Going on past the largest size: the photo opens under the same fingers. */
    var onPinchOpen: ((Photo, CGPoint) -> Fingers.Pinch?)?
    var onChoice: () -> Void = {}
    var onPicking: (Bool) -> Void = { _ in }
    var onSee: (Photo?, _ columns: Int) -> Void = { _, _ in }
    var onSize: (_ n: Int, _ chosen: Bool) -> Void = { _, _ in }
    /** The photos it shows are others now. */
    var onShow: () -> Void = {}
    var onLook: ((Photo, TileView?) -> Peek?)?
    /** Whether it is away from the end where it starts. */
    var onAway: ((Bool) -> Void)?
    /** A finger moves it, or it still runs from one. */
    var runs: Bool { scroll.isTracking || scroll.isDragging || scroll.isDecelerating || years.running }

    var columns: Int { sizes[size] }
    var layout: WallLayout { lay(size) }

    init(sizes: [Int], size: Int, newestLast: Bool, sections: Bool = false, bigFavourites: Bool = false, header: UIView? = nil, headerHeight: CGFloat = 0) {
        self.sizes = sizes; self.size = clamp(size, 0, sizes.count - 1); wanted = self.size; self.newestLast = newestLast; self.sections = sections; self.bigFavourites = bigFavourites; self.header = header; self.headerHeight = headerHeight
        super.init(frame: .zero)
        backgroundColor = .page
        scroll.delegate = self
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.showsVerticalScrollIndicator = false
        scroll.alwaysBounceVertical = true
        scroll.scrollsToTop = true
        scroll.panGestureRecognizer.maximumNumberOfTouches = 1
        scroll.accessibilityIdentifier = "wall"
        addSubview(scroll)
        scroll.addSubview(host)
        if let header { scroll.addSubview(header) }
        foot.font = Mona.scaled(14, 560, most: 22); foot.textColor = .soft; foot.textAlignment = .center
        scroll.addSubview(foot)
        over.isHidden = true; over.isUserInteractionEnabled = false; over.clipsToBounds = true
        over.addSubview(rowsA); over.addSubview(rowsB)
        addSubview(over)
        years.wall = self
        addSubview(years)
        gestures()
        // The colours that are kept as they were drawn are those of the light or the dark.
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (w: WallView, _: UITraitCollection) in w.host.forgetWhatIsShown(); if w.bounds.width > 0 { w.paint(again: true) } }
        NotificationCenter.default.addObserver(self, selector: #selector(edited), name: .pictureChanged, object: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc private func edited(_ n: Notification) { for id in n.object as? Set<String> ?? [] { host.tiles[id]?.again() } }

    // Where everything is

    private func plan(_ columns: Int) -> WallPlan {
        var p = WallPlan(width: bounds.width, screen: bounds.height)
        p.sections = sections; p.newestLast = newestLast; p.bigFavourites = bigFavourites; p.dot = 1 / max(1, traitCollection.displayScale)
        // The first photo is clear of the buttons, so that it can be seen and pressed. Scrolled, the photos go on under them.
        p.top = header != nil ? headerHeight + 4 : room.top
        // The smallest go on under the bar, to the very edge: seen from that far there is no last row to press.
        p.bottom = columns > 6 ? 0 : room.bottom + (saysHowMany ? 44 : 0)
        return p
    }
    private func lay(_ n: Int) -> WallLayout {
        let p = plan(sizes[n])
        if let l = layouts[n], l.0 == p { return l.1 }
        let l = WallLayout(photos, columns: sizes[n], plan: p)
        layouts[n] = (p, l)
        return l
    }
    private var most: CGFloat { max(0, layout.height - bounds.height) }
    /** The smallest size in which the photos still fill the screen: there is no going past it. */
    var furthest: Int { bounds.height > 0 && !photos.isEmpty ? WallLayout.furthest(sizes, photos: photos.count, width: bounds.width, screen: bounds.height - headerHeight) : sizes.count - 1 }
    private func holdSize() {
        let n = min(wanted, furthest)
        guard n != size else { return }
        size = n
        onSize(n, false)
    }

    private func set(_ all: [Photo]) {
        photos = newestLast ? all : all.reversed()
        index = Dictionary(photos.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { a, _ in a })
        layouts = [:]
        holdSize()
        chosen.keep(within: Set(index.keys))
    }
    private func fit() {
        scroll.contentSize = CGSize(width: bounds.width, height: max(layout.height, bounds.height + (header == nil ? 0 : 1)))
        // As large as what is on it: VoiceOver leaves out what stands outside.
        host.frame = CGRect(x: 0, y: 0, width: bounds.width, height: layout.end)
        header?.frame = CGRect(x: 0, y: 0, width: bounds.width, height: headerHeight)
        foot.isHidden = !saysHowMany || photos.isEmpty || columns > 6
        let v = photos.count { $0.video }, n = photos.count - v
        foot.text = [n > 0 || v == 0 ? Said.photos(n) : nil, v > 0 ? (v == 1 ? "1 video" : "\(v.formatted()) videos") : nil].compactMap { $0 }.joined(separator: ", ")
        foot.frame = CGRect(x: 16, y: layout.end + 8, width: bounds.width - 32, height: 24)
    }
    private func paint(again: Bool = false) {
        let y = scroll.contentOffset.y
        host.fill(layout, photos, y - ahead, y + bounds.height + ahead, wall: self, again: again)
        soon(y)
        #if DEBUG
        if !photos.isEmpty { Frames.mark("wall") }
        if Frames.first == nil, host.tiles.values.contains(where: \.drawn) { Frames.photos() }
        #endif
    }
    /** Tiles are there before they come into sight; the smallest are too many for a whole screen of it. */
    private var ahead: CGFloat { columns > 11 ? 140 : columns >= 7 ? 300 : max(300, bounds.height * 0.8) }
    /** The phone gets the pictures of two more screens ready, and lets go of those that are far away. */
    private var made: (Range<Int>, WallLayout, CGFloat)?
    private func soon(_ y: CGFloat) {
        let L = layout, H = bounds.height
        if let m = made, m.1 === L, abs(m.2 - y) < H / 3 { return }
        let want = L.visible(y - 2 * H, y + 3 * H), known = made.map { $0.1 === L } ?? false, had = known ? made!.0 : 0 ..< 0
        if !known { Model.shared.pictures.letGo() }
        made = (want, L, y)
        let same = want.clamped(to: had)
        let come = same.isEmpty ? [want] : [want.lowerBound ..< same.lowerBound, same.upperBound ..< want.upperBound]
        let go = same.isEmpty ? [had] : [had.lowerBound ..< same.lowerBound, same.upperBound ..< had.upperBound]
        Model.shared.pictures.soon(come.flatMap { photos[$0] }, away: go.flatMap { photos[$0] }, side: (L.columns == 1 ? bounds.width : L.tile) * traitCollection.displayScale)
    }
    private func relay(keepEnd: Bool = false) {
        guard bounds.width > 0 else { return }
        let atEnd = scroll.contentOffset.y >= scroll.contentSize.height - bounds.height - 6
        fit()
        if keepEnd, atEnd, newestLast { scroll.contentOffset.y = most }
        paint(again: true)
        seen()
    }
    private var first = true
    override func layoutSubviews() {
        super.layoutSubviews()
        let changed = scroll.bounds.size != bounds.size
        // Turned round, or the first time.
        let anchor = changed && !first ? host.tiles.values.compactMap(\.photo).min { abs((index[$0.id].map { layout.frames[$0].midY } ?? 0) - scroll.contentOffset.y - bounds.midY) < abs((index[$1.id].map { layout.frames[$0].midY } ?? 0) - scroll.contentOffset.y - bounds.midY) } : nil
        scroll.frame = bounds
        over.frame = bounds
        rowsA.frame = over.bounds; rowsB.frame = over.bounds
        guard changed, bounds.width > 0 else { return }
        layouts = [:]
        holdSize()
        fit()
        if first { first = false; toStart(); if sizes.contains(where: { $0 > 6 }) { spare.prepare() } } else if let a = anchor, let i = index[a.id] { scroll.contentOffset.y = clamp(layout.frames[i].midY - bounds.midY, 0, most) }
        paint(again: true)
        seen()
    }
    func toStart(animated: Bool = false) { scroll.setContentOffset(CGPoint(x: 0, y: newestLast && header == nil ? most : 0), animated: animated) }

    /** What was last given, in the order it came in, and what came while the wall was moving. */
    private var given: [Photo] = [], waiting: [Photo]?
    /** New photos. Where some come, go or change size, the others make room in one movement. */
    func show(_ all: [Photo], animated: Bool = true) {
        if all == given { waiting = nil; return }
        // It is not stopped under somebody's finger: what is new waits until it rests.
        if runs, !photos.isEmpty { waiting = all; return }
        waiting = nil
        given = all
        let now = newestLast ? all : all.reversed()
        if now == photos { return }
        defer { onShow() }
        // The same photos in the same places: a heart, or a copy that is safe now.
        if bounds.width > 0, !pinching, now.count == photos.count, zip(now, photos).allSatisfy({ $0.id == $1.id && $0.day == $1.day && $0.width == $1.width && $0.height == $1.height && ($0.favourite == $1.favourite || !bigFavourites) }) { photos = Array(now); paint(again: true); return }
        if bounds.width == 0 || photos.isEmpty || !animated || pinching { endPinch(); set(all); if bounds.width > 0 { let keep = scroll.contentOffset.y; fit(); if first || photos.isEmpty || keep == 0 { toStart() }; paint(again: true); seen() }; return }
        makeRoom { set(all) }
    }
    func change(sections s: Bool? = nil, bigFavourites b: Bool? = nil, newestLast n: Bool? = nil) {
        if let n, n != newestLast {
            endPinch()
            // To the newest, wherever that is now. In between lies the whole library, so nothing flies there.
            UIView.transition(with: self, duration: bounds.width > 0 ? 0.2 : 0, options: [.transitionCrossDissolve, .allowUserInteraction]) { [self] in
                newestLast = n
                let all = Array(photos.reversed())
                photos = []
                set(n ? all : all.reversed())
                fit(); toStart(); paint(again: true); seen()
            }
            onShow()
            return
        }
        guard (s ?? sections) != sections || (b ?? bigFavourites) != bigFavourites else { return }
        makeRoom { if let s { sections = s }; if let b { bigFavourites = b }; layouts = [:] }
    }
    private func makeRoom(_ change: () -> Void) {
        endPinch()
        let old = layout, oldIndex = index, at = scroll.contentOffset.y, hadNames = sections
        let atEnd = newestLast && header == nil ? at >= most - 6 : at <= 6
        let onScreen = old.visible(at, at + bounds.height).map { photos[$0].id }
        let before = host.tiles
        change()
        let L = layout
        // The photo that stays where it is: the first whole one on the screen that is still there.
        let anchor = onScreen.first { id in index[id] != nil && old.frames[oldIndex[id]!].minY >= at + 60 } ?? onScreen.first { index[$0] != nil }
        fit()
        scroll.setContentOffset(scroll.contentOffset, animated: false)
        if atEnd { scroll.contentOffset.y = newestLast && header == nil ? most : 0 } else if let a = anchor, let n = index[a], let o = oldIndex[a] { scroll.contentOffset.y = clamp(L.frames[n].minY - (old.frames[o].minY - at), 0, most) }
        let d = scroll.contentOffset.y - at
        var gone = [TileView]()
        for id in before.keys where index[id] == nil { if let t = host.lose(id) { gone.append(t) } }
        paint(again: true)
        for t in gone { t.frame.origin.y += d; host.sendSubviewToBack(t) }
        // From where each was to where it is.
        var ends = [(TileView, CGRect)](), fresh = [TileView]()
        UIView.performWithoutAnimation {
            for (id, t) in host.tiles {
                guard let n = index[id] else { continue }
                let to = L.frames[n]
                if let o = oldIndex[id] {
                    let from = old.frames[o].offsetBy(dx: 0, dy: d)
                    if from == to { continue }
                    if to.width > from.width { host.bringSubviewToFront(t) }
                    t.frame = from; t.layoutIfNeeded(); ends.append((t, to))
                } else { t.transform = CGAffineTransform(scaleX: 0.5, y: 0.5); t.alpha = 0; fresh.append(t) }
            }
            if sections && !hadNames { for h in host.heads.values { h.alpha = 0 } }
        }
        glide(.room, {
            for (t, to) in ends { t.frame = to; t.layoutIfNeeded() }
            for t in fresh { t.transform = .identity; t.alpha = 1 }
            for t in gone { t.transform = CGAffineTransform(scaleX: 0.4, y: 0.4); t.alpha = 0 }
        }, then: { [spare] in for t in gone { spare.put(t) } })
        if sections && !hadNames { UIView.animate(withDuration: 0.3, delay: 0.1, options: .allowUserInteraction) { for h in self.host.heads.values { h.alpha = 1 } } }
        seen()
    }

    // What others ask

    func photo(_ id: String) -> Photo? { index[id].map { photos[$0] } }
    /** Where a photo is, seen from the wall. */
    func rect(_ id: String) -> CGRect? { index[id].map { layout.frames[$0].offsetBy(dx: 0, dy: -scroll.contentOffset.y) } }
    func hide(_ id: String?) { hiddenPhoto = id; for (k, t) in host.tiles { t.isHidden = k == id } }
    /** Scrolls, without anybody seeing it, until a photo is where one can see it. */
    func reveal(_ id: String) {
        guard let i = index[id] else { return }
        let f = layout.frames[i], y = f.minY - scroll.contentOffset.y
        if y < room.top + 8 || y + f.height > bounds.height - room.bottom - 8 { scroll.setContentOffset(CGPoint(x: 0, y: clamp(f.midY - bounds.midY, 0, most)), animated: false); paint() }
    }
    func tile(_ id: String) -> TileView? { host.tiles[id] }
    /** To the beginning of a month, as the wall shows it. */
    func go(to d: Day) {
        guard bounds.height > 0, let i = photos.firstIndex(where: { $0.day.year == d.year && $0.day.month == d.month }) else { return }
        let L = layout, y = L.heads.first { $0.photos.contains(i) }?.y ?? L.frames[i].minY
        scroll.setContentOffset(CGPoint(x: 0, y: clamp(y - room.top - 6, 0, most)), animated: false)
        paint()
        seen()
    }

    func scrollViewWillBeginDragging(_ s: UIScrollView) { Model.shared.pictures.touched = true }
    func scrollViewDidEndDragging(_ s: UIScrollView, willDecelerate more: Bool) { Model.shared.pictures.touched = false; if !more { DispatchQueue.main.async { self.rests() } } }
    func scrollViewDidEndDecelerating(_ s: UIScrollView) { rests() }
    func scrollViewDidEndScrollingAnimation(_ s: UIScrollView) { rests() }
    func scrollViewDidScroll(_ s: UIScrollView) {
        Calm.stir()
        paint()
        seen()
        if s.isTracking || s.isDecelerating {
            years.show()
        }
        // Where it turns back is nearer to the end than where it turned, so that it never goes to and fro.
        if !picking { if fromStart > 140 { if s.isTracking || s.isDecelerating { onAway?(true) } } else if fromStart < 64 { onAway?(false) } }
    }
    private var fromStart: CGFloat { newestLast && header == nil ? most - scroll.contentOffset.y : scroll.contentOffset.y }
    fileprivate func rests() {
        guard !runs else { return }
        seen()
        if fromStart < 64 { onAway?(false) }
        if let w = waiting { waiting = nil; show(w) }
    }
    private var said = 0.0
    private func seen() {
        guard !photos.isEmpty, bounds.height > 0 else { years.hide(); onSee(nil, columns); return }
        let y = scroll.contentOffset.y, at = sections ? y + room.top : newestLast && header == nil ? y + bounds.midY : y + room.top + 40
        let L = layout, i = L.visible(at, .infinity).first ?? photos.count - 1
        let p = sections ? L.head(at: at).map { photos[max($0.photos.lowerBound, min(i, $0.photos.upperBound - 1))] } ?? photos[i] : photos[i]
        // The words above need no more than a few changes a second.
        let now = CACurrentMediaTime()
        if !runs || now - said > 0.12 { said = now; onSee(p, columns) }
        years.place(share: most > 0 ? y / most : 0, on: showsYears && most > bounds.height && !picking, day: p.day)
    }
    /** The years' handle: a share of the whole wall. */
    fileprivate func jump(to share: CGFloat) { scroll.setContentOffset(CGPoint(x: 0, y: clamp(share, 0, 1) * most), animated: false) }

    // Fingers

    private var pinchG: UIPinchGestureRecognizer!, holdG: UILongPressGestureRecognizer!, slideG: UIPanGestureRecognizer!
    private func gestures() {
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        pinchG = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
        holdG = UILongPressGestureRecognizer(target: self, action: #selector(heldOn))
        holdG.minimumPressDuration = 0.43
        slideG = UIPanGestureRecognizer(target: self, action: #selector(slid))
        slideG.maximumNumberOfTouches = 1
        for g in [tap, pinchG, holdG, slideG] as [UIGestureRecognizer] { g.delegate = self; scroll.addGestureRecognizer(g) }
        scroll.panGestureRecognizer.require(toFail: slideG)
    }
    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        if g === slideG { let v = slideG.velocity(in: self); return picking && abs(v.x) > abs(v.y) && spot(slideG.location(in: host)) != nil }
        if g === pinchG { return !picking && !photos.isEmpty }
        return true
    }
    /** One finger is mostly there before the other: the wall may be scrolling by then. */
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith o: UIGestureRecognizer) -> Bool { g === pinchG && o === scroll.panGestureRecognizer }
    private func spot(_ p: CGPoint) -> Int? { layout.at(p) }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        let p = g.location(in: host)
        if let h = layout.heads.first(where: { $0.y <= p.y && p.y < $0.y + WallHead.height }) { if picking { toggle(h) }; return }
        guard let i = spot(p) else { return }
        if picking { chosen.toggle(photos[i].id); mark(); Haptic.pick.play() } else { onOpen(photos[i]) }
    }
    fileprivate func act(_ t: TileView, _ a: TileView.Act) -> Bool {
        guard let p = t.photo else { return false }
        switch a {
        case .open: if picking { chosen.toggle(p.id); mark() } else { onOpen(p) }
        case .pick: if !picking { pick(true) }; chosen.toggle(p.id); mark()
        case .look: if let k = onLook?(p, t) { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { k.close() } }
        }
        return true
    }

    func pick(_ on: Bool) {
        guard on != picking else { return }
        picking = on
        if !on { chosen = Chosen() }
        years.hide()
        mark()
        onPicking(on)
    }
    func choose(_ ids: Set<String>) { chosen = Chosen(ids); mark(); Haptic.pick.play() }
    /** The days of the photos that are picked already. */
    func wholeDays() -> Set<String> { let days = Set(chosen.ids.compactMap { photo($0)?.day }); return Set(photos.filter { days.contains($0.day) }.map(\.id)) }
    fileprivate func toggle(_ h: WallHead) {
        if !picking { pick(true) }
        chosen.toggle(all: h.photos.map { photos[$0].id })
        Haptic.day.play()
        // Its photos step back one after the other.
        var n = 0
        for i in h.photos { if let t = host.tiles[photos[i].id] { t.pick(chosen.contains(photos[i].id), animated: true, after: Double(min(n, 14)) * 0.016); n += 1 } }
        mark()
    }
    private func mark() {
        for (id, t) in host.tiles { t.pick(chosen.contains(id), animated: true) }
        for h in layout.heads[layout.headsVisible(scroll.contentOffset.y - ahead, scroll.contentOffset.y + bounds.height + ahead)] { host.heads[h.key]?.show(h, photos, columns: columns, picking: picking, all: picking && h.photos.allSatisfy { chosen.contains(photos[$0].id) }) }
        onChoice()
    }

    private var drawing = false, auto: CADisplayLink?, peek: Peek?
    @objc private func heldOn(_ g: UILongPressGestureRecognizer) {
        switch g.state {
        case .began:
            let p = g.location(in: host)
            if let h = layout.heads.first(where: { $0.y <= p.y && p.y < $0.y + WallHead.height }) { if !picking { pick(true); Haptic.hold.play() }; toggle(h); return }
            guard let i = spot(p) else { return }
            if picking { peek = onLook?(photos[i], host.tiles[photos[i].id]); return }
            pick(true)
            Haptic.hold.play()
            begin(i, takes: true)
            host.tiles[photos[i].id]?.jump()
        case .changed: if drawing { draw() }
        default: peek?.close(); peek = nil; finish()
        }
    }
    @objc private func slid(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began:
            let t = g.translation(in: host), p = g.location(in: host)
            if let i = spot(CGPoint(x: p.x - t.x, y: p.y - t.y)) ?? spot(p) { Haptic.pick.play(); begin(i, takes: nil); draw() }
        case .changed: if drawing { draw() }
        default: finish()
        }
    }
    private func begin(_ i: Int, takes: Bool?) {
        drawing = true
        chosen.begin(at: i, photos[i].id, takes: takes)
        mark()
        auto = CADisplayLink(target: self, selector: #selector(nearAnEdge))
        auto?.add(to: .main, forMode: .common)
    }
    private func draw() {
        let g = holdG.state == .changed || holdG.state == .began ? holdG! : slideG!
        guard let n = layout.nearest(g.location(in: host)) else { return }
        if chosen.draw(to: n, { photos[$0].id }) { Haptic.pick.play(); mark() }
    }
    private func finish() { drawing = false; chosen.end(); auto?.invalidate(); auto = nil }
    @objc private func nearAnEdge() {
        let g = holdG.state == .changed || holdG.state == .began ? holdG! : slideG!
        let y = g.location(in: self).y
        let v = y < 150 ? (y - 150) / 9 : y > bounds.height - 150 ? (y - bounds.height + 150) / 9 : 0
        if v == 0 { return }
        scroll.contentOffset.y = clamp(scroll.contentOffset.y + v, 0, most)
        draw()
    }

    /** The months lie over it: nothing of it is read out. Said to what is in it, because SwiftUI has its own say about the view it holds. */
    var behind = false { didSet { host.quiet = behind; for v in subviews { v.accessibilityElementsHidden = behind } } }

    // Two fingers

    private struct Pinching { var anchor: Int, from: Int, scroll: CGFloat, base: CGFloat, start: CGPoint, again = false }
    private var pinch: Pinching?
    private var pinching: Bool { pinch != nil }
    /** Past the largest size, the viewer has them. */
    private var handed: (Fingers.Pinch, CGFloat)?
    private lazy var pull = Mover([1, 0, 0], near: [0.001, 0.2, 0.2]) { [weak self] _ in self?.drawPinch() }

    private func other(_ from: Int, _ s: Double) -> Int? { let t = from + (s > 1 ? -1 : 1); return t >= 0 && t <= max(furthest, from) && t < sizes.count ? t : nil }
    private func state(_ q: Pinching, _ s: Double, _ d: CGPoint) -> (WallPinch.State, Int?) {
        let t = abs(s - 1) < 0.0005 ? nil : other(q.from, s)
        return (WallPinch.state(lay(q.from), t.map(lay), anchor: q.anchor, s: s, d: d, scroll: q.scroll, screen: bounds.height), t)
    }
    private func begin(at p: CGPoint) {
        endPinch()
        guard let a = layout.nearest(CGPoint(x: p.x, y: p.y + scroll.contentOffset.y)) else { return }
        scroll.panGestureRecognizer.isEnabled = false
        scroll.panGestureRecognizer.isEnabled = true
        let y = clamp(scroll.contentOffset.y, 0, most)
        scroll.setContentOffset(CGPoint(x: 0, y: y), animated: false)
        pinch = Pinching(anchor: a, from: size, scroll: y, base: 1, start: p)
        over.isHidden = false
        host.isHidden = true
        foot.alpha = 0
        years.hide()
        pull.set([0: 1, 1: 0, 2: 0])
        near(a, y)
    }
    /** What either way of a pinch will show is looked up before it is seen. */
    private func near(_ anchor: Int, _ y: CGFloat) {
        let at = layout.frames[anchor].midY - y
        for n in [size - 1, size + 1] where n >= 0 && n <= furthest && n < sizes.count {
            let L = lay(n), top = L.frames[anchor].midY - at
            Model.shared.pictures.near(L.visible(top - L.step, top + bounds.height + L.step).map { photos[$0].id })
        }
    }
    private func drawPinch() {
        guard let q = pinch else { return }
        Calm.stir()
        let (st, t) = state(q, pull.v[0], CGPoint(x: pull.v[1], y: pull.v[2]))
        put(rowsA, st.a, lay(q.from))
        if let b = st.b, let t { put(rowsB, b, lay(t)) } else { rowsB.alpha = 0 }
        if st.bOnTop { over.bringSubviewToFront(rowsB) } else { over.bringSubviewToFront(rowsA) }
        if let header { header.transform = CGAffineTransform(translationX: 0, y: st.a.move.y + CGFloat(st.a.scale) * headerHeight - (headerHeight - q.scroll)) }
    }
    private func put(_ r: Flowing, _ l: WallPinch.Layer, _ L: WallLayout) {
        // Of rows that go on beside the screen, those above and below it are seen too.
        let (a, b) = l.shows(bounds.height, spare: L.flows ? L.step + 20 : 60)
        r.put(l, L)
        r.host.fill(L, photos, a, b, wall: self)
    }
    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        let p = g.numberOfTouches >= 1 ? g.location(in: self) : pinch?.start ?? .zero
        switch g.state {
        case .began: begin(at: p)
        case .changed:
            if let (z, r0) = handed { z.move(Double(g.scale / r0), p); return }
            guard var q = pinch, g.numberOfTouches > 1 else { return }
            let s = Double(g.scale / q.base)
            if q.from == 0, s > 1.22, let open = onPinchOpen {
                let photo = photos[q.anchor]
                land(q.from, q.scroll)
                if let z = open(photo, p) { handed = (z, g.scale) }
                return
            }
            let d = CGPoint(x: (p.x - q.start.x) * 0.9, y: (p.y - q.start.y) * 0.9)
            let (st, t) = state(q, s, d)
            if let t, st.progress >= 1 {
                // This size is reached, and the pinch goes on to the next without lifting.
                Haptic.level.play()
                q.from = t; q.scroll = st.scrollB; q.base = g.scale; q.start = p; q.again = true
                pinch = q
                swap(&rowsA, &rowsB)
                pull.set([0: 1, 1: 0, 2: 0])
            } else { pull.set([0: s, 1: d.x, 2: d.y]) }
        default:
            if let (z, _) = handed { handed = nil; z.end(); return }
            settle(speed: Double(g.velocity) / Double(pinch?.base ?? 1))
        }
    }
    /** A pinch that far was meant. */
    private func settle(speed: Double) {
        guard let q = pinch else { return }
        let (st, t) = state(q, pull.v[0], .zero)
        if let t, st.progress > (q.again ? WallPinch.goesOnAgain : WallPinch.goesOn) {
            Haptic.level.play()
            pull.to([0: st.ratio, 1: 0, 2: 0], .wall, speed: [0: clamp(speed, -8, 8)]) { [weak self] there in if there { self?.land(t, st.scrollB) } }
        } else { pull.to([0: 1, 1: 0, 2: 0], .wall, speed: [0: clamp(speed, -8, 8)]) { [weak self] there in if there { self?.land(q.from, q.scroll) } } }
    }
    private func land(_ n: Int, _ y: CGFloat) {
        pinch = nil
        let changed = n != size
        size = n
        if changed { wanted = n }
        fit()
        scroll.contentOffset.y = clamp(y, 0, most)
        paint(again: true)
        host.isHidden = false; foot.alpha = 1
        over.isHidden = true
        rowsA.host.empty(); rowsB.host.empty()
        header?.transform = .identity
        if changed { onSize(n, true) }
        seen()
    }
    private func endPinch() {
        guard let q = pinch else { return }
        let (st, t) = state(q, pull.v[0], .zero)
        pull.hold([0, 1, 2])
        if let t, st.progress > 0.5 { land(t, st.scrollB) } else { land(q.from, q.scroll) }
    }
    /** From the menu, and for whoever does not pinch. */
    func step(_ by: Int) {
        let t = size + by
        guard t >= 0, t <= max(furthest, size), sizes.indices.contains(t), !photos.isEmpty, pinch == nil else { return }
        begin(at: CGPoint(x: bounds.midX, y: bounds.midY))
        guard let q = pinch else { return }
        let (st, _) = state(q, by < 0 ? 1.001 : 0.999, .zero)
        pull.set([0: by < 0 ? 1.001 : 0.999])
        Haptic.level.play()
        pull.to([0: st.ratio], .wall) { [weak self] there in if there { self?.land(t, st.scrollB) } }
    }
}

/** A handle at the edge that runs through the years; the month rides beside it. */
final class YearsHandle: UIView {
    fileprivate weak var wall: WallView?
    private let knob = UIView(), plate = UILabel()
    private var share: CGFloat = 0, on = false, month: Day?, timer: Timer?, from: CGFloat = 0
    fileprivate private(set) var running = false
    /** Seconds. Somebody who has to find it by ear gets longer. */
    static var stays: Double {
        #if DEBUG
        if Trial.handle { return 12 }
        #endif
        return UIAccessibility.isVoiceOverRunning ? 12 : 1.2
    }
    init() {
        super.init(frame: .zero)
        knob.backgroundColor = .petrol
        knob.layer.cornerRadius = 26
        knob.layer.maskedCorners = [.layerMinXMinYCorner, .layerMinXMaxYCorner]
        plate.backgroundColor = .petrol; plate.textColor = .onPetrol; plate.font = Mona.scaled(15, 650, most: 22); plate.textAlignment = .center; plate.clipsToBounds = true; plate.alpha = 0
        for v in [plate, knob] { addSubview(v) }
        // Up and down.
        let up = UIImageView(image: .sign(.up, 13, line: 2.6)), down = UIImageView(image: .sign(.up, 13, line: 2.6))
        for (v, y) in [(up, 11.0), (down, 28.0)] { v.tintColor = .onPetrol; v.frame = CGRect(x: 13, y: y, width: 13, height: 13); knob.addSubview(v) }
        down.transform = CGAffineTransform(scaleX: 1, y: -1)
        addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragged)))
        alpha = 0
        isAccessibilityElement = true
        accessibilityLabel = "Years"
        accessibilityTraits = .adjustable
        accessibilityIdentifier = "years"
    }
    required init?(coder: NSCoder) { fatalError() }
    override var accessibilityValue: String? { get { month.map { Said.month($0) } } set {} }
    override func accessibilityIncrement() { wall?.jump(to: share + 0.05) }
    override func accessibilityDecrement() { wall?.jump(to: share - 0.05) }

    fileprivate func place(share s: CGFloat, on yes: Bool, day: Day) {
        share = s; on = yes
        guard let w = wall else { return }
        let top = w.room.top + 14, y = top + (w.bounds.height - top - w.room.bottom - 60) * s
        frame = CGRect(x: w.bounds.width - 44, y: y, width: 44, height: 52)
        let m = Day(day.year, day.month, 0)
        if m != month {
            month = m
            plate.text = Said.month(m)
            let size = plate.sizeThatFits(CGSize(width: 300, height: 60))
            plate.bounds = CGRect(x: 0, y: 0, width: size.width + 30, height: size.height + 18)
            plate.layer.cornerRadius = plate.bounds.height / 2
            if running { Haptic.month.play() }
        }
        plate.center = CGPoint(x: -plate.bounds.width / 2 - 10, y: 26)
        knob.frame = CGRect(x: running ? 0 : 8, y: 0, width: running ? 44 : 36, height: 52)
    }
    fileprivate func show() {
        guard on else { return hide() }
        // It is asked on every frame, and does something the first time.
        if let t = timer, t.isValid, alpha == 1, !running { t.fireDate = Date(timeIntervalSinceNow: YearsHandle.stays); return }
        if alpha == 0 { transform = CGAffineTransform(translationX: 46, y: 0) }
        UIView.animate(withDuration: 0.25, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState]) { self.alpha = 1; self.transform = .identity }
        timer?.invalidate()
        if !running { timer = Timer.scheduledTimer(withTimeInterval: YearsHandle.stays, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.hide() } } }
    }
    fileprivate func hide() { timer?.invalidate(); if alpha == 0 || running { return }; UIView.animate(withDuration: 0.25) { self.alpha = 0; self.transform = CGAffineTransform(translationX: 46, y: 0) } }
    @objc private func dragged(_ g: UIPanGestureRecognizer) {
        guard let w = wall else { return }
        switch g.state {
        case .began: running = true; from = share; Haptic.ready(); UIView.animate(withDuration: 0.2) { self.plate.alpha = 1 }
        case .changed: w.jump(to: from + g.translation(in: w).y / (w.bounds.height - w.room.top - 14 - w.room.bottom - 60))
        default: running = false; UIView.animate(withDuration: 0.2) { self.plate.alpha = 0 }; show(); w.rests()
        }
    }
}

/** A closer look while picking: the photo comes up large, and goes back when the finger lifts. */
final class Peek: UIView {
    private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemThinMaterial)), box = UIView(), picture = UIImageView()
    private weak var wall: WallView?
    private let photo: Photo, full: CGSize
    private var from: CGRect
    private lazy var b = Mover([0], near: [0.001]) { [weak self] v in self?.draw(v[0]) }
    private var asked: Pictures.Asked?

    init(_ p: Photo, wall w: WallView, in root: UIView) {
        photo = p; wall = w
        from = w.rect(p.id).map { w.convert($0, to: root) } ?? CGRect(x: root.bounds.midX - 40, y: root.bounds.midY - 40, width: 80, height: 80)
        let k = min((root.bounds.width - 40) / CGFloat(p.width), root.bounds.height * 0.66 / CGFloat(p.height))
        full = CGSize(width: CGFloat(p.width) * k, height: CGFloat(p.height) * k)
        super.init(frame: root.bounds)
        blur.frame = bounds
        addSubview(blur)
        box.clipsToBounds = true
        picture.contentMode = .scaleAspectFill
        picture.image = Model.shared.pictures.atOnce(p.id)
        box.addSubview(picture)
        addSubview(box)
        root.addSubview(self)
        w.hide(p.id)
        accessibilityIdentifier = "peek"
        asked = Model.shared.pictures.ask(p, side: max(full.width, full.height) * w.traitCollection.displayScale, square: false, give: { [weak self] i, _ in self?.picture.image = i })
        b.set([0: 0])
        b.to([0: 1], .zoom)
    }
    required init?(coder: NSCoder) { fatalError() }
    private func draw(_ p: Double) {
        let q = CGFloat(p)
        let s = CGSize(width: from.width + (full.width - from.width) * q, height: from.height + (full.height - from.height) * q)
        box.bounds = CGRect(origin: .zero, size: s)
        box.center = CGPoint(x: from.midX + (bounds.midX - from.midX) * q, y: from.midY + (bounds.midY - from.midY) * q)
        box.layer.cornerRadius = 18 * clamp(q, 0, 1)
        picture.frame = box.bounds
        blur.alpha = clamp(q, 0, 1)
    }
    func close() {
        if let w = wall, let r = w.rect(photo.id), let root = superview { from = w.convert(r, to: root) }
        isUserInteractionEnabled = false
        b.to([0: 0], .zoom) { [weak self] _ in self?.wall?.hide(nil); self?.removeFromSuperview() }
    }
}
