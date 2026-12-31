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

    // Parts, as in the Android app's tests

    private let photo = PhotoEdit.Size(4000, 3000)
    func testWhatIsDrawnLiesWhereTheFormatSaysItDoes() throws {
        for o in try of("shape") {
            let c = crop(o["crop"]), s = size(o), w = PhotoEdit.way(s, c), t = PhotoEdit.turned(s, c?.quarters ?? 0)
            for (u, v) in [(0.0, 0.0), (0.2, 0.7), (1, 0.4)] {
                let at = PhotoEdit.source(s, c, u: u, v: v), p = CGPoint(x: at.x * s.width, y: at.y * s.height).applying(w)
                XCTAssertTrue(abs(p.x - u * t.width * (c?.width ?? 1)) < 0.01 && abs(p.y - v * t.height * (c?.height ?? 1)) < 0.01)
                let k = c ?? PhotoEdit.Crop(), r = PhotoEdit.source(s, k.right, u: u, v: v), r0 = PhotoEdit.source(s, k, u: v, v: 1 - u), f = PhotoEdit.source(s, k.flipped, u: u, v: v), f0 = PhotoEdit.source(s, k, u: 1 - u, v: v)
                XCTAssertTrue(abs(r.x - r0.x) < Self.near && abs(r.y - r0.y) < Self.near, "a quarter to the right is of what is seen")
                XCTAssertTrue(abs(f.x - f0.x) < Self.near && abs(f.y - f0.y) < Self.near, "and so is a mirror")
            }
        }
    }
    func testAPartIsDrawnAndStopsAtTheEdge() {
        let c = PhotoEdit.Crop(x: 0.2, y: 0.2, width: 0.6, height: 0.6)
        XCTAssertTrue(same(PhotoEdit.drawn(photo, c, 0, 0, 0.7, -0.5, ratio: nil), PhotoEdit.Crop(x: 0.4, y: 0, width: 0.6, height: 0.6)))
        XCTAssertTrue(same(PhotoEdit.drawn(photo, c, 1, 1, -0.1, 0.1, ratio: nil), PhotoEdit.Crop(x: 0.2, y: 0.2, width: 0.5, height: 0.7)))
        XCTAssertTrue(same(PhotoEdit.drawn(photo, c, 0, -1, 0.3, -0.1, ratio: nil), PhotoEdit.Crop(x: 0.2, y: 0.1, width: 0.6, height: 0.7)))
        for (sx, sy) in [(-1, -1), (1, 1), (1, -1), (0, 1), (-1, 0)] { for d in [-0.9, -0.2, 0.05, 0.9] {
            let got = PhotoEdit.drawn(photo, PhotoEdit.shape(of: photo, ratio: 1, degrees: 9), sx, sy, d, d, ratio: 1)
            XCTAssertTrue(abs(got.width * photo.width / (got.height * photo.height) - 1) < 0.001, "a square stays one")
            XCTAssertTrue(PhotoEdit.inside(photo, got) && got.width > 0.05)
        } }
    }

    // Drawn by Core Image

    /** Every point another colour, with its colours as they are written in a file. */
    private func picture(_ w: Int, _ h: Int, _ of: (Int, Int) -> (Int, Int, Int), _ space: CFString = CGColorSpace.sRGB) -> CIImage {
        var p = [UInt8]()
        for y in 0 ..< h { for x in 0 ..< w { let c = of(x, y); p += [UInt8(c.0), UInt8(c.1), UInt8(c.2), 255] } }
        return CIImage(bitmapData: Data(p), bytesPerRow: w * 4, size: CGSize(width: w, height: h), format: .RGBA8, colorSpace: CGColorSpace(name: space))
    }
    private func points(_ i: CIImage, _ space: CFString = CGColorSpace.sRGB) -> [SIMD3<Double>] {
        let w = Int(i.extent.width), h = Int(i.extent.height)
        var p = [UInt8](repeating: 0, count: w * h * 4)
        CIContext().render(i, toBitmap: &p, rowBytes: w * 4, bounds: i.extent, format: .RGBA8, colorSpace: CGColorSpace(name: space))
        return stride(from: 0, to: p.count, by: 4).map { SIMD3(Double(p[$0]), Double(p[$0 + 1]), Double(p[$0 + 2])) / 255 }
    }
    /** The most that a colour may differ from what the format says, of 1: about 8 of 255. */
    private static let far = 0.03

    func testCoreImageMakesTheColoursOfTheFormat() throws {
        let of = { (x: Int, y: Int) in (x * 255 / 31, y * 255 / 31, (x * 7 + y * 13) % 256) }
        for space in [CGColorSpace.sRGB, CGColorSpace.displayP3] {
            let from = picture(32, 32, of, space)
            var edits = [PhotoEdit]()
            for s in PhotoEdit.sliders where !PhotoEdit.points.contains(s) { for v in [50.0, -50.0] { var e = PhotoEdit(); e[s] = v; edits.append(e) } }
            for l in PhotoEdit.looks.keys { var e = PhotoEdit(); e.look = PhotoEdit.Look(l, 80); edits.append(e) }
            for e in edits {
                let got = points(Develop.tones(from, e, in: CGColorSpace(name: space)!), space)
                var worst = 0.0
                for y in 0 ..< 32 { for x in 0 ..< 32 {
                    let c = of(x, y), was = SIMD3<Double>(Double(c.0), Double(c.1), Double(c.2)) / 255, d = got[y * 32 + x] - e.colour(was)
                    worst = max(worst, abs(d.x), abs(d.y), abs(d.z))
                } }
                XCTAssertTrue(worst < Self.far, "\(e.json) is off by \(worst)")
            }
        }
    }
    func testCoreImageCutsWhatTheFormatSays() {
        let of = { (x: Int, y: Int) in (x * 255 / 39, y * 255 / 29, 90) }
        for c in [PhotoEdit.Crop(x: 0.25, y: 0.5, width: 0.5, height: 0.25, quarters: 1, mirror: true), PhotoEdit.Crop(x: 0, y: 0, width: 0.5, height: 1, quarters: 2), PhotoEdit.fit(PhotoEdit.Size(40, 30), PhotoEdit.Crop(x: 0, y: 0, width: 1, height: 1, quarters: 3, degrees: 20))] {
            var e = PhotoEdit()
            e.part = c
            let i = Develop.all(picture(40, 30, of), e, in: CGColorSpace(name: CGColorSpace.sRGB)!), out = PhotoEdit.out(PhotoEdit.Size(40, 30), c), w = Int(out.width), h = Int(out.height)
            XCTAssertTrue(i.extent == CGRect(x: 0, y: 0, width: w, height: h), "\(i.extent)")
            let got = points(i)
            for y in 1 ..< h - 1 { for x in 1 ..< w - 1 {
                let p = PhotoEdit.source(PhotoEdit.Size(40, 30), c, u: (Double(x) + 0.5) / out.width, v: (Double(y) + 0.5) / out.height), g = got[y * w + x]
                XCTAssertTrue(abs(g.x - (p.x * 40 - 0.5) / 39) < 0.05 && abs(g.y - (p.y * 30 - 0.5) / 29) < 0.05, "at \(x), \(y) of \(c): \(g)")
            } }
        }
    }
    func testCornersNoiseAndSharpnessAreThoseOfTheFormat() {
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        var e = PhotoEdit()
        e["vignette"] = 100
        let dark = points(Develop.all(picture(60, 40) { _, _ in (200, 200, 200) }, e, in: space))
        for (x, y) in [(30, 20), (0, 0), (59, 39), (5, 20), (30, 2)] {
            let want = 200.0 / 255 * PhotoEdit.vignette(PhotoEdit.Size(60, 40), 100, u: (Double(x) + 0.5) / 60, v: (Double(y) + 0.5) / 40)
            XCTAssertTrue(abs(dark[y * 60 + x].x - want) < 0.02, "at \(x), \(y): \(dark[y * 60 + x].x), not \(want)")
        }
        // Half dark, half light, with a little noise.
        let of = { (x: Int, y: Int) -> (Int, Int, Int) in let v = (x < 32 ? 40 : 200) + (x * 7 + y * 13) % 9; return (v, v, v) }
        let edge = picture(64, 48, of), was = points(edge)
        func rough(_ p: [SIMD3<Double>]) -> Double {
            var n = 0.0
            for y in 0 ..< 48 { for x in 1 ..< 30 { n += abs(p[y * 64 + x].x - p[y * 64 + x - 1].x) } }
            return n
        }
        func done(_ s: String, _ v: Double) -> [SIMD3<Double>] { var e = PhotoEdit(); e[s] = v; return points(Develop.tones(edge, e, in: space)) }
        let calm = done("noise", 100), sharp = done("sharpness", 60)
        XCTAssertTrue(rough(calm) * 2 < rough(was), "less than half of it is left")
        XCTAssertTrue(calm[20 * 64 + 32].x - calm[20 * 64 + 31].x > 145.0 / 255, "the edge is as sharp")
        XCTAssertTrue(rough(sharp) > rough(was))
        // One point by hand.
        var all = 0.0
        for y in 9 ... 11 { for x in 9 ... 11 { all += was[y * 64 + x].x } }
        let c = was[10 * 64 + 10].x
        XCTAssertTrue(abs(sharp[10 * 64 + 10].x - (c + (c - all / 9) * 0.6 * Develop.sharp)) < 0.01)
    }
}
