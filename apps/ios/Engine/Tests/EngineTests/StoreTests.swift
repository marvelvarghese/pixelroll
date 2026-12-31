import XCTest
@testable import Engine

func ast(_ id: String, _ taken: String = "2026-12-23T10:00:00Z", sha1: String? = nil, fav: Bool = false, vis: String = "timeline", trashed: Bool = false, safe: Bool = true, name: String = "IMG_7.jpg", edit: (Int, String)? = nil) -> String {
    """
    {"id":"\(id)","libraryId":"lib_1","ownerId":"usr_1","kind":"image","mime":"image/jpeg","sizeBytes":5,\(sha1.map { "\"checksum\":\"\($0)\"," } ?? "")"originalName":"\(name)","takenAt":"\(taken)","width":40,"height":30,"favourite":\(fav),"visibility":"\(vis)","trashedAt":\(trashed ? "\"2026-12-24T00:00:00Z\"" : "null"),"replicaState":"ok","copies":{"verified":\(safe ? 2 : 1),"wanted":2},"thumbnail":"ready",\(edit.map { "\"edit\":{\"revision\":\($0.0),\"updatedAt\":\"\($0.1)\",\"mime\":\"image/jpeg\",\"sizeBytes\":3}," } ?? "")"something":"new"}
    """
}
func asset(_ s: String) -> Asset { try! JSONDecoder().decode(Asset.self, from: Data(s.utf8)) }

class StoreCase: XCTestCase {
    var file: String!
    var store: Store!
    override func setUpWithError() throws {
        file = NSTemporaryDirectory() + "store-\(UUID().uuidString)"
        store = try Store(file)
    }
    override func tearDown() { store = nil; for s in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: file + s) } }

    func local(_ id: String, _ day: Int, fav: Bool = false, video: Bool = false, at: (Double, Double)? = nil, kind: String = "") -> Local {
        Local(id: id, video: video, live: false, taken: Date(timeIntervalSince1970: 1_700_000_000 + Double(day) * 86_400), duration: video ? 12 : 0, width: 4000, height: 3000, favourite: fav, modified: 1, lat: at?.0, lon: at?.1, kind: kind)
    }
}

final class StoreTests: StoreCase {
    func testTheWallIsInOrderAndFollowsThePhone() {
        XCTAssertEqual(store.seen([local("b", 2), local("a", 1), local("c", 3)], all: true), 3)
        XCTAssertEqual(store.wall().map(\.id), ["a", "b", "c"])
        XCTAssertEqual(store.seen([local("b", 2), local("a", 1), local("c", 3)], all: true), 0, "nothing new")
        XCTAssertEqual(store.seen([local("c", 3, fav: true)], all: true), 3)
        XCTAssertEqual(store.wall().map(\.id), ["c"])
        XCTAssertTrue(store.wall()[0].favourite)
    }

    func testAPhotoInBothPlacesIsOnePhoto() {
        store.seen([local("a", 1), local("b", 2)], all: true)
        XCTAssertFalse(store.hashed("a", "s1").there)
        store.sent("a", asset(ast("ast_1", sha1: "s1")), sha1: "s1")
        store.keep(assets: [asset(ast("ast_2", "2020-01-01T00:00:00Z"))])
        let w = store.wall()
        XCTAssertEqual(w.map(\.id), ["ast_2", "a", "b"])
        XCTAssertEqual(w[1].assetId, "ast_1"); XCTAssertTrue(w[1].safe); XCTAssertNil(w[0].localId)
        let c = store.counts()
        XCTAssertEqual(c.photos, 3); XCTAssertEqual(c.safe, 2); XCTAssertEqual(c.onlyHere, 1)
        // The file leaves the phone: the photo stays, from the library.
        store.seen([local("b", 2)], all: true)
        XCTAssertEqual(Set(store.wall().map(\.id)), ["ast_1", "ast_2", "b"])
    }

    func testAPhotoThatWasSentBeforeIsFoundAgain() {
        // 1_700_086_400 is 2023-11-15T22:13:20Z. A clock in India was five and a half hours ahead.
        store.seen([local("a", 1), local("b", 2), local("c", 3)], all: true)
        store.keep(assets: [asset(ast("ast_a", "2023-11-15T22:13:20Z", sha1: "s1")), asset(ast("ast_b", "2023-11-17T03:43:20Z", sha1: "s2")), asset(ast("ast_x", "2023-11-17T22:17:11Z"))])
        XCTAssertEqual(store.wall().count, 6)
        XCTAssertEqual(store.twins(), ["b", "a"], "c was taken at another moment")
        store.read("c", name: nil, camera: nil, lens: nil, size: 5)
        XCTAssertEqual(store.twins(), ["c", "b", "a"], "but it is just as large")
        XCTAssertFalse(store.hashed("c", "s3").there)
        XCTAssertEqual(store.onlyThere(limit: 9), ["ast_x", "ast_b", "ast_a"])
        XCTAssertTrue(store.hashed("a", "s1").there)
        XCTAssertFalse(store.hashed("b", "other").there)
        XCTAssertEqual(store.twins(), [], "nothing is read twice")
        XCTAssertEqual(store.wall().count, 5)
    }

    func testAChangeIsThereAtOnceAndWaits() {
        store.seen([local("a", 1), local("b", 2)], all: true)
        store.favourite(["b"], true)
        XCTAssertTrue(store.wall()[1].favourite)
        XCTAssertTrue(store.waiting().isEmpty, "the library does not know b yet")
        store.sent("b", asset(ast("ast_b")), sha1: nil)
        XCTAssertEqual(store.waiting().map(\.what), [.favourite], "it is told once b is there")
        store.favourite(["b"], false)
        XCTAssertEqual(store.waiting().map(\.value), ["0"], "of two changes the later counts")
        store.show(["b"], .archive)
        XCTAssertEqual(store.wall().map(\.id), ["a"]); XCTAssertEqual(store.wall(.archive).map(\.id), ["b"])
    }

    func testUndoBeforeAnybodyHeardOfItIsNothing() {
        store.keep(assets: [asset(ast("ast_1")), asset(ast("ast_2"))])
        store.trash(["ast_1", "ast_2"])
        XCTAssertTrue(store.wall().isEmpty)
        store.restore(["ast_1"])
        XCTAssertEqual(store.wall().map(\.id), ["ast_1"])
        XCTAssertEqual(store.waiting().map(\.ids), [["ast_2"]])
        store.trying(store.waiting()[0].n)
        store.restore(["ast_2"])
        XCTAssertEqual(store.waiting().map(\.what), [.trash, .restore], "it may have arrived, so both are told")
    }

    func testTheServerDoesNotUndoWhatItHasNotHeardOf() {
        store.keep(assets: [asset(ast("ast_1"))])
        store.favourite(["ast_1"], true)
        store.keep(assets: [asset(ast("ast_1", fav: false))])
        XCTAssertTrue(store.wall()[0].favourite)
    }

    func testDeletedInTheLibraryIsNotSentAgain() {
        store.seen([local("a", 1)], all: true)
        _ = store.hashed("a", "s1")
        store.sent("a", asset(ast("ast_1", sha1: "s1")), sha1: "s1")
        store.drop("ast_1")
        XCTAssertEqual(store.wall().map(\.id), ["a"], "it is still on the phone")
        XCTAssertTrue(store.due().isEmpty)
        store.seen([local("again", 1)], all: true)
        XCTAssertEqual(store.due().map(\.id), ["again"])
        XCTAssertTrue(store.hashed("again", "s1").removed)
        XCTAssertTrue(store.due().isEmpty)
    }

    func testSearch() {
        store.seen([local("a", 1, at: (48.8566, 2.3522)), local("b", 40, video: true), local("c", 80, fav: true, at: (10.52, 76.21), kind: "screenshot")], all: true)
        store.read("a", name: "IMG_2041.HEIC", camera: "Fujifilm X100V", lens: nil, size: 5)
        store.describe("c", "Grandma's garden, é")
        store.albums(.phone, [(AlbumRow(id: "al", title: "Harbour weekend", source: .phone, count: 1, cover: nil), ["b"])])
        func ids(_ s: String) -> [String] { store.find(s).map(\.id) }
        XCTAssertEqual(ids("paris"), ["a"]); XCTAssertEqual(ids("Par fran"), ["a"]); XCTAssertEqual(ids("thrissur"), ["c"])
        XCTAssertEqual(ids("fuji"), ["a"]); XCTAssertEqual(ids("2041"), ["a"]); XCTAssertEqual(ids("video"), ["b"])
        XCTAssertEqual(ids("favourites"), ["c"]); XCTAssertEqual(ids("garden E"), ["c"]); XCTAssertEqual(ids("harbour"), ["b"])
        XCTAssertEqual(ids("screenshots").count, 0); XCTAssertEqual(ids("screenshot"), ["c"])
        XCTAssertEqual(ids("2023"), ["b", "a"], "the newest first"); XCTAssertEqual(ids("november 2023"), ["a"])
        XCTAssertEqual(ids("\" OR 1=1 --"), []); XCTAssertEqual(ids("  "), [])
        XCTAssertEqual(Set(store.places().map(\.name)), ["Paris", "Thrissur"]); XCTAssertEqual(store.cameras().map(\.name), ["Fujifilm X100V"])
        store.show(["a"], .locked)
        XCTAssertEqual(ids("paris"), [], "a locked photo is not found")
    }

    func testAlbumsKeepTheirPhotos() {
        store.seen([local("a", 1), local("b", 2)], all: true)
        store.keep(assets: [asset(ast("ast_1"))])
        store.albums(.phone, [(AlbumRow(id: "x", title: "X", source: .phone, count: 2, cover: "b"), ["a", "b"])])
        store.albums(.library, [(AlbumRow(id: "y", title: "Y", source: .library, count: 1, cover: nil, shared: true, role: "owner"), ["ast_1"])])
        XCTAssertEqual(store.photos(album: "x").map(\.id), ["a", "b"]); XCTAssertEqual(store.photos(album: "y").map(\.id), ["ast_1"])
        store.albums(.phone, [])
        XCTAssertEqual(store.albums().map(\.id), ["y"])
        XCTAssertEqual(store.details("ast_1")?.albums, ["Y"])
    }

    /** The app over the one before it: nothing that was known is lost, and what is new is there. */
    func testADatabaseOfTheVersionBefore() throws {
        store.seen([local("a", 1)], all: true)
        store.keep(assets: [asset(ast("ast_1"))])
        do {
            let old = try SQLite(file)
            for t in ["about", "looked", "answered", "listed", "edited"] { try old.run("DROP TABLE \(t)") }
            try old.run("ALTER TABLE local DROP COLUMN hidden")
            for c in ["edit", "revision"] { try old.run("ALTER TABLE remote DROP COLUMN \(c)") }
            try old.run("PRAGMA user_version = 1")
        }
        store = nil
        store = try Store(file)
        XCTAssertEqual(store.wall().count, 2)
        XCTAssertEqual(store.toAsk(9), ["ast_1"], "asked about by itself, without the library being read again")
        store.learn(["ast_1": nil])
        XCTAssertEqual(store.toAsk(9), [])
    }

    func testAnEditGoesToTheLibraryAndOneMadeElsewhereIsShown() {
        store.seen([local("a", 1), local("b", 2)], all: true)
        store.edited("a", Data("{1}".utf8))
        XCTAssertEqual(store.toKeep(), [], "its original first")
        store.sent("a", asset(ast("ast_1", sha1: "s1")), sha1: "s1"); store.read("a", name: nil, camera: nil, lens: nil, size: 5)
        let k = store.toKeep()
        XCTAssertEqual(k, [ToKeep(id: "a", asset: "ast_1", edit: Data("{1}".utf8), revision: 0)])
        XCTAssertEqual(store.freeable(), [], "nowhere else is there a picture of it")
        store.kept(k[0], asset(ast("ast_1", sha1: "s1", edit: (1, "T1"))))
        XCTAssertEqual(store.toKeep(), []); XCTAssertEqual(store.freeable(), ["a"])
        XCTAssertNil(store.wall().first { $0.id == "a" }?.there, "the phone has that very picture"); XCTAssertEqual(store.wall().first { $0.id == "a" }?.width, 4000)
        // On the web it is edited further.
        store.keep(assets: [asset(ast("ast_1", sha1: "s1", edit: (2, "T2")))])
        XCTAssertEqual(store.wall().first { $0.id == "a" }?.there, "T2"); XCTAssertEqual(store.wall().first { $0.id == "a" }?.width, 40)
        // And here again, from there; and once more before the answer comes.
        store.edited("a", Data("{3}".utf8))
        XCTAssertNil(store.wall().first { $0.id == "a" }?.there)
        let third = store.toKeep()[0]
        XCTAssertEqual(third.revision, 2)
        store.edited("a", nil)
        store.kept(third, asset(ast("ast_1", sha1: "s1", edit: (3, "T3"))))
        XCTAssertEqual(store.toKeep(), [ToKeep(id: "a", asset: "ast_1", edit: nil, revision: 3)])
        store.kept(store.toKeep()[0], asset(ast("ast_1", sha1: "s1")))
        XCTAssertEqual(store.toKeep(), []); XCTAssertNil(store.wall().first { $0.id == "a" }?.there)
        // Two at once: the library's is shown.
        store.edited("a", Data("{5}".utf8))
        let late = store.toKeep()[0]
        store.keep(assets: [asset(ast("ast_1", sha1: "s1", edit: (1, "T6")))])
        store.notKept(late)
        XCTAssertEqual(store.toKeep(), []); XCTAssertEqual(store.wall().first { $0.id == "a" }?.there, "T6")
        // Off the phone, it is what the library has.
        store.gone(["a"])
        XCTAssertEqual(store.wall().first { $0.id == "ast_1" }?.there, "T6"); XCTAssertEqual(store.onlyThere(limit: 9), [])
    }

    func testAPhotoInTheHiddenAlbumIsNotForgotten() {
        let now = Date()
        store.seen([local("a", 1), local("b", 2)], all: true, asked: now)
        store.sent("a", asset(ast("ast_1")), sha1: "s1"); store.read("a", name: "IMG_1", camera: nil, lens: nil, size: 5)
        XCTAssertEqual(store.freeable(), ["a"])
        store.show(["a"], .locked); store.hide(["a"], now)
        XCTAssertEqual(store.hidden(), [Hid(id: "a", shown: .locked, asset: "ast_1", safe: true)])
        XCTAssertEqual(store.freeable(), [], "nobody can take it off the phone from here")
        // The phone was asked before it was hidden, and answers after it.
        store.seen([local("a", 1), local("b", 2)], all: true, asked: now)
        XCTAssertEqual(store.hidden().count, 1)
        store.seen([local("b", 2)], all: true, asked: now.addingTimeInterval(60))
        XCTAssertEqual(store.wall(.locked).map(\.id), ["a"]); XCTAssertEqual(store.wall().map(\.id), ["b"]); XCTAssertEqual(store.details("a")?.name, "IMG_1")
        // Taken out of it, in the phone's own app or here: it is a photo like any other, and goes when it is deleted.
        XCTAssertEqual(store.seen([local("a", 1), local("b", 2)], all: true, asked: now.addingTimeInterval(120)), 1)
        XCTAssertEqual(store.hidden(), [])
        store.seen([local("b", 2)], all: true, asked: now.addingTimeInterval(180))
        XCTAssertEqual(store.wall(.locked).map(\.id), ["ast_1"], "from the library now")
        // A database that was made anew learns of it from the copy in the app.
        store.putBack(local("c", 3), hidden: now); store.putBack(local("b", 9), hidden: now)
        XCTAssertEqual(store.hidden().map(\.id), ["c"]); XCTAssertEqual(store.wall().map(\.id), ["b"], "one that is there stays as it is")
        store.seen([local("b", 2)], all: true, asked: now)
        XCTAssertEqual(Set(store.wall(.locked).map(\.id)), ["ast_1", "c"])
    }
    func testALockedPhotoIsNoCover() {
        store.seen([local("a", 1), local("b", 2)], all: true)
        store.albums(.phone, [(AlbumRow(id: "x", title: "X", source: .phone, count: 2, cover: "b"), ["a", "b"])])
        store.show(["b"], .locked)
        XCTAssertEqual(store.albums().map(\.cover), ["a"]); XCTAssertEqual(store.photos(album: "x").map(\.id), ["a"])
        store.show(["a"], .locked)
        XCTAssertEqual(store.albums().map(\.cover), [nil])
    }

    func testOnThisDay() {
        var c = Calendar.current
        c.timeZone = .current
        let today = Day(2026, 12, 24)
        store.seen((2020 ... 2026).map { y in var l = local("y\(y)", 0); l.taken = c.date(from: DateComponents(year: y, month: 12, day: y == 2022 ? 23 : 24, hour: 9))!; return l }, all: true)
        XCTAssertEqual(store.onThisDay(today).map(\.year), [2025, 2024, 2023, 2021, 2020])
    }

    func testAnotherPersonsLibraryIsNotKept() {
        store.belong(to: "me")
        store.seen([local("a", 1)], all: true)
        store.sent("a", asset(ast("ast_1")), sha1: nil)
        store.favourite(["a"], true)
        store.belong(to: "me"); XCTAssertEqual(store.waiting().count, 1)
        store.belong(to: nil)
        XCTAssertTrue(store.waiting().isEmpty); XCTAssertNil(store.wall()[0].assetId); XCTAssertTrue(store.wall()[0].favourite, "the phone's own stays")
    }

    func testAWallOfTwentyThousandIsReadInTime() {
        store.seen((0 ..< 20_000).map { local("p\($0)", $0 / 10) }, all: true)
        measure { XCTAssertEqual(store.wall().count, 20_000) }
    }
    func testFindingAmongTwentyThousandIsInTime() {
        store.seen((0 ..< 20_000).map { local("p\($0)", $0 / 10) }, all: true)
        measure { XCTAssertGreaterThan(store.find("december 2024").count, 100) }
    }

    func testTownsWithoutAskingAnyone() {
        XCTAssertEqual(Places.shared.nearest(27.7, 85.32)?.city, "Kathmandu"); XCTAssertEqual(Places.shared.nearest(27.7, 85.32)?.countryName, "Nepal")
        XCTAssertNil(Places.shared.nearest(-40, -120), "the sea"); XCTAssertNil(Places.shared.nearest(0, 0), "a camera that knew no place"); XCTAssertNil(Places.shared.nearest(200, 0))
        XCTAssertEqual(Places.shared.nearest(-18.14, 178.44)?.country, "FJ")
    }
    func testPastedKeys() {
        let acc = String(repeating: "a1", count: 16), key = String(repeating: "b2", count: 16), secret = String(repeating: "c3", count: 32)
        var k = R2Keys()
        k.take("Access Key ID\n\(key)\nSecret Access Key\n\(secret.uppercased())\nhttps://\(acc).eu.r2.cloudflarestorage.com/bucket")
        XCTAssertTrue(k.complete); XCTAssertEqual(k.endpoint, "https://\(acc).eu.r2.cloudflarestorage.com")
        XCTAssertEqual(k.credentials(bucket: "b")?["secretAccessKey"], secret); XCTAssertFalse("\(k)".contains(key))
        var one = R2Keys()
        one.take(secret); XCTAssertFalse(one.complete); one.take(key); one.take("\(acc).r2.cloudflarestorage.com")
        XCTAssertTrue(one.complete); XCTAssertNil(one.jurisdiction)
        one.take("nothing of use"); XCTAssertTrue(one.complete)
        XCTAssertTrue(R2Keys.bucketName("my-photos-2k")); XCTAssertFalse(R2Keys.bucketName("My photos")); XCTAssertFalse(R2Keys.bucketName("-a-"))
    }
}

/** What can go, and journeys: what the rules are asked with. */
final class CleanupTests: StoreCase {
    private func look(_ ids: [String], sharp: Double? = 0.1, fixed: Bool = false) { for id in ids { store.looked(id, 1, nil, sharp: sharp, fixed: fixed) } }
    private func offered() -> [String] { Tidying.find(store.loose(), now: 1_800_000_000_000).offered.sorted() }

    func testWhatSomebodyLikesEditedPutAwayOrKeepsIsNotOffered() {
        store.seen([local("a", 1), local("b", 2, fav: true), local("c", 3), local("d", 4), local("e", 5), local("f", 6), local("g", 7, kind: "screenshot")], all: true)
        XCTAssertEqual(offered(), [], "nobody looked at them yet")
        XCTAssertEqual(store.toLook(9).map(\.0), ["g", "f", "e", "d", "c", "b", "a"])
        look(["a", "b", "c", "e", "f"]); look(["d"], fixed: true); look(["g"], sharp: 0.9)
        XCTAssertEqual(store.leftToLook(), 0)
        store.albums(.phone, [(AlbumRow(id: "A", title: "A", source: .phone, count: 1, cover: nil), ["c"])])
        store.show(["e"], .locked)
        XCTAssertEqual(offered(), ["a", "f", "g"])
        store.stay(["a"], true)
        XCTAssertEqual(offered(), ["f", "g"])
        store.stay(["a"], false)
        XCTAssertEqual(offered(), ["a", "f", "g"])
        // Changed since: it is looked at once more, and what was kept stays kept.
        store.stay(["f"], true)
        store.seen([Local(id: "f", video: false, live: false, taken: Date(timeIntervalSince1970: 1_700_518_400), duration: 0, width: 4000, height: 3000, favourite: false, modified: 2)], all: false)
        XCTAssertEqual(store.toLook(9).map(\.0), ["f"])
        store.looked("f", 2, nil, sharp: 0.1, fixed: false)
        XCTAssertEqual(offered(), ["a", "g"])
    }
    func testOfTwoFilesThatAreOnePhotoInTheLibraryOneGoesAndThePhotoStays() {
        store.seen([local("a", 1), local("b", 1), local("c", 3)], all: true)
        for id in ["a", "b"] { store.read(id, name: "IMG_1.JPG", camera: id == "a" ? "iPhone" : nil, lens: nil, size: 7) }
        store.read("c", name: nil, camera: nil, lens: nil, size: 9)
        XCTAssertEqual(store.sameSize().sorted(), ["a", "b"])
        _ = store.hashed("a", "s1")
        store.sent("a", asset(ast("ast_1", sha1: "s1")), sha1: "s1")
        XCTAssertEqual(store.goWith(["a"]), ["ast_1"])
        _ = store.hashed("b", "s1")
        look(["a", "b", "c"], sharp: nil)
        XCTAssertEqual(Tidying.find(store.loose(), now: 1_800_000_000_000).copies, [Several("a", ["b"])], "the camera's stays")
        XCTAssertEqual(store.goWith(["b"]), []); XCTAssertEqual(store.goWith(["a"]), [])
        XCTAssertEqual(store.goWith(["a", "b"]), ["ast_1"])
        // What Cleanup offers is not counted as space to free, too.
        XCTAssertEqual(store.freeable().sorted(), ["a", "b"])
        store.offered = ["b"]
        XCTAssertEqual(store.freeable(), ["a"])
        XCTAssertEqual(store.counts().freeableBytes, 7); XCTAssertEqual(store.counts().inCleanup, 1)
    }
    func testAJourneyIsFoundAndANoIsRemembered() {
        let home = (10.5276, 76.2144), away = (10.0892, 77.0597)
        let days = (0 ..< 30).map { local("h\($0)", $0, at: home) } + (0 ..< 9).flatMap { d in (0 ..< 2).map { local("t\(d) \($0)", 30 + d / 3, at: away) } }
        store.seen(days, all: true)
        let zone = TimeZone(secondsFromGMT: 0)!, all = store.taken(zone), today = 1_700_000_000 / 86_400 + 50
        XCTAssertEqual(all.count, 48)
        let t = Trips.find(all, today: today, answered: store.answered())
        XCTAssertEqual(t.map(\.town), ["Munnar"]); XCTAssertEqual(t.first?.photos.count, 18)
        guard let one = t.first else { return }
        store.answer(one.firstDay, one.lastDay, true)
        XCTAssertEqual(Trips.find(all, today: today, answered: store.answered()), [])
        store.answer(one.firstDay, one.lastDay, false)
        XCTAssertEqual(Trips.find(all, today: today, answered: store.answered()).count, 1)
    }
    func testOfAPhotoThatOnlyTheLibraryHasTheTownIsNearEnough() throws {
        let at = try XCTUnwrap(Places.shared.at("Munnar", "Kerala", "IN"))
        XCTAssertLessThan(at.kilometres(Spot(10.0892, 77.0597)), 10)
        XCTAssertNil(Places.shared.at("Nowhere at all", nil, "IN"))
    }
}

/** Siri: what it is told of, and what it must never be. */
final class AskedTests: StoreCase {
    func testWhatIsLockedArchivedOrDeletedIsNeverFoundAndLeavesTheList() {
        store.seen((1 ... 6).map { local("p\($0)", $0, fav: true, at: (10.0892, 77.0597)) }, all: true)
        store.albums(.phone, [(AlbumRow(id: "A", title: "Tea", source: .phone, count: 6, cover: nil), (1 ... 6).map { "p\($0)" })])
        let place = store.photos(ids: ["p1"]).first?.place ?? ""
        XCTAssertFalse(place.isEmpty)
        let all = Date(timeIntervalSince1970: 0) ..< Date(timeIntervalSince1970: 2_000_000_000)
        func ways() -> [[String]] { [.favourites, .place(place), .album("A"), .time(all), .words(place), .these((1 ... 6).map { "p\($0)" })].map { (a: Wanted) in store.asked(a).map(\.id).sorted() } }
        XCTAssertEqual(ways(), Array(repeating: ["p1", "p2", "p3", "p4", "p5", "p6"], count: 6))
        let list = store.toList(100)
        XCTAssertEqual(list.map(\.id), ["p6", "p5", "p4", "p3", "p2", "p1"])
        XCTAssertEqual(list.first?.albums, ["Tea"]); XCTAssertEqual(list.first?.place, place)
        store.listed(list, sure: false)
        XCTAssertEqual(store.toList(100).count, 6, "it is not sure that the list has them")
        store.listed(list, sure: true)
        XCTAssertEqual(store.toList(100).count, 0); XCTAssertEqual(store.toUnlist(), [])

        store.show(["p1"], .locked); store.show(["p2"], .archive); store.gone(["p3"])
        store.gone(["p4"])
        XCTAssertEqual(ways(), Array(repeating: ["p5", "p6"], count: 6))
        XCTAssertEqual(store.toUnlist().sorted(), ["p1", "p2", "p3", "p4"])
        XCTAssertEqual(store.toList(100).count, 0)
        store.unlisted(["p1", "p2", "p3", "p4"])
        XCTAssertEqual(store.toUnlist(), [])
        // One that has changed is given once more, and one that comes back too.
        store.favourite(["p5"], false)
        store.show(["p1"], .wall)
        XCTAssertEqual(store.toList(100).map(\.id), ["p5", "p1"])
        store.unlisted(nil)
        XCTAssertEqual(store.toList(100).count, 3)
        XCTAssertEqual(store.toList(2).count, 2)
    }
    func testTimesAreThoseOfTheCalendar() {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Kolkata")!; c.firstWeekday = 2
        // Friday the 1st of January 2027, half past eight in the morning.
        let now = c.date(from: DateComponents(year: 2027, month: 1, day: 1, hour: 8, minute: 30))!
        func say(_ s: Span) -> String { let r = s.range(now, c); let f = DateFormatter(); f.calendar = c; f.timeZone = c.timeZone; f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd HH:mm"; return f.string(from: r.lowerBound) + " " + f.string(from: r.upperBound) }
        XCTAssertEqual(say(.today), "2027-01-01 00:00 2027-01-02 00:00")
        XCTAssertEqual(say(.yesterday), "2026-12-31 00:00 2027-01-01 00:00")
        XCTAssertEqual(say(.thisWeek), "2026-12-28 00:00 2027-01-04 00:00")
        XCTAssertEqual(say(.lastWeek), "2026-12-21 00:00 2026-12-28 00:00")
        XCTAssertEqual(say(.thisMonth), "2027-01-01 00:00 2027-02-01 00:00")
        XCTAssertEqual(say(.lastMonth), "2026-12-01 00:00 2027-01-01 00:00")
        XCTAssertEqual(say(.lastYear), "2026-01-01 00:00 2027-01-01 00:00")
    }
}
