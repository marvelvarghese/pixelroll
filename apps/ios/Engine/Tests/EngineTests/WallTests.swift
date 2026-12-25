import XCTest
@testable import Engine

let utc = TimeZone(identifier: "UTC")!
func photo(_ n: Int, fav: Bool = false, day: Int? = nil, w: Int = 4, h: Int = 3) -> Photo {
    Photo(id: "p\(n)", taken: Date(timeIntervalSince1970: Double(day ?? n) * 86_400 + 40_000), width: w, height: h, favourite: fav, zone: utc)
}

final class WallTests: XCTestCase {
    private func plan(_ change: (inout WallPlan) -> Void = { _ in }) -> WallPlan { var p = WallPlan(width: 390, screen: 844); change(&p); return p }

    func testColumnsAndGaps() {
        let photos = (0 ..< 100).map { photo($0) }
        for (c, gap) in [(3, 0.5), (5, 0.0), (9, 0.0), (15, 0.0)] {
            let l = WallLayout(photos, columns: c, plan: plan())
            XCTAssertEqual(l.gap, gap)
            XCTAssertEqual(l.tile * CGFloat(c) + gap * CGFloat(c - 1), 390, accuracy: 0.001)
            XCTAssertTrue(l.frames.allSatisfy { $0.minX >= 0 && $0.maxX <= 390.001 && $0.width == l.tile })
        }
    }

    /** On a screen with three dots to a point every line between large photos is two dots wide, smaller ones touch, and the last photo ends where the screen does. */
    func testLinesAreEven() {
        for width in [375.0, 390, 402, 440] {
            for c in [3, 5, 9, 15] {
                let line: CGFloat = c > 3 ? 0 : 2.0 / 3
                var p = WallPlan(width: width, screen: 844); p.dot = 1.0 / 3; p.top = 61
                let l = WallLayout((0 ..< 90).map { photo($0) }, columns: c, plan: p)
                for i in 1 ..< 90 where l.frames[i].minY == l.frames[i - 1].minY { XCTAssertEqual(l.frames[i].minX - l.frames[i - 1].maxX, line, accuracy: 0.001) }
                for i in c ..< 90 { XCTAssertEqual(l.frames[i].minY - l.frames[i - c].maxY, line, accuracy: 0.001) }
                XCTAssertEqual(l.frames.last!.maxX, width, accuracy: 0.001)
                XCTAssertTrue(l.frames.allSatisfy { abs($0.width - l.tile) <= 0.34 && abs(($0.minX * 3).rounded() - $0.minX * 3) < 0.001 })
            }
        }
    }

    func testYearsAndMonths() {
        let photos = (0 ..< 800).map { photo($0, fav: $0 == 40) }
        let years = Stretch.of(photos, .years, covers: 1), months = Stretch.of(photos, .months, covers: 3)
        XCTAssertEqual(years.map(\.key), [Day(1970, 0, 0), Day(1971, 0, 0), Day(1972, 0, 0)])
        XCTAssertEqual(years.map(\.count), [365, 365, 70])
        XCTAssertEqual(years[0].covers.map(\.id), ["p40"], "what somebody loves stands for its year")
        XCTAssertEqual(months.count, 27)
        XCTAssertEqual(months.map(\.count).reduce(0, +), 800)
        XCTAssertEqual(months[0].key, Day(1970, 1, 0))
        XCTAssertTrue(months.allSatisfy { m in m.covers.count == 3 && Set(m.covers.map(\.id)).count == 3 && m.covers.allSatisfy { $0.day.month == m.key.month } })
        XCTAssertEqual(Stretch.of(photos.reversed(), .years, covers: 1).map(\.key.year), [1972, 1971, 1970])
        XCTAssertEqual(Stretch.of([photo(1)], .months, covers: 3).first?.covers.count, 1)
        XCTAssertTrue(Stretch.of([], .years, covers: 1).isEmpty)
    }

    /** The empty places are at the old end, so the newest row is full. */
    func testNewestRowIsFull() {
        for n in 1 ... 20 {
            let l = WallLayout((0 ..< n).map { photo($0) }, columns: 3, plan: plan())
            XCTAssertEqual(l.frames.last!.maxX, 390, accuracy: 0.001)
            let first = WallLayout((0 ..< n).map { photo($0) }, columns: 3, plan: plan { $0.newestLast = false })
            XCTAssertEqual(first.frames[0].minX, 0)
        }
    }

    func testOneColumnKeepsShapes() {
        let l = WallLayout([photo(0, w: 400, h: 300), photo(1, w: 300, h: 4000)], columns: 1, plan: plan())
        XCTAssertEqual(l.frames[0].height, 293)
        XCTAssertEqual(l.frames[1].height, 520)
    }

    /** Nothing overlaps and nothing but the old end has a hole, wherever the favourites are. */
    func testLargerFavouritesLeaveNoHoles() {
        var g = SystemRandomNumberGenerator()
        for c in [3, 5] {
            for n in [1, 2, 5, 13, 60, 200] {
                let photos = (0 ..< n).map { photo($0, fav: Int.random(in: 0 ..< 5, using: &g) == 0) }
                let l = WallLayout(photos, columns: c, plan: plan { $0.bigFavourites = true })
                var used = Set<Int>()
                for f in l.frames {
                    let s = Int((f.width / l.tile).rounded(.down)), col = Int((f.minX / (l.tile + l.gap)).rounded()), row = Int((f.minY / (l.tile + l.gap)).rounded())
                    for i in 0 ..< s { for j in 0 ..< s { XCTAssertTrue(used.insert((row + i) * c + col + j).inserted, "\(n) at \(c): two photos in one place") } }
                }
                let rows = Int((l.end / (l.tile + l.gap)).rounded())
                let holes = (0 ..< rows * c).filter { !used.contains($0) }
                XCTAssertTrue(holes.allSatisfy { $0 < c }, "\(n) at \(c): holes at \(holes)")
            }
        }
        XCTAssertEqual(WallLayout((0 ..< 40).map { photo($0, fav: $0 == 8) }, columns: 9, plan: plan { $0.bigFavourites = true }).frames[8].width, WallLayout([photo(0)], columns: 9, plan: plan()).tile)
    }

    func testSections() {
        // 1 Jan 1970 and on: two days of three, then one 40 days later, then one two years later.
        let photos = [0, 0, 0, 1, 1, 1, 40, 800].enumerated().map { photo($0.offset, day: $0.element) }
        let p = plan { $0.sections = true; $0.top = 100 }
        let days = WallLayout(photos, columns: 3, plan: p), months = WallLayout(photos, columns: 5, plan: p), years = WallLayout(photos, columns: 9, plan: p)
        XCTAssertEqual(days.heads.map(\.photos), [0 ..< 3, 3 ..< 6, 6 ..< 7, 7 ..< 8])
        XCTAssertEqual(months.heads.map(\.photos), [0 ..< 6, 6 ..< 7, 7 ..< 8])
        XCTAssertEqual(years.heads.map(\.photos), [0 ..< 7, 7 ..< 8])
        XCTAssertEqual(days.heads[0].y, 100)
        for l in [days, months, years] {
            for h in l.heads {
                XCTAssertEqual(l.frames[h.photos.lowerBound].minX, 0, "a section starts on a new row")
                XCTAssertEqual(l.frames[h.photos.lowerBound].minY, h.y + WallHead.height)
            }
        }
        XCTAssertEqual(days.head(at: days.frames[4].midY)?.photos, 3 ..< 6)
        XCTAssertEqual(days.head(at: 0)?.photos, 0 ..< 3)
    }

    func testWhatIsOnTheScreen() {
        let photos = (0 ..< 500).map { photo($0, fav: $0 % 7 == 0) }
        let l = WallLayout(photos, columns: 3, plan: plan { $0.bigFavourites = true })
        for y in stride(from: CGFloat(0), to: l.height, by: 331) {
            let seen = l.visible(y, y + 844)
            for (i, f) in l.frames.enumerated() where f.maxY > y && f.minY < y + 844 { XCTAssertTrue(seen.contains(i)) }
        }
        XCTAssertEqual(l.at(CGPoint(x: l.frames[77].midX, y: l.frames[77].midY)), 77)
        XCTAssertNil(l.at(CGPoint(x: 100, y: l.end + 200)))
        XCTAssertEqual(l.nearest(CGPoint(x: 389, y: l.end + 5000)), 499)
    }

    func testPinchKeepsThePhotoBetweenTheFingers() {
        let photos = (0 ..< 3000).map { photo($0) }
        let sizes = [1, 3, 5, 9].map { WallLayout(photos, columns: $0, plan: plan()) }
        let scroll = sizes[1].most(844) - 4000
        let anchor = sizes[1].nearest(CGPoint(x: 200, y: scroll + 400))!
        for (b, way) in [(sizes[0], 1.0), (sizes[2], -1.0)] {
            let R = Double(b.frames[anchor].width / sizes[1].frames[anchor].width)
            for p in stride(from: 0.0, through: 1, by: 0.1) {
                let s = p == 0 ? 1 + way * 1e-9 : pow(R, p)
                let q = WallPinch.state(sizes[1], b, anchor: anchor, s: s, d: .zero, scroll: scroll, screen: 844)
                XCTAssertEqual(q.progress, p, accuracy: 0.001)
                func mid(_ l: WallPinch.Layer, _ r: CGRect) -> CGPoint { CGPoint(x: l.move.x + r.midX * l.scale, y: l.move.y + r.midY * l.scale) }
                let one = mid(q.a, sizes[1].frames[anchor]), two = mid(q.b!, b.frames[anchor])
                XCTAssertEqual(one.x, two.x, accuracy: 0.01)
                XCTAssertEqual(one.y, two.y, accuracy: 0.01)
                XCTAssertEqual(sizes[1].frames[anchor].width * q.a.scale, b.frames[anchor].width * q.b!.scale, accuracy: 0.01, "the photo is the same size in both")
                XCTAssertTrue(q.a.alpha == 1 || q.b!.alpha == 1, "one of them is there in full")
                if p == 1 {
                    // It takes over exactly where the next size lies when it is scrolled there.
                    XCTAssertEqual(q.b!.scale, 1, accuracy: 0.0001)
                    XCTAssertEqual(q.b!.move.y, -q.scrollB, accuracy: 0.01)
                    XCTAssertEqual(q.b!.move.x, 0, accuracy: 0.01)
                }
            }
        }
        // There is nothing smaller: it stays where it is, whatever the fingers do.
        let end = WallPinch.state(sizes[3], nil, anchor: 5, s: 0.5, d: CGPoint(x: 40, y: 30), scroll: 70, screen: 844)
        XCTAssertEqual(end.a, WallPinch.Layer(scale: 1, move: CGPoint(x: 0, y: -70), alpha: 1))
    }

    /** At no moment of a pinch is there a place on the screen without a photo, wherever it begins. */
    func testAPinchLeavesNothingEmpty() {
        let photos = (0 ..< 3000).map { photo($0) }, screen: CGFloat = 844
        for sections in [false, true] {
            let sizes = [3, 5, 9, 15].map { WallLayout(photos, columns: $0, plan: plan { $0.sections = sections }) }
            for (n, A) in sizes.enumerated() {
                for scroll in [0, 3000, A.most(screen)] {
                    for x in [5.0, 200, 385] {
                        for y in [90.0, 420, 760] {
                            let anchor = A.nearest(CGPoint(x: x, y: scroll + y))!
                            for B in [n > 0 ? sizes[n - 1] : nil, n < 3 ? sizes[n + 1] : nil].compactMap({ $0 }) {
                                let R = Double(B.frames[anchor].width / A.frames[anchor].width)
                                for p in stride(from: 0.3, through: 1, by: 0.05) {
                                    let q = WallPinch.state(A, B, anchor: anchor, s: pow(R, p), d: .zero, scroll: scroll, screen: screen)
                                    // The one that is there in full and is drawn at its own size or larger.
                                    let (l, L) = R > 1 && p < 0.95 ? (q.a, A) : (q.b!, B)
                                    let left = l.move.x, right = l.move.x + L.width * l.scale, beside = L.flows ? (L.width + L.gap) * l.scale : 0
                                    if L.flows || p < 0.75 || R < 1 {
                                        XCTAssertLessThanOrEqual(left - beside, 0.6)
                                        XCTAssertGreaterThanOrEqual(right + beside, L.width - 0.6)
                                    }
                                    if p < 0.75 || R < 1 {
                                        XCTAssertLessThanOrEqual(l.move.y, 0.6, "\(A.columns) to \(B.columns) at \(p)")
                                        XCTAssertGreaterThanOrEqual(l.move.y + L.height * l.scale, screen - 0.6)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /** What stands beside the screen is the row before and the row after. */
    func testRowsGoOn() {
        let l = WallLayout((0 ..< 90).map { photo($0) }, columns: 9, plan: plan())
        for i in 1 ..< 90 where l.frames[i].minY > l.frames[i - 1].minY + 1 {
            XCTAssertEqual(l.frames[i].minX + l.width + l.gap, l.frames[i - 1].minX + l.step, accuracy: 0.01)
            XCTAssertEqual(l.frames[i].minY - l.step, l.frames[i - 1].minY, accuracy: 0.01)
        }
        XCTAssertFalse(WallLayout([photo(0)], columns: 1, plan: plan()).flows)
        XCTAssertFalse(WallLayout([photo(0)], columns: 9, plan: plan { $0.sections = true }).flows)
    }

    func testNoSizeLeavesTheScreenEmpty() {
        func far(_ n: Int) -> Int { WallLayout.furthest([1, 3, 5, 9, 15], photos: n, width: 390, screen: 844) }
        XCTAssertEqual([0, 1, 40, 51, 60, 170, 180, 480, 500, 50_000].map(far), [1, 1, 1, 2, 2, 2, 3, 3, 4, 4])
        XCTAssertEqual(WallLayout.furthest([2, 3, 5], photos: 4, width: 390, screen: 844), 1)
        for n in [51, 180, 500] {
            let c = [1, 3, 5, 9, 15][far(n)], l = WallLayout((0 ..< n).map { photo($0) }, columns: c, plan: plan())
            XCTAssertGreaterThan(l.end, 844)
        }
    }

    func testTwentyThousandPhotosAreLaidOutInTime() {
        let photos = (0 ..< 20_000).map { photo($0, fav: $0 % 50 == 0, day: $0 / 8) }
        let p = plan { $0.bigFavourites = true; $0.sections = true }
        measure { for c in [1, 3, 5, 9] { _ = WallLayout(photos, columns: c, plan: p) } }
    }

    func testDrawingOverPhotos() {
        let id = { (n: Int) in "p\(n)" }
        var c = Chosen(["p9"])
        c.begin(at: 3, "p3")
        XCTAssertTrue(c.draw(to: 6, id))
        XCTAssertEqual(c.ids, ["p3", "p4", "p5", "p6", "p9"])
        XCTAssertFalse(c.draw(to: 6, id), "no haptic where nothing joined")
        c.draw(to: 1, id)
        XCTAssertEqual(c.ids, ["p1", "p2", "p3", "p9"], "coming back lets them go")
        c.end()
        c.begin(at: 2, "p2")
        c.draw(to: 3, id)
        XCTAssertEqual(c.ids, ["p1", "p9"], "started on a picked one it puts back")
        c.end()
        c.toggle(all: ["p1", "p2"]); XCTAssertEqual(c.ids, ["p1", "p2", "p9"])
        c.toggle(all: ["p1", "p2"]); XCTAssertEqual(c.ids, ["p9"])
        c.keep(within: ["p1"]); XCTAssertTrue(c.isEmpty)
    }
}

final class MotionTests: XCTestCase {
    func testSpringsAreTheSameAsAndroids() {
        for (s, stiff) in [(Spring.zoom, 224.0), (.pages, 224), (.sheets, 224), (.wall, 273), (.room, 187), (.menus, 386)] { XCTAssertEqual(s.stiffness, stiff, accuracy: 1) }
    }
    func testItCanBeCaughtAndEnds() {
        let m = Moving([0, 5], near: [0.2, 0.2])
        var ends = [Bool]()
        m.to([0: 100], .zoom, at: 0) { ends.append($0) }
        m.step(0.1)
        let half = m.v[0], speed = m.speed(0)
        XCTAssertGreaterThan(half, 20); XCTAssertLessThan(half, 100); XCTAssertGreaterThan(speed, 0)
        m.to([0: 0], .zoom, at: 0.1) { ends.append($0) }
        XCTAssertEqual(ends, [false])
        m.step(0.108)
        XCTAssertGreaterThan(m.v[0], half, "it goes on with the speed it had")
        for i in 1 ... 200 { m.step(0.108 + Double(i) / 60) }
        XCTAssertEqual(m.v, [0, 5]); XCTAssertEqual(ends, [false, true]); XCTAssertFalse(m.busy)
        m.to([1: 9], .pages, at: 10) { ends.append($0) }
        m.hold([1])
        XCTAssertEqual(ends.last, false)
    }
    func testAFingersSpeedIsPassedOn() {
        let m = Moving([0], near: [0.2])
        m.to([0: 0], .pages, speed: [0: 2000], at: 0)
        m.step(0.02)
        XCTAssertGreaterThan(m.v[0], 20)
    }
    func testZoomKeepsToItsEnds() {
        let z = Zoom(photo: CGSize(width: 4032, height: 3024), screen: CGSize(width: 390, height: 844), scale: 3)
        XCTAssertEqual(z.fit.width, 390); XCTAssertEqual(z.fill, 844 / 292.5, accuracy: 0.01)
        XCTAssertEqual(z.trueSize, 4032 / 1170, accuracy: 0.001)
        XCTAssertEqual(z.stops.count, 3)
        XCTAssertLessThan(z.soft(12), 6 * 1.35); XCTAssertGreaterThan(z.soft(12), 6); XCTAssertEqual(z.soft(0.5), 0.625)
        XCTAssertEqual(z.room(1), .zero)
        XCTAssertTrue(z.passes(2.8, 2.9)); XCTAssertFalse(z.passes(1, 1.1))
        XCTAssertEqual(z.toward(CGPoint(x: 195, y: 0), z.double).x, -z.room(z.double).width, accuracy: 0.01)
    }
    func testATileIsTheMiddleOfItsPhoto() {
        let screen = CGSize(width: 390, height: 844), r = CGRect(x: 131, y: 300, width: 127, height: 127)
        let z = Zoom(photo: CGSize(width: 400, height: 300), screen: screen, scale: 3), c = Crop(tile: r, fit: z.fit, screen: screen)
        XCTAssertEqual((z.fit.width - 2 * c.ex) * c.s, 127, accuracy: 0.001)
        XCTAssertEqual((z.fit.height - 2 * c.ey) * c.s, 127, accuracy: 0.001)
        XCTAssertEqual(195 + c.x, r.midX)
    }
    func testDrawings() {
        let check = path("M5 12.500l4.500 4.500L19 7.500").boundingBoxOfPath
        XCTAssertEqual(check, CGRect(x: 5, y: 7.5, width: 14, height: 9.5))
        let round = path("M3.500 12a8.500 8.500 0 1 0 17 0a8.500 8.500 0 1 0-17 0").boundingBoxOfPath
        XCTAssertEqual(round.minX, 3.5, accuracy: 0.01); XCTAssertEqual(round.maxX, 20.5, accuracy: 0.01)
        XCTAssertEqual(round.minY, 3.5, accuracy: 0.01); XCTAssertEqual(round.maxY, 20.5, accuracy: 0.01)
        XCTAssertEqual(path("M8 8v.01M8 16v.01").boundingBoxOfPath.height, 8.01, accuracy: 0.001)
        let heart = path("M12 20s-7-4.500-7-10a4 4 0 0 1 7-2.500A4 4 0 0 1 19 10c0 5.500-7 10-7 10z").boundingBoxOfPath
        XCTAssertEqual(heart.minX, 5, accuracy: 0.05); XCTAssertEqual(heart.maxX, 19, accuracy: 0.05); XCTAssertEqual(heart.maxY, 20, accuracy: 0.01)
    }
    func testDaysWithoutACalendar() {
        var c = Calendar(identifier: .gregorian)
        for zone in ["Asia/Kolkata", "America/New_York", "Pacific/Kiritimati", "UTC"].map({ TimeZone(identifier: $0)! }) {
            c.timeZone = zone
            for n in 0 ..< 4000 {
                let at = Date(timeIntervalSince1970: Double(n) * 543_210 - 4e8), k = c.dateComponents([.year, .month, .day], from: at)
                XCTAssertEqual(Day(at, zone), Day(k.year!, k.month!, k.day!))
            }
        }
    }
    func testACropFillsItsFrame() {
        let p = CGSize(width: 400, height: 300)
        XCTAssertEqual(Edit.frame(p, ratio: 0, turn: 0).size, p); XCTAssertEqual(Edit.frame(p, ratio: 0, turn: 0).scale, 1)
        XCTAssertEqual(Edit.frame(p, ratio: 1, turn: 0).size, CGSize(width: 300, height: 300))
        XCTAssertEqual(Edit.frame(CGSize(width: 300, height: 400), ratio: 16.0 / 9, turn: 0).size.height, 400)
        let f = Edit.frame(p, ratio: 0, turn: 10), a = 10 * Double.pi / 180
        // The corner of the frame, turned back, lies inside the photo.
        XCTAssertLessThanOrEqual((200 * cos(a) + 150 * sin(a)) / f.scale, 200.001)
        XCTAssertLessThanOrEqual((200 * sin(a) + 150 * cos(a)) / f.scale, 150.001)
    }
}
