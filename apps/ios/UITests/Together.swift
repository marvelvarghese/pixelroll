import XCTest

/**
 * The app against this repository's own server (tests/photos-worker/console-stack.mjs,
 * the scene "demo"), on this machine. scripts/simulator.sh starts it when it is
 * asked for these tests.
 */
final class Together: Flow {
    private let server = "http://localhost:8790"

    private func ask(_ path: String, _ body: [String: Any]? = nil) -> Any? {
        var r = URLRequest(url: URL(string: server + path)!)
        r.setValue("Bearer usr_owner", forHTTPHeaderField: "authorization")
        if let body { r.httpMethod = "POST"; r.setValue("application/json", forHTTPHeaderField: "content-type"); r.httpBody = try? JSONSerialization.data(withJSONObject: body) }
        var out: Any?
        let done = expectation(description: path)
        URLSession.shared.dataTask(with: r) { d, _, _ in out = d.flatMap { try? JSONSerialization.jsonObject(with: $0) }.flatMap { ($0 as? [String: Any])?["data"] }; done.fulfill() }.resume()
        wait(for: [done], timeout: 30)
        return out
    }
    private lazy var org: String = ((ask("/v1/organizations") as? [String: Any])?["organizations"] as? [[String: Any]])?.first?["id"] as? String ?? ""
    private func named(_ word: String) -> [[String: Any]] { ask("/v1/organizations/\(org)/photos/search", ["query": word, "limit": 100]) as? [[String: Any]] ?? [] }

    private func signIn() {
        app.buttons["account"].tap(); calm(1)
        app.buttons["settings.signin"].tap(); calm(1)
        app.buttons["Use another server"].tap()
        let field = app.textFields["https://"]
        wait(field); field.tap(); calm(0.3)
        field.press(forDuration: 1); if app.menuItems["Select All"].waitForExistence(timeout: 3) { app.menuItems["Select All"].tap() }
        field.typeText(server)
        app.textFields["signin.email"].tap(); app.textFields["signin.email"].typeText("asha@example.com")
        app.buttons["signin.go"].tap()
        let code = app.textFields["signin.code"]
        wait(code, 20); code.tap(); code.typeText("123456")
        shot("code")
        app.buttons["signin.go"].tap()
        gone(code, 30)
        calm(2)
    }

    func test41_signed_in() throws {
        XCTAssertFalse(org.isEmpty, "the server is not there")
        start()
        signIn()
        shot("signed-in")
        if app.navigationBars.buttons.firstMatch.exists && !app.buttons["settings.close"].isHittable { app.navigationBars.buttons.firstMatch.tap() }
        calm(1)
        shot("settings")
        app.staticTexts["Storage"].firstMatch.tap(); calm(2)
        shot("storage")
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        app.staticTexts["Backup"].firstMatch.tap(); calm(1)
        shot("backup-off")
        app.switches["backup.on"].switches.firstMatch.tap(); calm(1.5)
        shot("backup-on")
        // The phone's own photos arrive, whole and once.
        let until = Date().addingTimeInterval(240)
        while Date() < until, named("IMG_2070").isEmpty || named("MOV_3000").isEmpty { sleep(3) }
        XCTAssertEqual(named("IMG_2070").count, 1)
        XCTAssertEqual(named("MOV_3000").count, 1, "a video too")
        shot("sent")
        let safe = expectation(for: NSPredicate { [self] _, _ in app.staticTexts["All sent"].exists }, evaluatedWith: nil)
        wait(for: [safe], timeout: 300)
        shot("all-sent")
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        app.staticTexts["Account"].firstMatch.tap(); calm(1.5)
        shot("account")
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        app.buttons["settings.close"].tap(); calm(1.5)
        shot("wall-of-both")

        // Something done here is there a moment later.
        middle(0.83, 0.62).tap(); wait(app.buttons["viewer.heart"]); calm(1)
        app.buttons["viewer.info"].tap(); calm(1)
        shot("details")
        middle(0.5, 0.2).tap(); calm(1)
        app.buttons["viewer.back"].tap(); calm(1)

        app.buttons["tab.sharing"].tap(); calm(3)
        shot("sharing")
        app.buttons["tab.albums"].tap(); calm(2)
        shot("albums")
        app.buttons["tab.photos"].tap(); calm(1)
        app.buttons["select"].tap(); calm(0.5)
        middle(0.83, 0.62).tap(); calm(0.5)
        app.buttons["pick.share"].tap(); calm(3)
        shot("share")
        ownRow("Make a PixelRoll link")
        let before = (ask("/v1/organizations/\(org)/photos/shared-links") as? [Any])?.count ?? 0
        wait(app.buttons["link.copy"]); app.buttons["link.copy"].tap(); calm(2.5)
        shot("link")
        XCTAssertEqual((ask("/v1/organizations/\(org)/photos/shared-links") as? [Any])?.count, before + 1)
        // Where the page of the server is not known, it stays and says so.
        for _ in 0 ..< 3 where app.buttons["link.copy"].exists { app.swipeDown(velocity: .fast); calm(1) }
        if any("done").exists { any("done").tap(); calm(1) }

        // An album for the family, and a word in it.
        app.buttons["tab.sharing"].tap(); calm(1.5)
        app.buttons["Share an album"].tap(); calm(1)
        let name = app.alerts.textFields.firstMatch
        wait(name); name.typeText("Harbour weekend")
        app.alerts.buttons["Make"].tap(); calm(3)
        shot("shared-album")
        app.staticTexts["Harbour weekend"].firstMatch.tap(); calm(1.5)
        shot("empty-album")
        app.buttons["Comments"].tap(); calm(1.5)
        let say = app.textFields["Say something"].exists ? app.textFields["Say something"] : app.textViews.firstMatch
        wait(say); say.tap(); say.typeText("Who has the photo of the boat?")
        app.buttons["Send"].tap(); calm(2.5)
        XCTAssertTrue(app.staticTexts["Who has the photo of the boat?"].exists)
        shot("said")
    }

    /** What test41 sent is in the library, and still on the phone: one photo each, also for an app that has just been installed. Then it leaves the phone. */
    func test43_free_up_space() {
        start()
        signIn()
        app.buttons["settings.close"].tap(); calm(1)
        gone(app.buttons["settings.close"])
        // One video is the library's own.
        let one = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH ' photos, 4 videos'")).firstMatch
        wait(one, 90)
        let many = one.label
        shot("one-of-each")
        app.buttons["account"].tap(); calm(1.2)
        if !app.buttons["settings.close"].exists { shot("no-settings"); XCTFail("the settings did not open"); app.buttons["account"].tap(); calm(1.2) }
        shot("settings")
        wait(app.staticTexts["Free up space"].firstMatch, 30)
        app.staticTexts["Free up space"].firstMatch.tap(); calm(1)
        shot("free")
        app.buttons["free.go"].tap()
        confirm(["Delete"]); calm(4)
        shot("freed")
        app.navigationBars.buttons.firstMatch.tap(); calm(0.8)
        app.buttons["settings.close"].tap(); calm(1.5)
        shot("wall")
        XCTAssertTrue(app.staticTexts[many].exists, "every photo is still there")
        middle(0.5, 0.45).tap(); wait(app.buttons["viewer.info"]); calm(1.5)
        app.buttons["viewer.info"].tap(); calm(1)
        shot("from-storage")
        middle(0.5, 0.2).tap(); calm(1); app.buttons["viewer.back"].tap(); calm(1)
        // The first steps of a storage of one's own. No key is typed here.
        app.buttons["account"].tap(); calm(1.2)
        app.staticTexts["Storage"].firstMatch.tap(); calm(1.5)
        app.staticTexts["Add storage"].firstMatch.tap(); calm(1.2)
        shot("r2-bucket")
        app.buttons["It is made"].tap(); calm(1)
        shot("r2-key")
        app.buttons["It is made"].tap(); calm(1)
        shot("r2-paste")
    }

    /** Flight mode, as far as a simulator has one: the server is not there. What is done waits, and goes when it is back. */
    func test42_without_a_connection() {
        start()
        signIn()
        func loved() -> Int { (ask("/v1/organizations/\(org)/photos/search", ["favourite": true, "limit": 100]) as? [Any])?.count ?? -1 }
        let before = loved()
        app.terminate()
        app.launchArguments = ["-nowhere"]
        app.launch()
        wait(photo, 20)
        calm(2)
        shot("wall")
        middle(0.5, 0.45).tap(); wait(app.buttons["viewer.heart"]); calm(1)
        let was = app.buttons["viewer.heart"].label
        app.buttons["viewer.heart"].tap(); calm(1)
        XCTAssertNotEqual(app.buttons["viewer.heart"].label, was)
        XCTAssertEqual(loved(), before)
        shot("favourite")
        app.buttons["viewer.back"].tap(); calm(1)
        for t in ["Albums", "Sharing", "Search"] { app.buttons["tab.\(t.lowercased())"].tap(); calm(1.2); shot(t.lowercased()) }
        app.terminate()
        app.launchArguments = []
        app.launch()
        wait(photo, 20)
        let until = Date().addingTimeInterval(40)
        while Date() < until, loved() == before { sleep(2) }
        XCTAssertEqual(abs(loved() - before), 1, "what was done without a connection is told now")
        shot("back")
    }

    /** The build for one's own phone, against the test server: every page is there, and nothing can be sent, freed or connected. */
    func test42_the_test_version() {
        XCTAssertFalse(org.isEmpty, "the server is not there")
        func all() -> Int { (ask("/v1/organizations/\(org)/photos/search", ["limit": 500]) as? [Any])?.count ?? -1 }
        func storages() -> Int { (ask("/v1/organizations/\(org)/storage/connections") as? [Any])?.count ?? -1 }
        let had = (all(), storages())
        start(["-trial"])
        signIn()
        calm(1)
        let note = app.staticTexts["This test version sends no photos and takes no storage keys. Its server gives a sign-in code to whoever asks."].firstMatch
        for page in ["Backup", "Free up space", "Storage"] {
            app.staticTexts[page].firstMatch.tap(); calm(1.5)
            wait(note, 6, page)
            for b in ["Add storage", "Connect storage", "Back up now", "free.go"] { XCTAssertFalse(app.buttons[b].exists, "\(b) on \(page)") }
            if app.switches["backup.on"].exists { XCTAssertFalse(app.switches["backup.on"].switches.firstMatch.isEnabled); app.switches["backup.on"].switches.firstMatch.tap() }
            shot(page.lowercased().replacingOccurrences(of: " ", with: "-"))
            app.navigationBars.buttons.firstMatch.tap(); calm(1)
        }
        XCTAssertTrue(app.staticTexts["Not in this test version"].firstMatch.exists)
        for page in ["Libraries", "Workspace"] { app.staticTexts[page].firstMatch.tap(); calm(1.5); shot(page.lowercased()); app.navigationBars.buttons.firstMatch.tap(); calm(1) }
        calm(4)
        XCTAssertEqual(all(), had.0, "no photo went")
        XCTAssertEqual(storages(), had.1, "no storage was added")
    }
}
