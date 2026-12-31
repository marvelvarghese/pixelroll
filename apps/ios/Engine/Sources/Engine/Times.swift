import Foundation

/** How much of the time one sees at once, as in the phone's own Photos. */
public enum Reach: Int, CaseIterable, Sendable { case years, months, all }

/** A year or a month, and a few photos that stand for it. */
public struct Stretch: Identifiable, Equatable, Sendable {
    /** A month (day 0) or a year (month 0). */
    public let key: Day
    public let count: Int
    public let covers: [Photo]
    public var id: Int32 { key.n }

    /** In the order the photos are given in, which goes by their time. */
    public static func of(_ photos: [Photo], _ reach: Reach, covers most: Int) -> [Stretch] {
        guard reach != .all else { return [] }
        func key(_ d: Day) -> Day { reach == .years ? Day(d.year, 0, 0) : Day(d.year, d.month, 0) }
        var out = [Stretch](), from = 0
        for i in photos.indices where i + 1 == photos.count || key(photos[i + 1].day) != key(photos[i].day) {
            let some = photos[from ... i]
            out.append(Stretch(key: key(photos[i].day), count: some.count, covers: Stretch.covers(some, most)))
            from = i + 1
        }
        return out
    }
    /** What somebody loves comes first. The rest is spread over the time, and a video stands for it only where there is nothing else. */
    static func covers(_ some: ArraySlice<Photo>, _ most: Int) -> [Photo] {
        func spread(_ a: [Photo], _ n: Int) -> [Photo] { a.count <= n ? a : (0 ..< n).map { a[($0 * 2 + 1) * a.count / (n * 2)] } }
        var out = spread(some.filter { $0.favourite && !$0.video }, most)
        for kind in [false, true] where out.count < most { out += spread(some.filter { $0.video == kind && (kind || !$0.favourite) }, most - out.count) }
        return out
    }
}
