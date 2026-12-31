import XCTest
@testable import Engine

/** The samples that the website and the Android app are tested with as well. */
final class PhotoEditTests: XCTestCase {
    private static let near = 0.0005
    private var all = [String: Any]()
    override func setUpWithError() throws {
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../../packages/contracts/photo-edits/samples.json").standardizedFileURL
        all = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }
    private func of(_ name: String) throws -> [[String: Any]] { let a = try XCTUnwrap(all[name] as? [[String: Any]]); XCTAssertTrue(!a.isEmpty); return a }
    private func n(_ o: [String: Any], _ k: String) -> Double { (o[k] as? NSNumber)?.doubleValue ?? .nan }
    private func size(_ o: [String: Any]) -> PhotoEdit.Size { let s = o["size"] as? [String: Any] ?? [:]; return PhotoEdit.Size(n(s, "width"), n(s, "height")) }
    private func crop(_ v: Any?) -> PhotoEdit.Crop? { (v as? [String: Any]).map { PhotoEdit.Crop(x: n($0, "x"), y: n($0, "y"), width: n($0, "width"), height: n($0, "height"), quarters: Int(n($0, "quarters")), mirror: $0["mirror"] as? Bool ?? false, degrees: n($0, "degrees")) } }
    private func same(_ a: PhotoEdit.Crop?, _ b: PhotoEdit.Crop?) -> Bool {
        guard let a, let b else { return a == nil && b == nil }
        return zip([a.x, a.y, a.width, a.height, a.degrees], [b.x, b.y, b.width, b.height, b.degrees]).allSatisfy { abs($0 - $1) < Self.near } && a.quarters == b.quarters && a.mirror == b.mirror
    }

    func testWhatWasWrittenDownAnywhereReadsAsTheSame() throws {
        for o in try of("read") {
            let name = o["name"] as? String ?? "", got = PhotoEdit.read(try XCTUnwrap(o["from"]), size: size(o))
            guard let to = o["to"] as? [String: Any] else { XCTAssertTrue(got == nil, "\(name)"); continue }
            let e = try XCTUnwrap(got, "\(name)")
            XCTAssertTrue(e.version == Int(n(to, "version")), "\(name)")
            XCTAssertTrue(e.adjust == (to["adjust"] as? [String: NSNumber] ?? [:]).mapValues { $0.doubleValue }, "\(name)")
            XCTAssertTrue(e.look == (to["look"] as? [String: Any]).map { PhotoEdit.Look($0["name"] as? String ?? "", n($0, "strength")) }, "\(name)")
            XCTAssertTrue(same(e.crop, crop(to["crop"])), "\(name)")
            // Written down here, it is the same once more.
            XCTAssertTrue(PhotoEdit.read(e.data, size: size(o)) == e, "\(name)")
            XCTAssertTrue(e.none == (e.json.count == 1), "\(name)")
            XCTAssertTrue(e.newer == (e.version == 3), "\(name)")
        }
    }
    func testTheSamePartStays() throws {
        for o in try of("shape") {
            let c = crop(o["crop"]), out = o["out"] as? [String: Any] ?? [:]
            XCTAssertTrue(PhotoEdit.out(size(o), c) == PhotoEdit.Size(n(out, "width"), n(out, "height")))
            for p in o["points"] as? [[String: Any]] ?? [] {
                let at = PhotoEdit.source(size(o), c, u: n(p, "u"), v: n(p, "v")), from = p["from"] as? [String: Any] ?? [:]
                XCTAssertTrue(abs(at.x - n(from, "x")) < Self.near && abs(at.y - n(from, "y")) < Self.near)
            }
        }
        for o in try of("fit") { let c = try XCTUnwrap(crop(o["crop"])); XCTAssertTrue(same(PhotoEdit.fit(size(o), c), crop(o["to"]))) }
    }
    func testEachColourBecomesTheSame() throws {
        func colour(_ v: Any?) -> SIMD3<Double> { let a = (v as? [NSNumber] ?? []).map(\.doubleValue); return a.count == 3 ? SIMD3(a[0], a[1], a[2]) : SIMD3(repeating: .nan) }
        for o in try of("colour") {
            let e = try XCTUnwrap(PhotoEdit.read(try XCTUnwrap(o["edit"]), size: PhotoEdit.Size(4000, 3000)))
            for c in o["colours"] as? [[String: Any]] ?? [] {
                let d = e.colour(colour(c["from"])) - colour(c["to"])
                XCTAssertTrue(max(abs(d.x), abs(d.y), abs(d.z)) < Self.near, "\(e.json) \(c)")
            }
        }
        for o in try of("vignette") { XCTAssertTrue(abs(PhotoEdit.vignette(size(o), n(o, "much"), u: n(o, "u"), v: n(o, "v")) - n(o, "to")) < Self.near) }
    }
    func testAutoSetsTheSame() throws {
        for o in try of("auto") { XCTAssertTrue(PhotoEdit.auto((o["lights"] as? [NSNumber] ?? []).map(\.intValue)) == (o["to"] as? [String: NSNumber] ?? [:]).mapValues { $0.doubleValue }) }
    }
}
