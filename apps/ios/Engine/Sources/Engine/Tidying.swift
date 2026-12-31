import Foundation

// What can be tidied away among somebody's photos, and which of them are a journey. The
// rules are those of packages/contracts/src/photo-tidy.ts, and its samples are what this is
// tested with, so that the Android app and the website answer the same.

private let day: Int64 = 86_400_000

/** 16 × 16 lightnesses from 0 to 255, row by row, and the colour of all of it. */
public struct SmallPicture: Sendable, Equatable {
    public static let side = 16
    public var light: [UInt8], colour: [UInt8]
    public init(light: [UInt8], colour: [UInt8]) { self.light = light; self.colour = colour }

    /** How alike two are, 1 for the same; a darker one of the same is as alike. 0 where one is all of one colour: then nobody can tell. */
    public func likeness(_ b: SmallPicture) -> Double {
        let n = SmallPicture.side * SmallPicture.side
        guard light.count == n, b.light.count == n, colour.count == 3, b.colour.count == 3 else { return 0 }
        let ma = Double(light.reduce(0) { $0 + Int($1) }) / Double(n), mb = Double(b.light.reduce(0) { $0 + Int($1) }) / Double(n)
        var xy = 0.0, xx = 0.0, yy = 0.0
        for i in 0 ..< n {
            let x = Double(light[i]) - ma, y = Double(b.light[i]) - mb
            xy += x * y
            xx += x * x
            yy += y * y
        }
        guard xx / Double(n) >= 25, yy / Double(n) >= 25 else { return 0 }
        let p = lean, q = b.lean
        // Another colour is another photo, however alike in light and dark.
        for i in 0 ..< 3 where abs(p[i] - q[i]) > 0.2 { return 0 }
        return xy / (xx * yy).squareRoot()
    }
    /** What it has more or less of besides the light. */
    private var lean: [Double] { let m = max(1, Double(colour.reduce(0) { $0 + Int($1) }) / 3); return colour.map { Double($0) / m } }
}

public struct Loose: Sendable {
    public var key: String, takenAt: Int64, width: Int, height: Int, bytes: Int64
    /** Nil where nobody reckoned it. */
    public var checksum: String?, small: SmallPicture?
    /** See Tidying.sharpness. Nil where nobody can tell. */
    public var sharp: Double?
    /** `received`: it came from somebody, as in a message. `kept`: a favourite, edited, shared, locked or in an album, so it is never offered. */
    public var video, screenshot, received, kept: Bool
    public init(_ key: String, takenAt: Int64, width: Int, height: Int, bytes: Int64, checksum: String? = nil, small: SmallPicture? = nil, sharp: Double? = nil, video: Bool = false, screenshot: Bool = false, received: Bool = false, kept: Bool = false) {
        self.key = key; self.takenAt = takenAt; self.width = width; self.height = height; self.bytes = bytes; self.checksum = checksum; self.small = small; self.sharp = sharp
        self.video = video; self.screenshot = screenshot; self.received = received; self.kept = kept
    }
}
/** The same photo several times. The best one stays. */
public struct Several: Sendable, Equatable, Hashable { public var best: String, others: [String]; public init(_ best: String, _ others: [String]) { self.best = best; self.others = others } }
public struct Untidy: Sendable, Equatable {
    public var copies = [Several](), alike = [Several](), screenshots = [String](), blurry = [String]()
    public init(copies: [Several] = [], alike: [Several] = [], screenshots: [String] = [], blurry: [String] = []) { self.copies = copies; self.alike = alike; self.screenshots = screenshots; self.blurry = blurry }
    public var offered: [String] { (copies + alike).flatMap(\.others) + screenshots + blurry }
    /** How many there are to look through: those that stay are not counted. */
    public var count: Int { offered.count }
}

public enum Tidying {
    public static let alike = 0.95, blurry = 0.35
    private static let tile = 64, reach = 4

    /** What there is to see in a picture. - Parameter rgba: four bytes for each point, row by row, the longer side 512 points */
    public static func see(_ rgba: [UInt8], _ w: Int, _ h: Int) -> (SmallPicture, Double?)? {
        guard w > 0, h > 0, rgba.count >= w * h * 4 else { return nil }
        var light = [UInt8](repeating: 0, count: w * h), sum = [0, 0, 0]
        for i in 0 ..< w * h {
            let r = Int(rgba[i * 4]), g = Int(rgba[i * 4 + 1]), b = Int(rgba[i * 4 + 2])
            sum[0] += r; sum[1] += g; sum[2] += b
            light[i] = UInt8((299 * r + 587 * g + 114 * b + 500) / 1000)
        }
        // Each of 16 x 16 parts, as light as it is on the whole.
        let n = SmallPicture.side
        var small = [UInt8]()
        for y in 0 ..< n {
            for x in 0 ..< n {
                let x0 = x * w / n, x1 = min(w, max(x0 + 1, (x + 1) * w / n)), y0 = y * h / n, y1 = min(h, max(y0 + 1, (y + 1) * h / n))
                var s = 0
                for v in y0 ..< y1 { for u in x0 ..< x1 { s += Int(light[v * w + u]) } }
                small.append(UInt8(s / max(1, (y1 - y0) * (x1 - x0))))
            }
        }
        return (SmallPicture(light: small, colour: sum.map { UInt8($0 / (w * h)) }), sharpness(light, w, h))
    }

    /** The one that stays comes first: one that is kept, the original before one that somebody sent, the larger, the older. */
    private static func better(_ a: Loose, _ b: Loose) -> Bool {
        if a.kept != b.kept { return a.kept }
        if a.received != b.received { return b.received }
        let m = a.width * a.height, n = b.width * b.height
        if m != n { return m > n }
        if a.bytes != b.bytes { return a.bytes > b.bytes }
        if a.takenAt != b.takenAt { return a.takenAt < b.takenAt }
        return a.key < b.key
    }
    private static func several(_ all: [Loose]) -> Several? {
        let sorted = all.sorted(by: better), others = sorted.dropFirst().filter { !$0.kept }.map(\.key)
        return others.isEmpty ? nil : Several(sorted[0].key, others)
    }

    /** - Parameter keep: what somebody said to keep, by key; it is not asked about again. */
    public static func find(_ photos: [Loose], now: Int64, keep: Set<String> = []) -> Untidy {
        let all = photos.map { p -> Loose in var q = p; if keep.contains(p.key) { q.kept = true }; return q }.sorted { $0.takenAt != $1.takenAt ? $0.takenAt > $1.takenAt : $0.key < $1.key }
        var taken = Set<String>(), out = Untidy()
        func take(_ g: Several) -> Several { taken.insert(g.best); taken.formUnion(g.others); return g }

        // In the order of the newest of each.
        var same = [String: [Loose]](), order = [String]()
        for p in all {
            guard let sum = p.checksum else { continue }
            let k = "\(p.bytes):\(sum)"
            if same[k] == nil { order.append(k) }
            same[k, default: []].append(p)
        }
        for k in order { if let some = same[k], some.count > 1, let g = several(some) { out.copies.append(take(g)) } }

        var runs = [[Loose]]()
        for p in all {
            guard !taken.contains(p.key), !p.video, !p.screenshot, let small = p.small else { continue }
            // Alike to the first of them, so that a slow turn does not end somewhere else.
            if let run = runs.last, let first = run[0].small, run[run.count - 1].takenAt - p.takenAt <= 60_000, first.likeness(small) >= alike { runs[runs.count - 1].append(p) } else { runs.append([p]) }
        }
        for some in runs where some.count > 1 {
            // What is blurry among them is not the best one.
            func soft(_ p: Loose) -> Bool { !p.kept && (p.sharp.map { $0 < blurry } ?? false) }
            let clear = some.filter { !soft($0) }, rest = clear.isEmpty ? [] : some.filter(soft).map(\.key)
            if let g = several(clear.isEmpty ? some : clear) { out.alike.append(take(Several(g.best, g.others + rest))) } else if !rest.isEmpty, let best = clear.sorted(by: better).first { out.alike.append(take(Several(best.key, rest))) }
        }

        for p in all where !taken.contains(p.key) && !p.kept && !p.video {
            if p.screenshot { if now - p.takenAt >= 30 * day { out.screenshots.append(p.key) } } else if let s = p.sharp, s < blurry { out.blurry.append(p.key) }
        }
        return out
    }

    /** Once a week at most, and only where it is worth a minute of somebody's time. */
    public static func worthANudge(_ count: Int, now: Int64, last: Int64?) -> Bool { count >= 20 && (last.map { now - $0 >= 7 * day } ?? true) }

    /**
     How sharp the sharpest part of a photo is, from 0 to 1, or nil where nothing in it has an edge. Each part is made softer, and how much that takes from it says how sharp it was: what was soft already loses little.
     - Parameter light: its lightnesses from 0 to 255, row by row, the longer side 512 points
     */
    public static func sharpness(_ light: [UInt8], _ width: Int, _ height: Int) -> Double? {
        guard light.count >= width * height else { return nil }
        var best: Double?
        light.withUnsafeBufferPointer { p in
            for top in stride(from: 0, through: height - tile / 2, by: tile) {
                for left in stride(from: 0, through: width - tile / 2, by: tile) {
                    let w = min(tile, width - left), h = min(tile, height - top), corner = top * width + left
                    var sum = 0, squares = 0
                    for y in 0 ..< h { for x in 0 ..< w { let v = Int(p[corner + y * width + x]); sum += v; squares += v * v } }
                    let n = Double(w * h), mean = Double(sum) / n
                    if Double(squares) / n - mean * mean < 100 { continue }
                    // A way in which nothing changes, as along stripes, says nothing. A hand that moved makes it soft in one way only.
                    let ways = [lost(p, corner, 1, width, w, h), lost(p, corner, width, 1, h, w)].filter { $0.0 >= 1 }.map { $0.1 / $0.0 }
                    if let sharp = ways.min(), sharp > best ?? -1 { best = sharp }
                }
            }
        }
        return best
    }
    /** How much one point differs from the next, and how much of that is lost when it is made softer. `along` leads to the next point, `across` to the next row. */
    private static func lost(_ p: UnsafeBufferPointer<UInt8>, _ corner: Int, _ along: Int, _ across: Int, _ long: Int, _ rows: Int) -> (Double, Double) {
        // In ninths, so that nothing is rounded.
        let wide = 2 * reach + 1
        var had = 0, gone = 0
        for row in 0 ..< rows {
            let from = corner + row * across
            func at(_ i: Int) -> Int { Int(p[from + min(long - 1, max(0, i)) * along]) }
            var soft = 0
            for k in -reach ... reach { soft += at(k) }
            for i in 1 ..< long {
                let next = soft + at(i + reach) - at(i - 1 - reach), d = abs(at(i) - at(i - 1))
                had += d
                gone += max(0, d * wide - abs(next - soft))
                soft = next
            }
        }
        let n = Double(rows * (long - 1))
        return (Double(had) / n, Double(gone) / n / Double(wide))
    }
}

/** Somewhere on the earth. */
public struct Spot: Sendable, Equatable {
    public var lat: Double, lon: Double
    public init(_ lat: Double, _ lon: Double) { self.lat = lat; self.lon = lon }
    public func kilometres(_ b: Spot) -> Double {
        let r = Double.pi / 180, up = sin((b.lat - lat) * r / 2), along = sin((b.lon - lon) * r / 2)
        let h = up * up + cos(lat * r) * cos(b.lat * r) * along * along
        return 2 * 6371 * asin(min(1, h.squareRoot()))
    }
}
public struct TakenPhoto: Sendable {
    /** `day`: days since 1970 by the clock where it was taken. */
    public var key: String, takenAt: Int64, day: Int, place: Spot?, town: String?, country: String?, screenshot: Bool
    public init(_ key: String, takenAt: Int64, day: Int, place: Spot? = nil, town: String? = nil, country: String? = nil, screenshot: Bool = false) {
        self.key = key; self.takenAt = takenAt; self.day = day; self.place = place; self.town = town; self.country = country; self.screenshot = screenshot
    }
}
/** `photos` newest first; `maybe`: taken meanwhile, and nobody knows where. `town` has at least half of them; else `countries` says where: one, or the two with most. */
public struct Trip: Sendable, Equatable {
    public var firstDay: Int, lastDay: Int, photos: [String], maybe: [String], town: String?, countries: [String]
    public init(firstDay: Int, lastDay: Int, photos: [String], maybe: [String], town: String?, countries: [String]) { self.firstDay = firstDay; self.lastDay = lastDay; self.photos = photos; self.maybe = maybe; self.town = town; self.countries = countries }
}

public enum Trips {
    private static let away = 50.0, fewest = 15

    /** Journeys somebody is back from, the newest first. `answered`: the first and the last day of those that were said yes or no to. */
    public static func find(_ photos: [TakenPhoto], today: Int, answered: [ClosedRange<Int>] = []) -> [Trip] {
        let all = photos.filter { !$0.screenshot }.sorted { $0.takenAt != $1.takenAt ? $0.takenAt < $1.takenAt : $0.key < $1.key }
        let placed = all.filter { $0.place != nil }, home = Homes(placed)
        var out = [Trip](), now = [TakenPhoto]()
        func close() {
            let some = now
            now = []
            guard some.count >= fewest, let first = some.map(\.day).min(), let last = some.map(\.day).max() else { return }
            // Not a night away, or somewhere somebody lived for a while.
            guard last > first, last - first <= 60, !answered.contains(where: { $0.overlaps(first ... last) }) else { return }
            let times = some[0].takenAt ... some[some.count - 1].takenAt
            let town = most(some.map(\.town)).first.flatMap { $0.1 * 2 >= some.count ? $0.0 : nil }
            out.append(Trip(firstDay: first, lastDay: last, photos: some.map(\.key).reversed(), maybe: all.filter { $0.place == nil && times.contains($0.takenAt) }.map(\.key).reversed(), town: town, countries: most(some.map(\.country)).prefix(2).map(\.0)))
        }
        for p in placed {
            guard let place = p.place else { continue }
            guard let at = home.at(p.day), at.kilometres(place) > away else { close(); continue }
            // Nothing for days, and then somewhere far again: that is another journey.
            if let last = now.last, p.day - last.day > 4 { close() }
            now.append(p)
        }
        // Still there, as far as anybody knows.
        if let last = now.last, today - last.day < 3 { return out.reversed() }
        close()
        return out.reversed()
    }
    private static func most(_ names: [String?]) -> [(String, Int)] {
        var n = [String: Int]()
        for s in names { if let s, !s.isEmpty { n[s, default: 0] += 1 } }
        return n.map { ($0.key, $0.value) }.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }
    }

    /** Where somebody lives, as most days say it: people move, so it is asked for a time. It is worked out where it is needed and kept nowhere. */
    private final class Homes {
        private struct Cell: Hashable { var row: Int, column: Int }
        /** One place a day in each cell of about 25 km, the first there. */
        private var cells = [Cell: [Int: Spot]]()
        private var known = [Int: Spot?]()
        init(_ photos: [TakenPhoto]) {
            for p in photos {
                guard let at = p.place else { continue }
                let row = (at.lat / 0.25).rounded(.down)
                // Towards the poles there is less between two of longitude.
                let narrow = max(0.1, cos(row * 0.25 * .pi / 180)), c = Cell(row: Int(row), column: Int((at.lon * narrow / 0.25).rounded(.down)))
                if cells[c]?[p.day] == nil { cells[c, default: [:]][p.day] = at }
            }
        }
        /** Asked for each thirty days, not for each photo. Nil where too few days are known. */
        func at(_ day: Int) -> Spot? {
            let time = Int((Double(day) / 30).rounded(.down)), mid = time * 30 + 15
            if let had = known[time] { return had }
            let span = mid - 182 ... mid + 182
            func near(_ c: Cell) -> [Int] { (cells[c] ?? [:]).keys.filter(span.contains) }
            var best: (days: Int, own: Int, name: String, cell: Cell)?
            for c in cells.keys {
                let own = near(c)
                if own.isEmpty { continue }
                // A home at the edge of its cell is in the next one on some days.
                var round = Set(own)
                for r in -1 ... 1 { for k in -1 ... 1 where r != 0 || k != 0 { round.formUnion(near(Cell(row: c.row + r, column: c.column + k))) } }
                let name = "\(c.row):\(c.column)"
                if let b = best, round.count < b.days || (round.count == b.days && (own.count < b.own || (own.count == b.own && name > b.name))) { continue }
                best = (round.count, own.count, name, c)
            }
            var home: Spot?
            if let b = best, b.days >= 5, let days = cells[b.cell] {
                let all = near(b.cell).sorted().compactMap { days[$0] }
                home = Spot(all.reduce(0) { $0 + $1.lat } / Double(all.count), all.reduce(0) { $0 + $1.lon } / Double(all.count))
            }
            known[time] = .some(home)
            return home
        }
    }
}
