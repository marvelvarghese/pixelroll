import Foundation

/** A day of the clock on the wall where the phone is: 20261224. */
public struct Day: Hashable, Comparable, Sendable {
    public let n: Int32
    public init(_ n: Int32) { self.n = n }
    public init(_ y: Int, _ m: Int, _ d: Int) { n = Int32(y * 10_000 + m * 100 + d) }
    public static func < (a: Day, b: Day) -> Bool { a.n < b.n }
    public var year: Int { Int(n) / 10_000 }
    public var month: Int { Int(n) / 100 % 100 }
    public var day: Int { Int(n) % 100 }

    /** Without a calendar: a wall asks this for each of its photos. */
    public init(_ at: Date, _ zone: TimeZone = .current) {
        let days = Int(((at.timeIntervalSince1970 + Double(zone.secondsFromGMT(for: at))) / 86_400).rounded(.down)) + 719_468
        let era = (days >= 0 ? days : days - 146_096) / 146_097
        let doe = days - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let d = doy - (153 * mp + 2) / 5 + 1, m = mp < 10 ? mp + 3 : mp - 9
        self.init(yoe + era * 400 + (m <= 2 ? 1 : 0), m, d)
    }
    public var date: Date { Calendar.current.date(from: DateComponents(year: year, month: month, day: day, hour: 12)) ?? .distantPast }
}

/** Where a photo is shown. */
public enum Shown: Int, Sendable { case wall = 0, archive = 1, locked = 2 }

/** One photo on the wall: on the phone, in the library, or both. */
public struct Photo: Identifiable, Hashable, Sendable {
    /** The phone's own id where it is on the phone, the library's where not. */
    public let id: String
    public var localId: String?
    public var assetId: String?
    public var taken: Date
    public var day: Day
    public var width: Int
    public var height: Int
    public var video: Bool
    public var live: Bool
    public var duration: Double
    public var favourite: Bool
    public var safe: Bool
    public var place: String?
    /** When it was edited on another phone or on the web: the library has a picture of it that this phone does not. */
    public var there: String?

    public init(id: String, localId: String? = nil, assetId: String? = nil, taken: Date, width: Int, height: Int, video: Bool = false, live: Bool = false, duration: Double = 0, favourite: Bool = false, safe: Bool = false, place: String? = nil, there: String? = nil, zone: TimeZone = .current) {
        self.id = id
        self.localId = localId
        self.assetId = assetId
        self.taken = taken
        day = Day(taken, zone)
        self.width = max(width, 1)
        self.height = max(height, 1)
        self.video = video
        self.live = live
        self.duration = duration
        self.favourite = favourite
        self.safe = safe
        self.place = place
        self.there = there
    }
}

/** How days, months and lengths are said. */
public enum Said {
    private static func format(_ f: String) -> DateFormatter {
        let d = DateFormatter()
        d.setLocalizedDateFormatFromTemplate(f)
        return d
    }
    private static let short = format("dMMMM"), long = format("dMMMMy"), months = format("MMMMy"), hour = format("jmm")

    public static func day(_ d: Day, now: Date = Date()) -> String {
        let today = Day(now)
        if d == today { return "Today" }
        if d == Day(now.addingTimeInterval(-86_400)) { return "Yesterday" }
        return (d.year == today.year ? short : long).string(from: d.date)
    }
    public static func month(_ d: Day) -> String { months.string(from: Day(d.year, d.month, 15).date) }
    public static func time(_ t: Date) -> String { hour.string(from: t) }
    public static func length(_ s: Double) -> String {
        let n = Int(s.rounded())
        return n >= 3600 ? String(format: "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60) : String(format: "%d:%02d", n / 60, n % 60)
    }
    public static func photos(_ n: Int) -> String { n == 1 ? "1 photo" : "\(n.formatted()) photos" }
    public static func bytes(_ n: Int64) -> String { ByteCountFormatter.string(fromByteCount: n, countStyle: .file) }

    /** For somebody who does not see it: its kind, date and place, and what is special about it. */
    public static func aloud(_ p: Photo) -> String {
        var s = [p.video ? "Video" : p.live ? "Live photo" : "Photo", day(p.day)]
        if let place = p.place { s.append(place) }
        if p.video {
            let n = Int(p.duration.rounded())
            s.append(n < 60 ? "\(n) seconds" : "\(n / 60) minutes \(n % 60) seconds")
        }
        if p.favourite { s.append("favourite") }
        return s.joined(separator: ", ")
    }
}
