import CoreGraphics
import Foundation

/** What the wall is laid out by, besides its photos. */
public struct WallPlan: Equatable, Sendable {
    public var width: CGFloat
    /** The screen's height: a wall that is lower than this starts at its top. */
    public var screen: CGFloat
    public var sections = false
    public var newestLast = true
    public var bigFavourites = false
    /** Free room above the first row and below the last. */
    public var top: CGFloat = 0
    public var bottom: CGFloat = 0
    /** The width of one of the screen's dots. Edges are put on them, so that every line between photos is as thin as the next; 0 leaves them where they fall. */
    public var dot: CGFloat = 0
    public init(width: CGFloat, screen: CGFloat) { self.width = width; self.screen = screen }
}

/** A name between the photos, and which photos are under it. */
public struct WallHead: Equatable, Sendable {
    public let y: CGFloat
    /** A day, a month (day 0) or a year (month 0). */
    public let key: Day
    public let photos: Range<Int>
    public static let height: CGFloat = 46
}

/**
 * Where every photo is at one size of the wall. The photos are given in the order
 * they are shown in; a place in that order is what the frames go by.
 */
public final class WallLayout: @unchecked Sendable {
    public let columns: Int
    public let tile: CGFloat
    public let gap: CGFloat
    /** From one photo to the next, and from one row to the next. */
    public var step: CGFloat { tile + gap }
    public let width: CGFloat
    /** Every row goes on in the next, as words do in a line: beside the screen are the rows above and below. */
    public let flows: Bool
    public let frames: [CGRect]
    public let heads: [WallHead]
    /** Below the last photo. */
    public let end: CGFloat
    public let height: CGFloat
    private let lowest: [CGFloat]
    private let highest: [CGFloat]

    /** The thinnest that one still sees, and only between photos that are large. */
    public static let line: CGFloat = 0.5
    /** From five across on the photos touch. */
    public static func line(_ columns: Int, dot: CGFloat) -> CGFloat { columns > 3 ? 0 : dot > 0 ? max(dot, (line / dot).rounded() * dot) : line }
    /** Days at the large sizes, months at five across, years at nine. */
    public static func key(_ d: Day, _ columns: Int) -> Day { columns > 6 ? Day(d.year, 0, 0) : columns > 4 ? Day(d.year, d.month, 0) : d }

    public init(_ photos: [Photo], columns c: Int, plan: WallPlan) {
        columns = c
        width = plan.width
        flows = c > 1 && !plan.sections
        gap = WallLayout.line(c, dot: plan.dot)
        tile = (plan.width - gap * CGFloat(c - 1)) / CGFloat(c)
        var frames = [CGRect]()
        frames.reserveCapacity(photos.count)
        var heads = [WallHead]()
        var y = plan.top
        
        var groups = [(Day?, Range<Int>)]()
        if plan.sections {
            var from = 0
            for i in photos.indices where i > 0 && WallLayout.key(photos[i].day, c) != WallLayout.key(photos[i - 1].day, c) {
                groups.append((WallLayout.key(photos[from].day, c), from ..< i))
                from = i
            }
            if !photos.isEmpty { groups.append((WallLayout.key(photos[from].day, c), from ..< photos.count)) }
        } else if !photos.isEmpty { groups = [(nil, 0 ..< photos.count)] }

        let big = plan.bigFavourites && c > 2 && c < 7 && photos.contains { !$0.favourite }
        let step = tile + gap
        for (key, range) in groups {
            if let key {
                heads.append(WallHead(y: y, key: key, photos: range))
                y += WallHead.height
            }
            if c == 1 {
                for i in range {
                    let h = min(520, (plan.width * CGFloat(photos[i].height) / CGFloat(photos[i].width)).rounded())
                    frames.append(CGRect(x: 0, y: y, width: plan.width, height: h))
                    y += h + gap
                }
                continue
            }
            var placed: (spots: [(Int, Int, Int)], rows: Int, full: Bool)
            if plan.newestLast && !plan.sections {
                // The empty places are at the old end, so that the newest row is full.
                if big {
                    placed = WallLayout.place(photos, range, c, big, 0)
                    var b = 1
                    while !placed.full && b < c { placed = WallLayout.place(photos, range, c, big, b); b += 1 }
                    if !placed.full { placed = WallLayout.place(photos, range, c, big, (c - range.count % c) % c) }
                } else { placed = WallLayout.place(photos, range, c, big, (c - range.count % c) % c) }
            } else { placed = WallLayout.place(photos, range, c, big, 0) }
            func on(_ v: CGFloat) -> CGFloat { (v / plan.dot).rounded() * plan.dot }
            for (row, col, n) in placed.spots {
                if plan.dot > 0 {
                    // From edge to edge and not by width: what is rounded goes into the photo, never into the line.
                    let x0 = on(CGFloat(col) * step), x1 = on(CGFloat(col + n) * step) - gap, y0 = on(y + CGFloat(row) * step), y1 = on(y + CGFloat(row + n) * step) - gap
                    frames.append(CGRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0))
                    continue
                }
                let s = CGFloat(n) * tile + CGFloat(n - 1) * gap
                frames.append(CGRect(x: CGFloat(col) * step, y: y + CGFloat(row) * step, width: s, height: s))
            }
            y += CGFloat(placed.rows) * step + (key != nil ? 6 : 0)
        }
        self.frames = frames
        self.heads = heads
        end = y
        height = y + plan.bottom
        // A larger photo reaches below the ones after it, so what is on the screen is looked for by these.
        var low = [CGFloat](repeating: 0, count: frames.count), high = low
        var m = -CGFloat.infinity
        for i in frames.indices { m = max(m, frames[i].maxY); low[i] = m }
        m = .infinity
        for i in frames.indices.reversed() { m = min(m, frames[i].minY); high[i] = m }
        lowest = low
        highest = high
    }

    /** Rows and columns, `b` places left free at the start. A favourite is larger only where the photos after it close the holes beside it. */
    private static func place(_ photos: [Photo], _ range: Range<Int>, _ c: Int, _ big: Bool, _ b: Int) -> (spots: [(Int, Int, Int)], rows: Int, full: Bool) {
        var out = [(Int, Int, Int)]()
        out.reserveCapacity(range.count)
        if !big {
            for i in 0 ..< range.count { out.append(((i + b) / c, (i + b) % c, 1)) }
            let all = range.count + b
            return (out, (all + c - 1) / c, all % c == 0)
        }
        var used = [Bool](repeating: false, count: range.count * 4 + c * 4 + b)
        for i in 0 ..< b { used[i] = true }
        var from = b, rows = 0
        while from < used.count && used[from] { from += 1 }
        func free(_ q: Int, _ n: Int) -> Bool {
            let col = q % c
            if col + n > c { return false }
            for i in 0 ..< n { for j in 0 ..< n where used[q + i * c + j] { return false } }
            return true
        }
        for (k, i) in range.enumerated() {
            var n = photos[i].favourite ? 2 : 1
            var q = from
            while !free(q, n) { q += 1 }
            if n == 2 {
                var holes = -4
                let below = (q / c + 2) * c
                for x in from ..< below where !used[x] { holes += 1 }
                if holes > range.count - k - 1 { n = 1; q = from; while !free(q, 1) { q += 1 } }
            }
            for i in 0 ..< n { for j in 0 ..< n { used[q + i * c + j] = true } }
            while used[from] { from += 1 }
            rows = max(rows, q / c + n)
            out.append((q / c, q % c, n))
        }
        return (out, rows, from == rows * c)
    }

    /** The photos of which something is between two heights. */
    public func visible(_ a: CGFloat, _ b: CGFloat) -> Range<Int> {
        let first = WallLayout.search(frames.count) { self.lowest[$0] > a }
        let last = WallLayout.search(frames.count) { self.highest[$0] >= b }
        return first ..< max(first, last)
    }
    /** The names between two heights. */
    public func headsVisible(_ a: CGFloat, _ b: CGFloat) -> Range<Int> {
        let first = WallLayout.search(heads.count) { self.heads[$0].y + WallHead.height > a }
        let last = WallLayout.search(heads.count) { self.heads[$0].y >= b }
        return first ..< max(first, last)
    }
    /** The section that is at a height. */
    public func head(at y: CGFloat) -> WallHead? {
        let n = WallLayout.search(heads.count) { self.heads[$0].y > y }
        return n > 0 ? heads[n - 1] : heads.first
    }
    /** The first for which it holds, where it holds for all after that. */
    static func search(_ n: Int, _ holds: (Int) -> Bool) -> Int {
        var a = 0, b = n
        while a < b { let m = (a + b) / 2; if holds(m) { b = m } else { a = m + 1 } }
        return a
    }

    /** The photo that is at a point or, where there is none, the nearest. */
    public func nearest(_ p: CGPoint) -> Int? {
        guard !frames.isEmpty else { return nil }
        var reach = tile + 60
        while true {
            var best: Int?, least = CGFloat.infinity
            for i in visible(p.y - reach, p.y + reach) {
                let r = frames[i]
                let d = hypot(max(r.minX - p.x, 0, p.x - r.maxX), max(r.minY - p.y, 0, p.y - r.maxY))
                if d < least { least = d; best = i }
            }
            if let best, least <= reach { return best }
            if reach > height + abs(p.y) + 1000 { return best ?? frames.indices.last }
            reach *= 4
        }
    }
    public func at(_ p: CGPoint) -> Int? { nearest(p).flatMap { frames[$0].insetBy(dx: -gap / 2 - 0.5, dy: -gap / 2 - 0.5).contains(p) ? $0 : nil } }

    public func most(_ screen: CGFloat) -> CGFloat { max(0, height - screen) }

    /**
     * The smallest of the sizes that one can go to: the photos fill the screen in it.
     * Three across, or the first there is, one can always go to.
     */
    public static func furthest(_ sizes: [Int], photos: Int, width: CGFloat, screen: CGFloat) -> Int {
        var n = sizes.lastIndex { $0 <= 3 } ?? 0
        while n + 1 < sizes.count, CGFloat((photos + sizes[n + 1] - 1) / sizes[n + 1]) * width / CGFloat(sizes[n + 1]) > screen { n += 1 }
        return n
    }
}

/**
 * Two sizes of the wall on top of each other while two fingers move. The photo
 * between the fingers is the same place in both, so it looks like one all the way.
 */
public struct WallPinch {
    public struct Layer: Equatable {
        /** A point `p` of the layout is drawn at `move + p * scale`. */
        public var scale: Double
        public var move: CGPoint
        public var alpha: Double
        /** What of the layout is on the screen. */
        public func shows(_ screen: CGFloat, spare: CGFloat = 60) -> (CGFloat, CGFloat) { (-move.y / scale - spare, (screen - move.y) / scale + spare) }
    }
    public struct State {
        public var progress: Double
        public var a: Layer
        public var b: Layer?
        public var bOnTop: Bool
        /** Where the next size is scrolled to when it takes over. */
        public var scrollB: CGFloat
        /** How much larger the photo is in the next size. */
        public var ratio: Double
    }
    /** How much of the way to the next size is meant, when the fingers leave. */
    public static let goesOn = 0.28
    /** One size was reached under the same fingers already: what they did past it is only meant when it is most of the way. */
    public static let goesOnAgain = 0.5

    /**
     * - Parameters:
     *   - s: how far the fingers are apart, 1 at the start.
     *   - d: how far their middle moved.
     *   - scroll: where the present size is scrolled to.
     *
     * At either end of the sizes there is no `b`. The largest gives way a little; the
     * smallest stays as it is, because there is nothing around it. Between the sizes
     * the screen is full all the time: see `cover`, and `WallLayout.flows`.
     */
    public static func state(_ A: WallLayout, _ B: WallLayout?, anchor: Int, s: Double, d: CGPoint, scroll: CGFloat, screen: CGFloat) -> State {
        let a = A.frames[anchor]
        let ca = CGPoint(x: a.midX, y: a.midY - scroll)
        guard let B else {
            if s <= 1 { return State(progress: 0, a: Layer(scale: 1, move: CGPoint(x: 0, y: -scroll), alpha: 1), b: nil, bOnTop: false, scrollB: scroll, ratio: 1) }
            let k = 1 + (s - 1) * 0.5
            return State(progress: 0, a: layer(a, k, CGPoint(x: ca.x + d.x, y: ca.y + d.y), 1), b: nil, bOnTop: false, scrollB: scroll, ratio: 1)
        }
        let b = B.frames[anchor]
        let R = Double(b.width / a.width)
        let sb = clamp(b.midY - ca.y, 0, B.most(screen))
        let cb = CGPoint(x: b.midX, y: b.midY - sb)
        let p = clamp(log(s) / log(R), 0, 1)
        let grows = s > 1
        var c = CGPoint(x: lerp(ca.x, cb.x, p) + (A.flows && B.flows ? d.x : 0), y: lerp(ca.y, cb.y, p) + d.y)
        // The larger of the two is the one that has to fill the screen. Both move, so that the photo stays one; near either end nothing has to.
        let w = CGFloat(min(1, p * 4, grows ? (1 - p) * 4 : 1)), off = grows ? cover(A, a, s, c, screen) : cover(B, b, s / R, c, screen)
        c.x += off.x * w; c.y += off.y * w
        return State(
            progress: p,
            a: layer(a, s, c, grows ? 1 : 1 - clamp((p - 0.2) / 0.6, 0, 1)),
            // Under the other it is there from the start: what that one leaves free is never empty.
            b: layer(b, s / R, c, grows ? clamp((p - 0.08) / 0.72, 0, 1) : 1),
            bOnTop: grows, scrollB: sb, ratio: R
        )
    }
    /** How far a layout that is drawn `k` as large has to move for the screen to be full. */
    private static func cover(_ L: WallLayout, _ q: CGRect, _ k: Double, _ c: CGPoint, _ screen: CGFloat) -> CGPoint {
        func into(_ v: CGFloat, _ size: CGFloat, _ room: CGFloat) -> CGFloat { size < room ? 0 : clamp(v, room - size, 0) - v }
        return CGPoint(x: L.flows ? 0 : into(c.x - k * q.midX, k * L.width, L.width), y: into(c.y - k * q.midY, k * L.height, screen))
    }
    private static func layer(_ q: CGRect, _ k: Double, _ c: CGPoint, _ alpha: Double) -> Layer {
        Layer(scale: k, move: CGPoint(x: c.x - k * q.midX, y: c.y - k * q.midY), alpha: alpha)
    }
}

/**
 * Photos somebody picks. A finger that is held and then drawn over the wall takes
 * everything between where it began and where it is, and gives back what it leaves
 * again; what was picked before stays.
 */
public struct Chosen: Equatable {
    public private(set) var ids: Set<String>
    private var before: Set<String> = []
    private var from = -1
    private var takes = true
    public init(_ ids: Set<String> = []) { self.ids = ids }

    public var count: Int { ids.count }
    public var isEmpty: Bool { ids.isEmpty }
    public func contains(_ id: String) -> Bool { ids.contains(id) }

    public mutating func toggle(_ id: String) { if ids.remove(id) == nil { ids.insert(id) } }
    /** A whole section: another tap lets it go. */
    public mutating func toggle<S: Sequence>(all some: S) where S.Element == String {
        let some = Set(some)
        if some.isSubset(of: ids) { ids.subtract(some) } else { ids.formUnion(some) }
    }
    /** Started on a photo that is picked already, the finger puts back; `takes` says it takes all the same. */
    public mutating func begin(at n: Int, _ id: String, takes always: Bool? = nil) {
        before = ids
        from = n
        takes = always ?? !ids.contains(id)
        if takes { ids.insert(id) } else { ids.remove(id) }
    }
    /** - Returns: whether anything joined or left. */
    @discardableResult public mutating func draw(to n: Int, _ id: (Int) -> String) -> Bool {
        guard from >= 0 else { return false }
        let over = (min(from, n) ... max(from, n)).map(id)
        let now = takes ? before.union(over) : before.subtracting(over)
        defer { ids = now }
        return now != ids
    }
    public mutating func end() { from = -1; before = [] }
    /** What is gone from the wall is not picked any more. */
    public mutating func keep(within all: Set<String>) { if !ids.isSubset(of: all) { ids.formIntersection(all) }; before.formIntersection(all) }
}
