import Foundation

/**
 * The nearest town to where a photo was taken, without asking anyone: the place
 * of a photo never leaves the phone for this. The table is that of
 * `packages/places`, from GeoNames (CC BY 4.0, see NOTICE), and so is the way to
 * choose a town.
 */
public final class Places: @unchecked Sendable {
    public struct Town: Equatable, Sendable {
        public let city: String
        public let state: String?
        /** ISO 3166-1, two letters. */
        public let country: String
        public var countryName: String { Locale(identifier: "en").localizedString(forRegionCode: country) ?? country }
        /** All of it that somebody may look for. */
        public var words: String { [city, state, countryName].compactMap { $0 }.joined(separator: " ") }
    }
    public static let shared = Places()

    private struct Table { let lat, lon: [Int16]; let region: [UInt16]; let reach: [UInt8]; let regions: [String]; let names: [String] }
    private lazy var table: Table? = Places.load()
    private let lock = NSLock()

    private static func load() -> Table? {
        guard let url = Bundle.module.url(forResource: "towns", withExtension: "bin"), let all = try? Data(contentsOf: url), all.count > 4,
              let raw = try? (all.dropFirst(4) as NSData).decompressed(using: .zlib) as Data else { return nil }
        let n = all.prefix(4).reversed().reduce(0) { $0 << 8 | Int($1) }
        let bytes = [UInt8](raw)
        guard bytes.count > n * 7 else { return nil }
        func short(_ at: Int) -> UInt16 { UInt16(bytes[at]) | UInt16(bytes[at + 1]) << 8 }
        let text = bytes[(n * 7)...]
        guard let cut = text.firstIndex(of: 0) else { return nil }
        func lines(_ b: ArraySlice<UInt8>) -> [String] { b.split(separator: 10, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) } }
        return Table(
            lat: (0 ..< n).map { Int16(bitPattern: short($0 * 2)) }, lon: (0 ..< n).map { Int16(bitPattern: short(n * 2 + $0 * 2)) },
            region: (0 ..< n).map { short(n * 4 + $0 * 2) }, reach: Array(bytes[(n * 6) ..< (n * 7)]),
            regions: lines(text[..<cut]), names: lines(text[(cut + 1)...])
        )
    }

    /** Farther than this from any town, a photo has no place: the sea, a desert, a flight. */
    private static let most = 50.0, perDegree = 111.2

    /** About where a town is: a photo of which only that is known lies within it. Of two that are called the same, the larger. */
    public func at(_ city: String, _ state: String?, _ country: String) -> Spot? {
        lock.lock(); defer { lock.unlock() }
        guard let t = table else { return nil }
        let region = "\(country)\t\(state ?? "")"
        guard let i = t.names.indices.filter({ t.names[$0] == city && t.regions[Int(t.region[$0])] == region }).max(by: { t.reach[$0] < t.reach[$1] }) else { return nil }
        return Spot(Double(t.lat[i]) / 100, Double(t.lon[i]) / 100)
    }
    public func nearest(_ lat: Double, _ lon: Double) -> Town? {
        guard abs(lat) <= 90, abs(lon) <= 180, lat != 0 || lon != 0 else { return nil }
        lock.lock(); defer { lock.unlock() }
        guard let t = table else { return nil }
        let y = lat * 100, x = lon * 100, band = Places.most / Places.perDegree * 100, squeeze = cos(lat * .pi / 180)
        // Sorted by latitude: only the towns in the band around the point are looked at.
        var i = WallLayout.search(t.lat.count) { Double(t.lat[$0]) >= y - band }
        var near = [(i: Int, km: Double, reach: Double)]()
        while i < t.lat.count, Double(t.lat[i]) <= y + band {
            var dx = abs(Double(t.lon[i]) - x)
            if dx > 18_000 { dx = 36_000 - dx }
            let km = hypot(Double(t.lat[i]) - y, dx * squeeze) / 100 * Places.perDegree
            if km <= Places.most { near.append((i, km, Double(t.reach[i]) / 10)) }
            i += 1
        }
        guard let first = near.min(by: { $0.km < $1.km }) else { return nil }
        func land(_ i: Int) -> Substring { t.regions[Int(t.region[i])].prefix(2) }
        // The nearest town, unless the photo is as good as inside a far larger one.
        var best = first
        for n in near where n.reach >= 3 * first.reach && n.km - n.reach < best.km - best.reach && land(n.i) == land(first.i) { best = n }
        let where_ = t.regions[Int(t.region[best.i])].components(separatedBy: "\t")
        return Town(city: t.names[best.i], state: where_.count > 1 && !where_[1].isEmpty ? where_[1] : nil, country: where_[0])
    }
}
