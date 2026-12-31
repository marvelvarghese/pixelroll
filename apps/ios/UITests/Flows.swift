import UIKit
import XCTest

/**
 * What a person does, on a simulator with the library that scripts/library.swift
 * draws. Every step leaves a picture (scripts/simulator.sh collects them).
 */
class Flow: XCTestCase {
    let app = XCUIApplication()
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var n = 0
    var prefix: String { String(name.split(separator: " ").last!.dropLast().drop { $0 != "_" }.dropFirst()) }

    override func setUp() { continueAfterFailure = true }
    override func tearDown() { if (testRun?.failureCount ?? 0) > 0 { shot("failed") } }

    func start(_ args: [String] = []) {
        app.launchArguments = ["-fresh"] + args
        app.launch()
        if app.buttons["first.show"].waitForExistence(timeout: 4) { app.buttons["first.show"].tap(); allow() }
        if !photo.waitForExistence(timeout: 90) { shot("no-photo"); XCTFail("no photo came") }
    }
    /** The phone's own question for the library. */
    func allow() {
        // The first question on a phone that has just started can take long.
        for _ in 0 ..< 15 { for b in ["Allow Full Access", "Allow Access to All Photos"] where springboard.buttons[b].waitForExistence(timeout: 1) { springboard.buttons[b].tap(); return } }
        XCTFail("the phone did not ask; there are \(springboard.buttons.allElementsBoundByIndex.map(\.label)) and \(app.buttons.allElementsBoundByIndex.map(\.label))")
    }
    /** Until `e` is there. Apple may ask first, and not every phone does; what the app says stays for a few seconds only. */
    func through(_ words: [String], to e: XCUIElement, _ s: Double, _ what: String) {
        let until = Date().addingTimeInterval(s)
        while Date() < until {
            if e.exists { return }
            for w in words { let b = springboard.alerts.buttons[w].firstMatch; if b.exists { shot("question"); b.tap() } }
            usleep(200_000)
        }
        XCTFail("missing: \(what)")
    }
    /** Apple's question before something is deleted or edited. */
    func confirm(_ words: [String]) {
        let until = Date().addingTimeInterval(12)
        while Date() < until {
            // Never the app's own button of that name.
            for w in words { for a in [springboard, app] { let b = a.alerts.buttons[w].firstMatch; if b.exists { shot("question"); b.tap(); return } } }
            usleep(300_000)
        }
        shot("no-question")
        XCTFail("Apple did not ask")
    }
    /** Two fingers on one photo in the middle: with the whole screen for a place, one of them would come down on a bar. */
    func pinch(_ scale: CGFloat) {
        let all = tiles().enumerated().filter { $0.element.minY > 100 && $0.element.maxY < 790 }
        guard let mid = all.min(by: { hypot($0.element.midX - 201, $0.element.midY - 437) < hypot($1.element.midX - 201, $1.element.midY - 437) }) else { return XCTFail("no photo in the middle") }
        photos.element(boundBy: mid.offset).pinch(withScale: scale, velocity: scale > 1 ? 2.5 : -2.5)
        calm()
    }
    /** How many photos side by side. */
    func across() -> Int { Set(tiles().map { Int($0.minX.rounded()) }).count }
    /** Where the photos are, all in one look: asked one by one, six hundred take minutes. */
    func tiles() -> [CGRect] { named().map(\.1) }
    /** The same with what each is called. */
    func named() -> [(String, CGRect)] {
        var out = [(String, CGRect)]()
        func walk(_ e: XCUIElementSnapshot) { if e.identifier == "photo" { out.append((e.label, e.frame)) }; for c in e.children { walk(c) } }
        if let s = try? app.snapshot() { walk(s) }
        return out
    }
    var photo: XCUIElement { photos.firstMatch }
    var photos: XCUIElementQuery { app.descendants(matching: .any).matching(identifier: "photo") }
    /** One in the middle of the screen, away from the bars. */
    func middle(_ dx: CGFloat = 0.5, _ dy: CGFloat = 0.5) -> XCUICoordinate { app.coordinate(withNormalizedOffset: CGVector(dx: dx, dy: dy)) }
    func any(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    func wait(_ e: XCUIElement, _ s: Double = 6, _ what: String = "") { XCTAssertTrue(e.waitForExistence(timeout: s), "missing: \(what) \(e)") }
    func gone(_ e: XCUIElement, _ s: Double = 6) { XCTAssertTrue(e.waitForNonExistence(timeout: s), "still there: \(e)") }
    func calm(_ s: Double = 0.8) { usleep(UInt32(s * 1e6)) }

    func closeDrawer() {
        let close = app.buttons["header.closeButton"]
        if close.exists { close.tap() } else { app.swipeDown(velocity: .fast) }
        calm(1)
        if any("ActivityListView").exists { app.swipeDown(velocity: .fast); calm(1) }
        gone(any("ActivityListView"))
    }
    /** One of PixelRoll's own rows in the phone's drawer, which may be further down in it. */
    func ownRow(_ words: String) {
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch
        for _ in 0 ..< 4 where !(row.exists && row.isHittable) { app.swipeUp(); calm(1) }
        shot("the-drawer-further-down")
        if row.exists { row.tap() } else { XCTFail("no row \(words)") }
        calm(2)
    }
    func shot(_ what: String) {
        n += 1
        let png = XCUIScreen.main.screenshot().pngRepresentation, dir = ProcessInfo.processInfo.environment["SHOTS"] ?? "/tmp/shots"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let name = "\(prefix)-\(String(format: "%02d", n))-\(what)"
        try? png.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
        try? places().write(toFile: "\(dir)/\(name).txt", atomically: true, encoding: .utf8)
    }
    /** Where everything is, in words: photos by their columns, the rest one by one. */
    func places() -> String {
        guard let s = try? app.snapshot() else { return "no app" }
        var tiles = [CGRect](), out = [String]()
        func say(_ f: CGRect) -> String { "\(Int(f.minX.rounded())),\(Int(f.minY.rounded())) \(Int(f.width.rounded()))x\(Int(f.height.rounded()))" }
        func walk(_ e: XCUIElementSnapshot) {
            if e.identifier == "photo" { tiles.append(e.frame) } else if [.button, .staticText, .switch, .textField, .secureTextField, .searchField, .image, .slider, .other].contains(e.elementType), !e.label.isEmpty || (!e.identifier.isEmpty && e.elementType != .other), e.frame.width > 0, e.frame.width < 2000 {
                out.append("\(["button", "text", "switch", "field", "secret", "search", "image", "slider", "thing"][[.button, .staticText, .switch, .textField, .secureTextField, .searchField, .image, .slider, .other].firstIndex(of: e.elementType)!]) \"\(e.label.prefix(60))\"\(e.identifier.isEmpty ? "" : " #\(e.identifier)")\(e.isSelected ? " selected" : "")\(e.isEnabled ? "" : " off") \(say(e.frame))")
            }
            for c in e.children { walk(c) }
        }
        walk(s)
        if !tiles.isEmpty {
            let xs = Set(tiles.map { Int($0.minX.rounded()) }).sorted()
            out.insert("\(tiles.count) photos in \(xs.count) columns at \(xs.map(String.init).joined(separator: ",")), sizes \(Set(tiles.map { Int($0.width.rounded()) }).sorted()), from y \(Int(tiles.map(\.minY).min()!)) to \(Int(tiles.map(\.maxY).max()!))", at: 0)
        }
        return out.joined(separator: "\n")
    }
}

/** The very first time. After it the library is allowed, as it is for the other tests. */
final class First: Flow {
    func test01_open() {
        app.resetAuthorizationStatus(for: .photos)
        app.launchArguments = ["-fresh"]
        app.launch()
        wait(app.buttons["first.show"])
        calm(1.5)
        shot("first")
        app.buttons["first.show"].tap()
        _ = springboard.alerts.firstMatch.waitForExistence(timeout: 6)
        shot("asks")
        allow()
        wait(photo, 30)
        calm(3)
        shot("wall")
    }
}

final class Photos: Flow {
    func test02_wall() {
        start(["-handle"])
        calm(2)
        shot("three")
        pinch(2.6); shot("larger")
        XCTAssertEqual(across(), 1)
        pinch(0.45); shot("three-again")
        XCTAssertEqual(across(), 3)
        pinch(0.5); shot("smaller")
        XCTAssertEqual(across(), 5)
        // Nine across would not fill the screen with these few: the wall stays as it is.
        pinch(0.5)
        XCTAssertEqual(across(), 5)
        XCTAssertEqual(tiles().map(\.minX).min() ?? 9, 0, accuracy: 0.5)
        app.buttons["view"].tap(); calm()
        shot("menu")
        XCTAssertFalse(app.buttons["Smaller"].isEnabled)
        app.buttons["Sections by date"].tap(); calm(1.2)
        shot("months")
        for size in ["days", "one"] { app.buttons["view"].tap(); calm(0.4); app.buttons["Larger"].tap(); calm(1); shot(size) }
        app.buttons["view"].tap(); calm(0.4); app.buttons["Smaller"].tap(); calm(1)
        app.swipeDown(velocity: .fast); calm(0.3)
        shot("scrolled")
        let handle = any("years")
        wait(handle)
        do {
            let was = handle.frame.minY
            let h = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
            h.press(forDuration: 0.1, thenDragTo: h.withOffset(CGVector(dx: 0, dy: -320)), withVelocity: .slow, thenHoldForDuration: 0.1)
            shot("through-the-years")
            XCTAssertLessThan(handle.frame.minY, was - 100)
        }
        app.buttons["view"].tap(); calm(0.4); app.buttons["Sections by date"].tap(); calm(1)
    }

    func test03_viewer() {
        start()
        calm(2)
        middle(0.5, 0.45).tap(); wait(app.buttons["viewer.back"]); calm(1)
        shot("photo")
        let date = app.buttons["viewer.date"].label
        middle().doubleTap(); calm()
        shot("zoomed")
        middle().doubleTap(); calm()
        app.swipeLeft(); calm(1)
        XCTAssertNotEqual(app.buttons["viewer.date"].label + "\(any("strip").value ?? "")", date)
        shot("next")
        app.pinch(withScale: 3, velocity: 3); calm()
        shot("pinched")
        app.pinch(withScale: 0.3, velocity: -3); calm(1)
        if !app.buttons["viewer.back"].exists { middle(0.5, 0.45).tap(); wait(app.buttons["viewer.back"]) }
        middle(0.5, 0.6).press(forDuration: 0.02, thenDragTo: middle(0.5, 0.25)); calm(1)
        wait(any("details.date"))
        shot("details")
        middle(0.5, 0.2).press(forDuration: 0.02, thenDragTo: middle(0.5, 0.75)); calm(1)
        app.buttons["viewer.heart"].tap(); calm()
        shot("favourite")
        XCTAssertEqual(app.buttons["viewer.heart"].label, "Take out of favourites")
        middle().tap(); calm()
        shot("bare")
        middle().tap(); calm()
        let strip = any("strip"), at = strip.value as? String
        strip.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).press(forDuration: 0.05, thenDragTo: strip.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0.2); calm()
        XCTAssertNotEqual(strip.value as? String, at, "the strip changes the photo")
        shot("strip")
        // Not far enough: it comes back. Farther: it lands in its tile.
        middle(0.5, 0.4).press(forDuration: 0.02, thenDragTo: middle(0.52, 0.47), withVelocity: .slow, thenHoldForDuration: 0.3); calm()
        XCTAssertTrue(app.buttons["viewer.back"].exists)
        middle(0.5, 0.4).press(forDuration: 0.02, thenDragTo: middle(0.55, 0.75)); calm(1)
        gone(app.buttons["viewer.back"])
        shot("back-on-the-wall")
        // Past the largest size the wall goes on into the photo.
        app.pinch(withScale: 2.6, velocity: 2.5); calm()
        app.pinch(withScale: 2.6, velocity: 2.5); calm(1)
        wait(any("viewer.back").exists ? any("viewer.back") : any("page"))
        shot("pinched-open")
    }

    func test04_video() {
        start()
        filter("side.videos")
        photo.tap(); wait(app.buttons["viewer.back"])
        let play = app.buttons["viewer.play"], track = any("viewer.track"), sound = app.buttons["viewer.sound"]
        wait(play)
        XCTAssertTrue(play.wait(for: \.label, toEqual: "Pause", timeout: 8), "it plays by itself")
        shot("plays")
        // It lasts seven seconds. Where the machine is slower than that it has ended by itself, and the button plays it again.
        for _ in 0 ..< 3 where play.label == "Pause" { play.tap(); calm(0.4) }
        XCTAssertEqual(play.label, "Play")
        let was = track.value as? String
        // To the other half of it: how far it had played depends on the machine.
        let late = (was?.split(separator: " ").first?.split(separator: ":").last).flatMap { Int($0) } ?? 0 > 3
        track.coordinate(withNormalizedOffset: CGVector(dx: late ? 0.7 : 0.3, dy: 0.5)).press(forDuration: 0.05, thenDragTo: track.coordinate(withNormalizedOffset: CGVector(dx: late ? 0.25 : 0.7, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0.2); calm()
        XCTAssertNotEqual(track.value as? String, was, "the line goes along with the finger")
        shot("moved-along")
        XCTAssertEqual(sound.label, "Sound on")
        sound.tap(); calm(0.3)
        XCTAssertEqual(sound.label, "Sound off")
        sound.tap(); calm(0.3)
        // The buttons go away and come back; the video minds neither.
        middle(0.5, 0.4).tap(); calm()
        shot("bare")
        XCTAssertFalse(play.exists && play.isHittable)
        middle(0.5, 0.4).tap(); calm()
        app.swipeRight(); calm(1.2)
        shot("the-one-before")
        middle(0.5, 0.35).press(forDuration: 0.02, thenDragTo: middle(0.55, 0.75)); calm(1)
        gone(app.buttons["viewer.back"])
    }

    /** The card at the left: by its button and by a finger, and what is chosen on it. */
    func test08_the_card_at_the_left() {
        start()
        calm(2)
        let card = app.buttons["reach.years"], date = app.buttons["date"]
        XCTAssertFalse(card.exists)
        // A finger that goes down the left side scrolls, and brings nothing.
        middle(0.2, 0.3).press(forDuration: 0.02, thenDragTo: middle(0.22, 0.7)); calm()
        XCTAssertFalse(card.exists, "a scroll does not bring it")
        app.buttons["tab.photos"].tap(); calm(1.2)
        // Drawn in, and sent back.
        middle(0.15, 0.5).press(forDuration: 0.02, thenDragTo: middle(0.75, 0.52)); calm(1)
        wait(card, 6, "the card, drawn in")
        shot("card")
        XCTAssertTrue(app.buttons["reach.all"].isSelected)
        XCTAssertGreaterThanOrEqual(card.frame.minX, 10)
        middle(0.6, 0.5).press(forDuration: 0.02, thenDragTo: middle(0.1, 0.5)); calm(1)
        gone(card)
        date.tap(); calm(1)
        wait(card)
        middle(0.85, 0.4).tap(); calm(1)
        gone(card)
        XCTAssertFalse(app.buttons["viewer.back"].exists, "a tap beside it closes it and opens nothing")

        date.tap(); calm(1)
        app.buttons["reach.months"].tap(); calm(1.2)
        gone(card)
        wait(any("stretch"))
        XCTAssertEqual(tiles().count, 0, "what lies behind the months is not read out")
        XCTAssertTrue(app.buttons["tab.albums"].exists, "the bar stays as it is")
        shot("months")
        date.tap(); calm(1); app.buttons["reach.years"].tap(); calm(1.2)
        shot("years")
        let year = app.buttons.matching(identifier: "stretch").allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(year)
        let name = year.map { String($0.label.prefix(4)) } ?? ""
        year?.tap(); calm(1.2)
        shot("months-of-a-year")
        let month = app.buttons.matching(NSPredicate(format: "identifier == 'stretch' AND label CONTAINS %@", name)).allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(month, "a year opens at its own months")
        month?.tap(); calm(1.2)
        shot("photos-of-a-month")
        gone(any("stretch"))
        wait(photo)

        // The filters stay on the card, one or both.
        filter("side.videos")
        shot("videos")
        XCTAssertEqual(photos.count, 3)
        XCTAssertTrue((date.value as? String ?? "").contains("Videos"), "\(date.value ?? "")")
        filter("side.favourites")
        XCTAssertTrue(app.staticTexts["No favourite videos yet"].exists)
        shot("nothing-of-it")
        filter("side.favourites"); filter("side.videos")
        wait(photo)

        app.buttons["tab.search"].tap(); calm()
        wait(app.textFields["find"])
        app.buttons["find.close"].tap(); calm()
        wait(app.buttons["tab.photos"])
        XCTAssertTrue(app.buttons["tab.photos"].isSelected, "search closes to where it was opened")
        // A finger that is drawn along the names takes the light with it, and brings no card.
        app.buttons["tab.photos"].press(forDuration: 0.05, thenDragTo: app.buttons["tab.sharing"], withVelocity: .slow, thenHoldForDuration: 0.1); calm()
        XCTAssertTrue(app.buttons["tab.sharing"].isSelected)
        shot("sharing-by-a-slide")
    }
    /** Opens the card, turns one of its filters, and closes it. */
    func filter(_ id: String) {
        app.buttons["date"].tap(); calm(1)
        app.buttons[id].tap(); calm(0.8)
        middle(0.9, 0.35).tap(); calm(1)
    }

    /** The first photo there is: clear of the buttons, at each size, and it opens. And the other way round. */
    func test09_the_first_photo_and_sort_by() {
        start()
        calm(2)
        func first(_ what: String) {
            for _ in 0 ..< 12 { let was = tiles().map(\.minY).min() ?? 0; app.swipeDown(velocity: .fast); calm(0.6); if tiles().map(\.minY).min() ?? 0 == was { break } }
            let below = max(app.buttons["date"].frame.maxY, app.buttons["account"].frame.maxY)
            guard let t = tiles().min(by: { ($0.minY, $0.minX) < ($1.minY, $1.minX) }) else { return XCTFail("no photo") }
            XCTAssertGreaterThanOrEqual(t.minY, below - 1, what)
            shot("first-\(what)")
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: t.midX, dy: t.minY + 12)).tap()
            wait(app.buttons["viewer.back"], 6, "the first photo opens, \(what)"); calm(0.8)
            app.buttons["viewer.back"].tap(); calm(1)
        }
        first("three")
        for (n, by) in [(1, "Larger"), (3, "Smaller"), (5, "Smaller")] {
            app.buttons["view"].tap(); calm(0.4); app.buttons[by].tap(); calm(1.2)
            if n != 3 { first("\(n)") }
        }
        app.buttons["view"].tap(); calm(0.4); app.buttons["Larger"].tap(); calm(1.2)
        app.buttons["tab.photos"].tap(); calm(1.5)
        let newest = named().max { ($0.1.minY.rounded(), $0.1.minX) < ($1.1.minY.rounded(), $1.1.minX) }?.0
        app.buttons["date"].tap(); calm(1)
        app.buttons["Top"].tap(); calm(1)
        middle(0.9, 0.35).tap(); calm(1)
        shot("newest-at-the-top")
        XCTAssertEqual(named().min { ($0.1.minY.rounded(), $0.1.minX) < ($1.1.minY.rounded(), $1.1.minX) }?.0, newest, "it leads to the newest")
        let top = tiles().map(\.minY).min() ?? 0
        XCTAssertGreaterThanOrEqual(top, app.buttons["date"].frame.maxY - 1, "the newest is the first: \(tiles().prefix(4)) \(app.buttons["date"].frame)")
        app.terminate()
        app.launchArguments = []
        app.launch()
        wait(photo, 30); calm(2)
        XCTAssertGreaterThanOrEqual(tiles().map(\.minY).min() ?? 0, app.buttons["date"].frame.maxY - 1, "and it is so after the next start")
    }

    func test05_picking() {
        start()
        calm(2)
        middle(0.17, 0.4).press(forDuration: 0.7, thenDragTo: middle(0.83, 0.55), withVelocity: .slow, thenHoldForDuration: 0.2); calm()
        wait(any("which"))
        shot("drawn")
        let many = Int(any("which").label.filter(\.isNumber)) ?? 0
        XCTAssertGreaterThan(many, 3, any("which").label)
        any("which").tap(); calm()
        shot("which")
        app.buttons["Nothing"].tap(); calm()
        middle(0.5, 0.5).tap(); calm(0.4)
        any("which").tap(); calm(0.4)
        app.buttons["The whole day"].tap(); calm()
        shot("whole-day")
        middle(0.5, 0.35).press(forDuration: 0.6); calm()
        app.buttons["pick.share"].tap(); calm(1)
        // The phone's own drawer, with nothing of ours before it.
        wait(any("ActivityListView"), 10, "the phone's drawer"); calm(2)
        shot("share")
        XCTAssertFalse(app.staticTexts["Make a PixelRoll link"].exists, "only for what is backed up")
        closeDrawer()
        XCTAssertGreaterThan(Int(any("which").label.filter(\.isNumber)) ?? 0, 1, "what was picked stays picked: \(any("which").label)")
        shot("still-picked")
        app.terminate()

        start()
        calm(1)
        app.buttons["select"].tap(); calm(0.5)
        for x in [0.17, 0.5] { middle(x, 0.45).tap() }
        calm(0.4)
        app.buttons["pick.add"].tap(); calm(1)
        shot("add")
        app.buttons["add.new"].tap()
        let name = app.textFields["add.name"]
        wait(name); name.tap(); name.typeText("Harbour weekend\n"); calm(1.5)
        shot("added")
        app.buttons["tab.albums"].tap(); calm(1.5)
        wait(any("album"))
        shot("in-albums")
    }

    func test06_archive() {
        start()
        calm(1)
        app.buttons["select"].tap(); calm(0.4)
        middle(0.17, 0.5).tap(); middle(0.5, 0.5).tap(); calm(0.4)
        app.buttons["pick.more"].tap(); calm()
        shot("more")
        app.buttons["Archive"].tap(); calm(0.7)
        shot("undo")
        wait(app.buttons["undo"])
        app.buttons["undo"].tap(); calm(0.6)
        shot("undone")
    }

    func test07_delete() {
        start()
        calm(1)
        app.buttons["select"].tap(); calm(0.4)
        middle(0.17, 0.5).tap(); middle(0.5, 0.5).tap(); calm(0.4)
        app.buttons["pick.delete"].tap()
        confirm(["Delete", "Delete Photos", "Delete 2 Photos"]); calm(0.5)
        shot("closed-up")
        wait(any("select"))
    }
}

final class Rest: Flow {
    func test11_albums() {
        start()
        middle(0.5, 0.45).tap(); wait(app.buttons["viewer.heart"]); calm(1)
        if app.buttons["viewer.heart"].label == "Favourite" { app.buttons["viewer.heart"].tap() }
        app.buttons["viewer.back"].tap(); calm(1)
        app.buttons["tab.albums"].tap(); calm(1.5)
        shot("albums")
        wait(app.buttons["memory"])
        app.buttons["memory"].tap(); calm(1.6)
        shot("on-this-day")
        middle(0.8, 0.5).tap(); calm(1)
        shot("next-year")
        app.buttons["Close"].tap(); calm(1)
        any("shelf.Favourites").tap(); calm(1.5)
        shot("favourites")
        wait(photo)
        app.navigationBars.buttons.firstMatch.tap(); calm(1.2)
        app.swipeUp(); calm()
        shot("albums-end")
        app.buttons["tidy"].tap(); calm(1.2)
        shot("tidy")
        let left = any("tidy.left").label
        middle(0.3, 0.5).press(forDuration: 0.05, thenDragTo: middle(0.62, 0.5), withVelocity: .slow, thenHoldForDuration: 0.1); calm()
        XCTAssertNotEqual(any("tidy.left").label, left)
        app.buttons["tidy.delete"].tap(); calm()
        shot("tidied")
    }

    /** The simulator's library has no copies; what it finds is up to its pictures. */
    func test17_cleanup() {
        start()
        app.buttons["tab.albums"].tap(); calm(1.5)
        app.swipeUp(); calm()
        wait(app.buttons["cleanup"])
        shot("albums-end")
        app.buttons["cleanup"].tap()
        wait(any("cleanup.sum"), 60, "what there is to clean up")
        gone(any("cleanup.left"), 90); calm(1.5)
        shot("cleanup")
        let squares = app.buttons.matching(identifier: "square")
        if squares.count > 0 {
            let some = squares.element(boundBy: squares.count - 1)
            if some.isHittable { some.press(forDuration: 0.8); calm(); shot("closer"); if app.buttons["Close"].exists { app.buttons["Close"].tap() } }
        }
        app.buttons["Back"].firstMatch.tap(); calm(1.2)
        wait(app.buttons["cleanup"])
    }

    func test12_search() {
        start()
        calm(3)
        app.buttons["tab.search"].tap(); calm(1.5)
        shot("search")
        let field = app.textFields["find"]
        if !app.keyboards.firstMatch.exists { field.tap(); calm() }
        field.typeText("paris"); calm(1.2)
        wait(any("found"))
        shot("paris")
        field.typeText("xyz"); calm()
        XCTAssertTrue(app.staticTexts["No photos found"].exists)
        shot("nothing")
    }

    /** Wherever one is in the photos, search opens with a field that can be typed in, and closes to the same place. */
    func test15_search_from_everywhere() {
        start()
        calm(3)
        func look(_ from: String) {
            app.buttons["tab.search"].tap(); calm(1)
            let field = app.textFields["find"], keys = app.keyboards.firstMatch
            wait(field, 6, "the field, from \(from)")
            XCTAssertTrue(field.isHittable, "it can be pressed, from \(from)")
            XCTAssertGreaterThan(field.frame.width, 150, "from \(from)")
            XCTAssertTrue(app.frame.contains(field.frame), "all of it is on the screen, from \(from): \(field.frame)")
            if !keys.exists { field.tap(); calm(1) }
            if keys.exists { XCTAssertLessThanOrEqual(field.frame.maxY, keys.frame.minY + 1, "the keyboard does not lie over it, from \(from)") }
            field.typeText("paris"); calm(1.2)
            wait(any("found"), 6, "photos, from \(from)")
            shot("from-\(from)")
            app.buttons["Empty the search"].tap(); calm(0.4)
            app.buttons["find.close"].tap(); calm(1)
        }
        look("newest")
        wait(app.buttons["tab.photos"])
        app.swipeDown(velocity: .fast); calm(1.5)
        calm(1.5)
        look("far-up")
        wait(app.buttons["tab.photos"], 6, "it closes to where it was opened")
        for r in ["months", "years"] {
            app.buttons["date"].tap(); calm(1); app.buttons["reach.\(r)"].tap(); calm(1.2)
            look(r)
            wait(any("stretch"), 6, "the \(r) again")
        }
    }
    func test13_sharing_and_settings() {
        start()
        app.buttons["tab.sharing"].tap(); calm(1)
        shot("sharing")
        app.buttons["Sign in"].tap(); calm(1.2)
        shot("sign-in")
        app.buttons["Use another server"].tap()
        let server = app.textFields["https://"]
        wait(server); server.tap(); calm(0.3)
        server.press(forDuration: 1); if app.menuItems["Select All"].waitForExistence(timeout: 2) { app.menuItems["Select All"].tap() }
        server.typeText("https://nobody.invalid")
        app.textFields["signin.email"].tap(); app.textFields["signin.email"].typeText("somebody@example.com")
        app.buttons["signin.go"].tap()
        wait(app.staticTexts["signin.wrong"], 20)
        XCTAssertEqual(app.staticTexts["signin.wrong"].label, "This needs a connection")
        XCTAssertEqual(app.textFields["signin.email"].value as? String, "somebody@example.com", "what was typed stays")
        shot("needs-a-connection")
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        shot("settings")
        app.buttons["settings.photos"].tap(); calm(1)
        shot("photos")
        app.switches["set.sections"].switches.firstMatch.tap(); calm(0.6)
        // Off until somebody switches it on; then the wall goes into the phone's list, and out of it again.
        let siri = app.switches["set.siri"].switches.firstMatch
        XCTAssertEqual(siri.value as? String, "0")
        siri.tap(); calm(3)
        XCTAssertEqual(siri.value as? String, "1")
        siri.tap(); calm(1)
        XCTAssertEqual(siri.value as? String, "0")
        app.navigationBars.buttons.firstMatch.tap(); calm(0.8)
        app.buttons["settings.close"].tap(); calm(1)
        app.buttons["tab.photos"].tap(); calm(1)
        wait(any("section"))
        shot("sections-on")
        // Holding a day's name picks the day.
        let day = app.descendants(matching: .any).matching(identifier: "section").allElementsBoundByIndex.first { $0.frame.minY > 150 && $0.frame.maxY < 740 }
        XCTAssertNotNil(day)
        day?.press(forDuration: 0.7); calm()
        wait(any("which"))
        shot("a-day-picked")
    }

    /** Every setting has its row, in its place, also for somebody without an account. */
    func test16_all_settings() {
        start()
        app.buttons["account"].tap(); calm(1.2)
        let names = ["Backup", "Free up space", "Storage", "People", "Import", "Photos", "Notifications", "Appearance", "Libraries", "Rules for copies", "AI", "Apps", "Plan", "Workspace", "About"]
        let at = names.map { app.staticTexts[$0].firstMatch }
        for (n, e) in zip(names, at) { XCTAssertTrue(e.exists, n) }
        let y = at.map(\.frame.minY)
        XCTAssertEqual(y, y.sorted(), "in their order")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == 'Sign in first'")).count, 12)
        shot("signed-out")
        at[2].tap(); calm(1)
        wait(app.textFields["signin.email"], 6, "storage leads to signing in")
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        at[7].tap(); calm(1)
        app.buttons["Dark"].tap(); calm(1)
        shot("dark")
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        shot("settings-dark")
        at[7].tap(); calm(1); app.buttons["As the phone"].tap(); calm(1)
        app.navigationBars.buttons.firstMatch.tap(); calm(1)
        at[14].tap(); calm(1)
        shot("about")
    }

    /** Into Locked and Apple's Hidden album, seen there, shut when the app leaves the screen, and out again. */
    func test19_locked() {
        start(["-opened"])
        // The first there is lies above the screen: one that can be seen.
        guard let (name, at) = named().first(where: { $0.1.minY > 200 && $0.1.maxY < 700 }) else { return XCTFail("no photo") }
        let count = photos.matching(NSPredicate(format: "label == %@", name)).count
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.midX, dy: at.midY)).tap(); calm(1)
        let more = app.buttons["viewer.more"]
        wait(more); more.tap(); calm(0.6)
        app.buttons["Move to Locked"].tap(); calm(1)
        let go = app.buttons["lock.go"]
        wait(go, 6, "it asks first")
        XCTAssertEqual(app.switches["lock.hide"].switches.firstMatch.value as? String, "1", "the Photos app too, at first")
        shot("asks")
        go.tap()
        // The Photos app hides nothing without asking.
        let hide = springboard.alerts.buttons["Hide"]
        if hide.waitForExistence(timeout: 12) { shot("question"); hide.tap() }
        calm(4)
        shot("locked")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'The Photos app still shows'")).firstMatch.exists)
        if app.buttons["viewer.back"].isHittable { app.buttons["viewer.back"].tap(); calm(1) }
        XCTAssertLessThan(photos.matching(NSPredicate(format: "label == %@", name)).count, max(count, 1), "it left the wall")
        app.buttons["tab.albums"].tap(); calm(1)
        func open() {
            let row = app.staticTexts["Locked"].firstMatch
            for _ in 0 ..< 6 where !row.isHittable { app.swipeUp(); calm(0.6) }
            row.tap(); calm(1.5)
        }
        open()
        wait(photo, 8, "it is in Locked, also after the library was read again")
        XCTAssertEqual(photos.count, 1)
        photo.tap(); calm(1.5)
        shot("in-locked")
        XCUIDevice.shared.press(.home); sleep(2)
        app.activate(); calm(1.5)
        shot("shut")
        XCTAssertFalse(app.buttons["viewer.more"].isHittable, "it shuts when the app leaves the screen")
        XCTAssertFalse(photo.exists && photo.isHittable)
        open()
        wait(photo, 8); photo.tap(); calm(1)
        more.tap(); calm(0.6)
        app.buttons["Take out of Locked"].tap(); calm(2)
        shot("out")
    }

    func test14_editor() {
        start()
        calm(1)
        middle(0.17, 0.45).tap(); wait(app.buttons["viewer.edit"]); calm(1)
        app.buttons["viewer.edit"].tap(); wait(app.buttons["editor.done"]); calm(2)
        shot("edit")
        let ruler = any("ruler")
        ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)).press(forDuration: 0.05, thenDragTo: ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.5))); calm()
        app.buttons["dial.Warmth"].tap(); calm(0.3)
        ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)).press(forDuration: 0.05, thenDragTo: ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))); calm()
        shot("light")
        XCTAssertFalse(app.buttons["dial.Shadows"].exists)
        app.buttons["editor.more"].tap(); calm()
        XCTAssertTrue(app.buttons["dial.Highlights"].exists)
        // Twice on the same one sets it back.
        XCTAssertNotEqual(app.buttons["dial.Warmth"].value as? String, "")
        calm(1.5)
        XCTAssertTrue(app.frame.contains(app.buttons["dial.Warmth"].frame), "the one that is being turned stays in sight")
        app.buttons["dial.Warmth"].doubleTap(); calm()
        XCTAssertEqual(app.buttons["dial.Warmth"].value as? String, "")
        for _ in 0 ..< 4 where app.buttons["editor.auto"].frame.minX < 0 { let y = app.buttons["dial.Warmth"].frame.midY; app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 100, dy: y)).press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 340, dy: y))); calm() }
        app.buttons["editor.auto"].tap(); calm()
        shot("auto")
        app.buttons["tool.Looks"].tap(); calm(1)
        app.buttons["look.Late sun"].tap(); calm()
        ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).press(forDuration: 0.05, thenDragTo: ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))); calm()
        shot("looks")
        app.buttons["tool.Crop"].tap(); calm()
        app.buttons["crop.Square"].tap(); calm()
        ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))); calm()
        shot("crop")
        app.buttons["crop.Rotate"].tap(); calm(1); app.buttons["crop.Flip"].tap(); calm(1)
        shot("turned")
        // A corner is drawn inwards, and it stays a square.
        let part = any("editor.part")
        part.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width / 2, dy: 260)).press(forDuration: 0.05, thenDragTo: part.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width / 2 + 30, dy: 290))); calm()
        shot("moved")
        app.buttons["editor.done"].tap()
        // Apple asks on some phones, and not on others that gave the whole library.
        let ask = springboard.alerts.buttons["Modify"]
        if ask.waitForExistence(timeout: 4) { shot("question"); ask.tap() }
        wait(app.buttons["viewer.back"], 15); calm(3)
        shot("saved")
        for _ in 0 ..< 20 where abs(any("page").frame.width - any("page").frame.height) > 2 { calm(1) }
        let f = any("page").frame
        XCTAssertEqual(f.width, f.height, accuracy: 2, "the square is what the wall and the viewer have now")
        app.buttons["viewer.edit"].tap(); wait(app.buttons["editor.done"], 15); calm(3)
        shot("again")
        XCTAssertTrue(app.buttons["Undo all"].exists, "what was done can be changed later")
        app.buttons["editor.cancel"].tap(); calm(1.5)
        // Onto two others, and off both again.
        app.buttons["viewer.more"].tap(); calm(0.6); app.buttons["Copy edits"].tap(); calm(2)
        app.buttons["viewer.back"].tap(); calm(1)
        app.buttons["select"].tap(); calm(0.5)
        middle(0.5, 0.45).tap(); middle(0.83, 0.45).tap(); calm()
        app.buttons["pick.more"].tap(); calm(0.6)
        XCTAssertTrue(app.buttons["Paste edits and crop"].exists)
        app.buttons["Paste edits"].tap()
        through(["Modify"], to: app.staticTexts["2 edited"], 30, "both are edited")
        app.buttons["Undo"].firstMatch.tap()
        shot("pasted")
        if ask.waitForExistence(timeout: 6) { ask.tap() }
        calm(2)
        shot("taken-back")
    }
}

/** The main screens, on a phone that scripts/simulator.sh has turned dark. */
final class Dark: Screens {
    func test21_dark() { round([]) }
}
class Screens: Flow {
    func round(_ args: [String]) {
        start(args)
        calm(2.5)
        shot("wall")
        app.buttons["view"].tap(); calm(); shot("menu"); app.buttons["Sections by date"].tap(); calm(1.2); shot("sections")
        app.buttons["select"].tap(); calm(0.5); middle(0.5, 0.45).tap(); middle(0.17, 0.45).tap(); calm(); shot("picked")
        app.buttons["pick.share"].tap(); wait(any("ActivityListView"), 20, "the phone's own drawer"); calm(); shot("share"); closeDrawer()
        if any("done").exists { any("done").tap(); calm(1) }
        // The photo nearest the middle: a day's name can be there too.
        let mid = CGPoint(x: app.frame.midX, y: app.frame.height * 0.45)
        guard let t = tiles().min(by: { hypot($0.midX - mid.x, $0.midY - mid.y) < hypot($1.midX - mid.x, $1.midY - mid.y) }) else { return XCTFail("no photo") }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: t.midX, dy: t.midY)).tap()
        wait(app.buttons["viewer.info"]); calm(1.2); shot("photo")
        app.buttons["viewer.info"].tap(); calm(1.2); shot("details")
        middle(0.5, 0.2).tap(); calm(1); app.buttons["viewer.back"].tap(); calm(1.2)
        for t in ["Albums", "Sharing", "Search"] { app.buttons["tab.\(t.lowercased())"].tap(); calm(1.5); shot(t.lowercased()) }
        app.terminate()
        start(args)
        app.buttons["account"].tap(); calm(1.2); shot("settings")
        app.buttons["settings.photos"].tap(); calm(1); shot("settings-photos")
    }
}
/** On a phone that wants less movement (scripts/simulator.sh sets it): the same things happen, without the flying. */
final class Still: Flow {
    func test24_less_movement() {
        start()
        XCTAssertTrue(UIAccessibility.isReduceMotionEnabled, "the phone was not told")
        calm(1)
        middle(0.5, 0.45).tap(); wait(app.buttons["viewer.back"]); calm(0.6)
        shot("photo")
        app.swipeLeft(); calm(0.6)
        middle(0.5, 0.4).press(forDuration: 0.02, thenDragTo: middle(0.55, 0.75)); calm(0.8)
        gone(app.buttons["viewer.back"])
        app.buttons["view"].tap(); calm(0.4); app.buttons["Sections by date"].tap(); calm(0.8)
        shot("sections")
        app.buttons["view"].tap(); calm(0.4); app.buttons["Smaller"].tap(); calm(0.8)
        XCTAssertEqual(across(), 5)
        pinch(2.4)
        XCTAssertEqual(across(), 3)
        shot("pinched")
    }
}

/** With the largest text, and by ear. */
final class Looks: Screens {
    func test22_largest_text() { round(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]) }

    /** Apple's own check for people who listen, or need larger things to press. */
    func test23_audit() throws {
        start()
        calm(2)
        var said = [String]()
        func check(_ page: String) throws {
            // Apple's own keyboard, whose suggestions say nothing while there are none, and what lies under it.
            let keys = app.keyboards.firstMatch, words = app.otherElements["Typing Predictions"]
            let under = min(keys.exists ? keys.frame.minY : .infinity, words.exists ? words.frame.minY : .infinity)
            try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .contrast, .textClipped, .trait]) { i in if let e = i.element, e.frame.minY >= under - 1 { return true }; said.append("\(page): \(i.compactDescription) \(i.element?.label ?? "") \(i.element?.identifier ?? "")"); return true }
        }
        try check("Photos")
        middle(0.5, 0.45).tap(); wait(app.buttons["viewer.back"]); calm(1); try check("Photo"); app.buttons["viewer.back"].tap(); calm(1)
        for t in ["Albums", "Sharing", "Search"] { app.buttons["tab.\(t.lowercased())"].tap(); calm(1.2); try check(t) }
        let dir = ProcessInfo.processInfo.environment["SHOTS"] ?? "/tmp/shots"
        try said.joined(separator: "\n").write(toFile: dir + "/audit.txt", atomically: true, encoding: .utf8)
        XCTAssertTrue(said.filter { $0.contains("description") }.isEmpty, said.joined(separator: " | "))
    }
}

/** With more than five hundred photos: the small sizes (simulator.sh adds them before this). */
final class Many: Flow {
    func test41_zoomed_out() {
        start()
        calm(6)
        for (n, by) in [(5, 0.55), (9, 0.5)] { pinch(by); calm(1); XCTAssertEqual(across(), n); shot("\(n)-across") }
        // A test puts both fingers on one photo, and the next ones are too small for that.
        step("Smaller")
        XCTAssertEqual(across(), 15)
        shot("15-across")
        app.buttons["view"].tap(); calm(0.4)
        XCTAssertFalse(app.buttons["Smaller"].isEnabled, "there is nothing smaller")
        middle(0.5, 0.75).tap(); calm(0.6)
        XCTAssertGreaterThanOrEqual(tiles().map(\.maxY).max() ?? 0, app.frame.maxY - 1, "they go on to the edge")
        // From edge to edge and from the top to the bottom, and nothing between them.
        let all = tiles(), rows = Dictionary(grouping: all) { Int($0.minY.rounded()) }.filter { $0.key > 0 && $0.key < 840 }
        XCTAssertGreaterThan(rows.count, 28)
        for (y, row) in rows {
            let r = row.sorted { $0.minX < $1.minX }
            XCTAssertEqual(r.count, 15, "at \(y)")
            XCTAssertEqual(r[0].minX, 0, accuracy: 0.4)
            for (a, b) in zip(r, r.dropFirst()) { XCTAssertEqual(a.maxX, b.minX, accuracy: 0.4) }
        }
        app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); calm(2)
        shot("further-up")
        XCTAssertGreaterThanOrEqual(tiles().map(\.minY).min() ?? 0, app.buttons["date"].frame.maxY - 1, "the first is clear of the buttons at this size too")
        middle(0.5, 0.4).tap(); wait(app.buttons["viewer.back"]); calm(0.8)
        shot("photo")
        app.buttons["viewer.back"].tap(); calm(1)
        app.buttons["view"].tap(); calm(0.4); app.buttons["Sections by date"].tap(); calm(1.2)
        shot("years")
        app.buttons["view"].tap(); calm(0.4); app.buttons["Sections by date"].tap(); calm(1.2)
        step("Larger")
        XCTAssertEqual(across(), 9)
        step("Larger")
        for (n, by) in [(5, 1), (3, 1.8)] { if by > 1 { pinch(by); calm(1) }; XCTAssertEqual(across(), n) }
        shot("three-again")
    }
    private func step(_ to: String) { app.buttons["view"].tap(); calm(0.4); app.buttons[to].tap(); calm(1.2) }
    /** Every frame of zooming out and in. */
    func test42_frames() {
        start(["-frames"])
        calm(5)
        for _ in 0 ..< 2 { pinch(0.55); pinch(0.5); step("Smaller"); app.swipeDown(velocity: .fast); app.swipeUp(velocity: .fast); step("Larger"); step("Larger"); pinch(1.8) }
        calm(1)
        let said = any("frames").label, dir = ProcessInfo.processInfo.environment["SHOTS"] ?? "/tmp/shots"
        try? said.write(toFile: dir + "/zoom.txt", atomically: true, encoding: .utf8)
        XCTAssertFalse(said.isEmpty)
    }
}

/** What can be measured on a simulator, which is not a phone. */
final class Measures: Flow {
    func test31_cold_start() {
        start()
        app.terminate()
        app.launchArguments = []
        let o = XCTMeasureOptions(); o.iterationCount = 5
        measure(metrics: [XCTApplicationLaunchMetric(waitUntilResponsive: true)], options: o) { app.launch() }
    }
    func test32_scroll() {
        start(["-frames"])
        calm(3)
        let o = XCTMeasureOptions(); o.iterationCount = 5
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: o) { app.swipeDown(velocity: .fast); app.swipeUp(velocity: .fast) }
        for _ in 0 ..< 3 { app.pinch(withScale: 0.4, velocity: -2); app.pinch(withScale: 2.6, velocity: 2) }
        calm(1.5)
        var said = ["the first time: " + any("frames").label]
        // With a library that is in the database already.
        for _ in 0 ..< 3 { app.terminate(); app.launchArguments = ["-frames"]; app.launch(); wait(photo, 20); wait(any("frames"), 10); said.append("again: " + any("frames").label) }
        let dir = ProcessInfo.processInfo.environment["SHOTS"] ?? "/tmp/shots"
        try? said.joined(separator: "\n").write(toFile: dir + "/frames.txt", atomically: true, encoding: .utf8)
    }
}
