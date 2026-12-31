import XCTest
@testable import Engine

/** The samples that the website and the Android app are tested with as well. */
final class TidyingTests: XCTestCase {
    private typealias O = [String: Any]
    private var all = O()
    private var now: Int64 { (all["now"] as? NSNumber)?.int64Value ?? 0 }
    private var today: Int { i(all, "today") }
    override func setUpWithError() throws {
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../../packages/contracts/photo-tidy/samples.json").standardizedFileURL
        all = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? O)
    }
    private func of(_ name: String) throws -> [O] { let a = try XCTUnwrap(all[name] as? [O]); XCTAssertTrue(!a.isEmpty); return a }
    private func n(_ o: O, _ k: String) -> Double { (o[k] as? NSNumber)?.doubleValue ?? .nan }
    private func i(_ o: O, _ k: String) -> Int { (o[k] as? NSNumber)?.intValue ?? -1 }
    private func l(_ o: O, _ k: String) -> Int64 { (o[k] as? NSNumber)?.int64Value ?? -1 }
    private func s(_ o: O, _ k: String) -> String? { o[k] as? String }
    private func b(_ o: O, _ k: String) -> Bool { o[k] as? Bool ?? false }
    private func bytes(_ v: Any?) -> [UInt8] { (v as? [NSNumber] ?? []).map(\.uint8Value) }
    private func words(_ v: Any?) -> [String] { v as? [String] ?? [] }
    private func small(_ v: Any?) -> SmallPicture? { (v as? O).map { SmallPicture(light: bytes($0["light"]), colour: bytes($0["colour"])) } }
    private func spot(_ v: Any?) -> Spot? { (v as? O).map { Spot(n($0, "lat"), n($0, "lon")) } }
    private func several(_ v: Any?) -> [Several] { (v as? [O] ?? []).map { Several(s($0, "best") ?? "", words($0["others"])) } }

    func testTheSameIsOfferedAsAnywhere() throws {
        for o in try of("tidy") {
            let photos = (o["photos"] as? [O] ?? []).map { p in
                Loose(s(p, "key") ?? "", takenAt: l(p, "takenAt"), width: i(p, "width"), height: i(p, "height"), bytes: l(p, "bytes"), checksum: s(p, "checksum"), small: small(p["small"]), sharp: (p["sharp"] as? NSNumber)?.doubleValue, video: b(p, "video"), screenshot: b(p, "screenshot"), received: b(p, "received"), kept: b(p, "kept"))
            }
            let to = o["to"] as? O ?? [:], want = Untidy(copies: several(to["copies"]), alike: several(to["alike"]), screenshots: words(to["screenshots"]), blurry: words(to["blurry"]))
            XCTAssertEqual(Tidying.find(photos.shuffled(), now: now, keep: Set(words(o["keep"]))), want, s(o, "name") ?? "")
        }
    }
    func testAsMuchAlikeAndAsSharpAsAnywhere() throws {
        for o in try of("likeness") { XCTAssertEqual(try XCTUnwrap(small(o["a"])).likeness(try XCTUnwrap(small(o["b"]))), n(o, "to"), accuracy: 0.0005) }
        let o = try XCTUnwrap(all["sharpness"] as? O), w = i(o, "width"), h = i(o, "height"), light = bytes(o["light"])
        for p in o["soft"] as? [O] ?? [] {
            let by = p["by"] as? [NSNumber] ?? [], got = try XCTUnwrap(Tidying.sharpness(softer(light, w, h, by[0].intValue, by[1].intValue), w, h))
            XCTAssertEqual(got, n(p, "to"), accuracy: 0.0005, s(p, "name") ?? "")
        }
        XCTAssertNil(Tidying.sharpness([UInt8](repeating: 80, count: w * h), w, h))
    }
    private func softer(_ p: [UInt8], _ w: Int, _ h: Int, _ across: Int, _ down: Int) -> [UInt8] {
        var now = p.map(Double.init)
        for _ in 0 ..< 3 {
            for (reach, dx, dy) in [(across, 1, 0), (down, 0, 1)] where reach > 0 {
                let from = now
                for q in from.indices {
                    var sum = 0.0
                    for k in -reach ... reach { let x = min(w - 1, max(0, q % w + k * dx)), y = min(h - 1, max(0, q / w + k * dy)); sum += from[y * w + x] }
                    now[q] = sum / Double(2 * reach + 1)
                }
            }
        }
        return now.map { UInt8(($0 + 0.5).rounded(.down)) }
    }
    func testTheSameJourneysAsAnywhere() throws {
        for o in try of("trips") {
            let photos = (o["photos"] as? [O] ?? []).map { p in TakenPhoto(s(p, "key") ?? "", takenAt: l(p, "takenAt"), day: i(p, "day"), place: spot(p["place"]), town: s(p, "town"), country: s(p, "country"), screenshot: b(p, "screenshot")) }
            let answered = (o["answered"] as? [O] ?? []).map { i($0, "firstDay") ... i($0, "lastDay") }
            let want = (o["to"] as? [O] ?? []).map { Trip(firstDay: i($0, "firstDay"), lastDay: i($0, "lastDay"), photos: words($0["photos"]), maybe: words($0["maybe"]), town: s($0, "town"), countries: words($0["countries"])) }
            XCTAssertEqual(Trips.find(photos.shuffled(), today: today, answered: answered), want, s(o, "name") ?? "")
        }
        for o in try of("kilometres") { XCTAssertEqual(try XCTUnwrap(spot(o["a"])).kilometres(try XCTUnwrap(spot(o["b"]))), n(o, "to"), accuracy: 0.01) }
    }
    func testItAsksForAMinuteOnceAWeekAtMost() {
        let day: Int64 = 86_400_000
        XCTAssertTrue(Tidying.worthANudge(20, now: now, last: nil))
        XCTAssertTrue(Tidying.worthANudge(20, now: now, last: now - 7 * day))
        XCTAssertFalse(Tidying.worthANudge(20, now: now, last: now - 6 * day))
        XCTAssertFalse(Tidying.worthANudge(19, now: now, last: nil))
    }
}
