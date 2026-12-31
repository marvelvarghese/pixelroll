import CryptoKit
import XCTest
@testable import Engine

/** A server that is a function. Of a hundred requests so many can be cut, half of them after they took effect. */
final class Fake: Net, @unchecked Sendable {
    var cuts = 0
    var log = [(String, String?)]()
    private let lock = NSLock()
    private let answer: (URLRequest, Data) -> (Int, String, [String: String])
    init(_ answer: @escaping (URLRequest, Data) -> (Int, String, [String: String])) { self.answer = answer }
    func send(_ r: URLRequest, _ body: Data?) async throws -> (Data, HTTPURLResponse) {
        try await Task.sleep(for: .microseconds(50))
        return try lock.withLock {
            log.append(("\(r.httpMethod!) \(r.url!.absoluteString)", r.value(forHTTPHeaderField: "authorization")))
            let cut = Int.random(in: 0 ..< 100) < cuts
            if cut && Bool.random() { throw NoNetwork() }
            let (status, text, headers) = answer(r, body ?? Data())
            if cut { throw NoNetwork() }
            return (Data(text.utf8), HTTPURLResponse(url: r.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
        }
    }
}
private func ok(_ data: String) -> (Int, String, [String: String]) { (200, "{\"data\":\(data)}", [:]) }
private func no(_ status: Int, _ code: String) -> (Int, String, [String: String]) { (status, "{\"error\":{\"code\":\"\(code)\",\"message\":\"\(code)\"}}", [:]) }
private func object(_ d: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:] }

final class SessionTests: XCTestCase {
    /** Renewal as identity-worker does it: the token known and the one sent last are good, any other of the phone's ends it. */
    final class Server: @unchecked Sendable {
        var known = "r0", next: String?, ended = false, good = "t0", lose = false, renewals = 0
        lazy var net = Fake { [unowned self] r, body in
            if r.url!.path.hasSuffix("devices:renew") {
                XCTAssertNil(r.value(forHTTPHeaderField: "authorization"))
                let t = object(body)["renewalToken"] as! String
                if t != known && t != next { ended = true }
                if ended { return no(401, "unauthenticated") }
                renewals += 1
                known = t; next = "r\(renewals)"; good = "t\(renewals)"
                if lose { lose = false; return no(503, "lost") }
                return ok("{\"token\":\"t\(renewals)\",\"renewalToken\":\"r\(renewals)\",\"deviceId\":\"dev\"}")
            }
            if ended || r.value(forHTTPHeaderField: "authorization") != "Bearer \(good)" { return no(401, "unauthenticated") }
            return ok("{\"organizations\":[]}")
        }
    }
    final class Box: Keep, @unchecked Sendable {
        var held: Held?
        private let lock = NSLock()
        init(_ h: Held?) { held = h }
        func read() -> Held? { lock.withLock { held } }
        func swap(_ old: Held, _ new: Held) -> Bool { lock.withLock { if held == old { held = new; return true }; return false } }
    }
    final class Clock: @unchecked Sendable { var now = 0.0 }
    private let server = Server(), clock = Clock()
    private var box = Box(Held(token: "t0", renewal: "r0", device: "dev", renewAt: 1000))
    private func api() -> Api { let c = clock; return Api("https://p.test", net: server.net, tokens: Session("https://p.test", net: server.net, keep: box, now: { c.now })!)! }

    func testAsksForNothingWhileTheSessionIsGood() async throws { _ = try await api().organizations(); XCTAssertEqual(server.renewals, 0) }
    func testManyRequestsAtOnceRenewOnce() async throws {
        clock.now = 1000
        let a = api()
        try await withThrowingTaskGroup(of: Void.self) { g in for _ in 0 ..< 30 { g.addTask { _ = try await a.organizations() } }; try await g.waitForAll() }
        XCTAssertEqual(server.renewals, 1); XCTAssertEqual(box.held?.renewal, "r1"); XCTAssertFalse(server.ended)
    }
    func testARefusedSessionIsRenewedAndTheRequestGoesAgain() async throws { server.good = "gone"; _ = try await api().organizations(); XCTAssertEqual(server.renewals, 1) }
    func testAnAnswerThatIsLostDoesNoHarm() async throws {
        server.good = "gone"; server.lose = true
        let a = api()
        do { _ = try await a.organizations(); XCTFail("the renewal was lost") } catch {}
        XCTAssertEqual(box.held?.renewal, "r0")
        _ = try await a.organizations()
        XCTAssertFalse(server.ended)
    }
    func testAPhoneThatWasEndedIsToldSoAndAsksOnce() async throws {
        server.ended = true
        let a = api()
        for _ in 0 ..< 3 { do { _ = try await a.organizations(); XCTFail("it was ended") } catch let e as ApiError { XCTAssertTrue(e.signedOut) } }
        XCTAssertNil(box.held?.renewal); XCTAssertEqual(server.net.log.filter { $0.0.hasSuffix(":renew") }.count, 1)
    }
    func testSigningOutMeanwhileStaysSignedOut() async throws { box.held = nil; let s = Session("https://p.test", net: server.net, keep: box)!; let t = try await s.token(refused: "t0"); XCTAssertNil(t) }
    func testOnlyHttps() {
        for bad in ["http://p.test", "p.test", "https://", "https://a@p.test", "https://p.test/x", "ftp://p.test"] { XCTAssertNil(Api(bad, net: server.net, tokens: Fixed(nil)), bad) }
        XCTAssertEqual(Api(" https://p.test/ ", net: server.net, tokens: Fixed(nil))?.base, "https://p.test")
        XCTAssertNotNil(Api("http://localhost:8787", net: server.net, tokens: Fixed(nil)))
    }
}

/** The upload routes as packages/contracts describes them, and a bucket, which can both be made to fail. */
final class Uploads: @unchecked Sendable {
    let partBytes: Int, direct: Bool
    var parts = [Int: Data](), size = 0, state = "none", stored: Data?, has: String?, bucketStatus = 200, loseOnce = false, says: String?, short = 0, uploads = 0, wrote = 0
    var bucket: [String?] = []
    init(partBytes: Int = 8192, direct: Bool = true) { self.partBytes = partBytes; self.direct = direct }
    private func held() -> Int { var n = 0; while parts[n + 1] != nil { n += 1 }; return min(size, n * partBytes) }
    private func one() -> String { ast("ast_1", sha1: says).replacingOccurrences(of: "\"sizeBytes\":5", with: "\"sizeBytes\":\(size)") }
    private func upload() -> String {
        let have = parts.keys.sorted().map(String.init).joined(separator: ",")
        return "{\"id\":\"ups_1\",\"state\":\"\(state)\",\"sizeBytes\":\(size),\"partBytes\":\(partBytes),\"receivedBytes\":\(held()),\"parts\":\(direct ? "[\(have)]" : "null"),\"direct\":\(direct),\"sendBytes\":\(partBytes * 2),\"error\":\(state == "failed" ? "{\"code\":\"upload_lost\",\"message\":\"gone\"}" : "null"),\"asset\":\(state == "done" ? one() : "null"),\"duplicate\":false}"
    }
    lazy var net = Fake { [unowned self] r, body in
        let p = r.url!.path
        if r.url!.host == "bucket.test" {
            bucket.append(r.value(forHTTPHeaderField: "authorization"))
            if bucketStatus != 200 { return (bucketStatus, "", [:]) }
            parts[Int(r.url!.lastPathComponent)!] = body; wrote += body.count
            return (200, "", [:])
        }
        if p.hasSuffix("/uploads") {
            let o = object(body)
            if let has, o["checksum"] as? String == has { return ok("{\"duplicate\":true,\"asset\":\(one())}") }
            if state != "open" { uploads += 1; state = "open"; parts = [:]; size = o["sizeBytes"] as! Int }
            return ok("{\"duplicate\":false,\"upload\":\(upload())}")
        }
        if p.hasSuffix("/links") {
            if loseOnce && !parts.isEmpty { loseOnce = false; state = "failed"; return no(409, "upload_lost") }
            return ok("{\"kind\":\"parts\",\"expiresAt\":1,\"parts\":[\((object(body)["parts"] as! [Int]).map { "{\"n\":\($0),\"url\":\"https://bucket.test/part/\($0)\"}" }.joined(separator: ","))]}")
        }
        if p.hasSuffix("/content") {
            let offset = Int(URLComponents(url: r.url!, resolvingAgainstBaseURL: false)!.queryItems![0].value!)!
            if offset != held() { return no(409, "upload_offset_mismatch") }
            var at = 0, n = offset / partBytes
            while at < body.count { n += 1; parts[n] = body.subdata(in: at ..< min(at + partBytes, body.count)); at += partBytes }
            return ok(upload())
        }
        if p.hasSuffix(":complete") {
            if state == "open" {
                if held() < size { return no(409, "upload_incomplete") }
                stored = parts.keys.sorted().reduce(Data()) { $0 + parts[$1]! }
                if object(body)["checksum"] as? String != sum(stored!) { return no(422, "checksum_mismatch") }
                state = "checking"
            }
            return ok(upload())
        }
        if p.hasSuffix("/uploads/ups_1") { defer { if state == "checking" { state = "done" } }; return ok(upload()) }
        if p.hasSuffix("/assets") { size = body.count - short; stored = body; return ok("{\"asset\":\(one()),\"duplicate\":false}") }
        return no(404, "not_found")
    }
}
private func sum(_ d: Data) -> String { Insecure.SHA1.hash(data: d).map { String(format: "%02x", $0) }.joined() }
private struct Bytes: FileSource {
    let all: Data
    init(_ n: Int) { all = Data((0 ..< n).map { _ in UInt8.random(in: 0 ... 255) }) }
    let name = "Beach è.mp4", type = "video/mp4", taken = Date(timeIntervalSince1970: 1_800_000_000), folder: String? = nil, deviceAssetId = "42/L0/001"
    var size: Int64 { Int64(all.count) }
    func read(_ from: Int64, _ to: Int64) throws -> Data { all.subdata(in: Int(from) ..< min(all.count, Int(to))) }
}

final class UploaderTests: XCTestCase {
    private func uploader(_ s: Uploads) -> Uploader { Uploader(Api("https://p.test", net: s.net, tokens: Fixed("secret-session"))!, org: "org", library: "lib", device: "phone", small: 1000, pause: { _ in }) }

    func testASmallFileGoesInOneRequest() async throws {
        let s = Uploads(), f = Bytes(900)
        let a = try await uploader(s).send(f, sha1: sha1(f))
        XCTAssertEqual(a.asset.id, "ast_1"); XCTAssertEqual(s.stored, f.all); XCTAssertEqual(s.uploads, 0)
    }
    func testAnotherFileIsNotTakenForSent() async throws {
        for change in [{ $0.short = 1 }, { $0.says = String(repeating: "0", count: 40) }] as [(Uploads) -> Void] {
            let s = Uploads(), f = Bytes(900)
            change(s)
            do { _ = try await uploader(s).send(f, sha1: sha1(f)); XCTFail("it is another file") } catch let e as UploadEnded { XCTAssertEqual(e.code, "other_file") }
        }
    }
    func testALargeFileGoesToTheStorageItselfWithoutTheSession() async throws {
        let s = Uploads(), f = Bytes(100_000)
        final class Seen: @unchecked Sendable { var all = [Int64]() }
        let seen = Seen()
        _ = try await uploader(s).send(f, sha1: sha1(f)) { seen.all.append($0) }
        XCTAssertEqual(s.stored, f.all); XCTAssertEqual(s.bucket.count, 13); XCTAssertTrue(s.bucket.allSatisfy { $0 == nil })
        XCTAssertEqual(seen.all.last, 100_000); XCTAssertEqual(seen.all, seen.all.sorted())
    }
    func testThroughPixelRollWhereTheStorageNeedsItsKey() async throws {
        let s = Uploads(direct: false), f = Bytes(100_001)
        _ = try await uploader(s).send(f, sha1: sha1(f))
        XCTAssertEqual(s.stored, f.all); XCTAssertTrue(s.bucket.isEmpty)
    }
    func testAStorageThatRefusesUsIsGoneRound() async throws {
        let s = Uploads(), f = Bytes(50_000)
        s.bucketStatus = 403
        _ = try await uploader(s).send(f, sha1: sha1(f))
        XCTAssertEqual(s.stored, f.all)
    }
    func testAFileThatIsThereIsNotSent() async throws {
        let s = Uploads(), f = Bytes(50_000)
        s.has = try sha1(f)
        let r = try await uploader(s).send(f, sha1: sha1(f))
        XCTAssertTrue(r.duplicate); XCTAssertEqual(s.wrote, 0)
    }
    func testHalfAnUploadThatIsLostIsSentAnewOnce() async throws {
        let s = Uploads(), f = Bytes(100_000)
        s.loseOnce = true
        _ = try await uploader(s).send(f, sha1: sha1(f))
        XCTAssertEqual(s.stored, f.all); XCTAssertEqual(s.uploads, 2)
    }
    func testABadLineLosesNothing() async throws {
        var arrived = 0
        for _ in 0 ..< 12 {
            let s = Uploads(), f = Bytes(120_000)
            s.net.cuts = 20
            // Stopped and called again, it goes on where it was.
            for _ in 0 ..< 20 { if let _ = try? await uploader(s).send(f, sha1: sha1(f)) { arrived += 1; break } }
            XCTAssertEqual(s.stored, f.all); XCTAssertLessThan(s.wrote, 120_000 * 3)
        }
        XCTAssertEqual(arrived, 12)
    }
}

final class SyncTests: StoreCase {
    /** A library, as the photos worker answers for it. */
    final class Lib: @unchecked Sendable {
        var assets = [ast("ast_1", "2026-01-01T00:00:00Z"), ast("ast_2", "2026-02-01T00:00:00Z")], feed = [String](), told = [(String, [String: Any])](), asked = 0, about = [String: String](), offline = false, refuse = false
        lazy var net = Fake { [unowned self] r, body in
            let p = r.url!.path, o = object(body)
            if offline { return no(503, "unavailable") }
            if p.hasSuffix("/changes") {
                let since = URLComponents(url: r.url!, resolvingAgainstBaseURL: false)!.queryItems![0].value!
                if since == "now" { return ok("{\"changes\":[],\"cursor\":\"\(feed.count)\"}") }
                return ok("{\"changes\":[\(feed.dropFirst(Int(since)!).joined(separator: ","))],\"cursor\":\"\(feed.count)\",\"more\":false}")
            }
            if p.hasSuffix("/tenants") { return ok("{\"libraries\":[{\"id\":\"lib_1\",\"name\":\"Mine\",\"role\":\"owner\"}]}") }
            if p.hasSuffix("/search") {
                if o["visibility"] as? String == "locked" { return (200, "{\"data\":[\(ast("ast_l", vis: "locked"))],\"meta\":{\"cursor\":null}}", [:]) }
                if o["visibility"] as? String != "timeline" { return (200, "{\"data\":[],\"meta\":{\"cursor\":null}}", [:]) }
                let at = Int(o["cursor"] as? String ?? "0")!
                return (200, "{\"data\":[\(assets[at]),{\"id\":\"what is this\"}],\"meta\":{\"cursor\":\(at + 1 < assets.count ? "\"\(at + 1)\"" : "null")}}", [:])
            }
            if p.hasSuffix("/albums") { return ok("[{\"id\":\"alb_1\",\"ownerId\":\"u\",\"name\":\"Harbour\",\"role\":\"owner\",\"shared\":true}]") }
            if p.hasSuffix("/alb_1/assets") { return (200, "{\"data\":[\(assets[0])]}", [:]) }
            if p.contains("/assets:") {
                if refuse { return no(422, "validation_failed") }
                if p.hasSuffix(":view") { asked += 1; return ok("{\"assets\":{\((o["assetIds"] as! [String]).compactMap { id in about[id].map { "\"\(id)\":\($0)" } }.joined(separator: ","))}}") }
                told.append((String(p.split(separator: ":").last!), o))
                return ok(p.hasSuffix("update") ? "{\"assets\":[],\"refused\":[]}" : "{\"changed\":[],\"refused\":[]}")
            }
            return no(404, "not_found")
        }
    }
    private let lib = Lib()
    private func sync() -> Sync { Sync(Api("https://p.test", net: lib.net, tokens: Fixed("t"))!, org: "org", store: store) }

    func testReadsTheLibraryAndFollowsIt() async throws {
        try await sync().run()
        XCTAssertEqual(store.wall().map(\.id), ["ast_1", "ast_2"]); XCTAssertEqual(store.photos(album: "alb_1").map(\.id), ["ast_1"])
        lib.feed = ["{\"kind\":\"asset\",\"id\":\"ast_1\",\"op\":\"delete\"}", "{\"kind\":\"asset\",\"id\":\"ast_3\",\"op\":\"upsert\",\"asset\":\(ast("ast_3", "2026-03-01T00:00:00Z"))}", "{\"kind\":\"tag\",\"id\":\"t\",\"op\":\"delete\"}"]
        try await sync().run()
        XCTAssertEqual(store.wall().map(\.id), ["ast_2", "ast_3"])
    }
    func testWhatIsOnlyThereIsFoundByPlaceAndCamera() async throws {
        lib.about = ["ast_1": "{\"id\":\"ast_1\",\"place\":{\"city\":\"Paris\",\"state\":null,\"country\":\"FR\"},\"exif\":{\"make\":\"FUJIFILM\",\"model\":\"X100V\",\"lensModel\":\"Fujinon 23mm\",\"fNumber\":2,\"exposureTime\":\"1/250\",\"iso\":160,\"projectionType\":\"cubestrip\"}}"]
        // A library that was read by the version before this one: its photos are there, and nobody has asked about them.
        try await sync().run()
        func ids(_ s: String) -> [String] { store.find(s).map(\.id) }
        for w in ["paris", "france", "x100v", "fujifilm", "fujinon", "panorama"] { XCTAssertEqual(ids(w), ["ast_1"], w) }
        XCTAssertEqual(store.wall().first?.place, "Paris")
        XCTAssertEqual(store.places(), [Found(name: "Paris", count: 1, cover: "ast_1")]); XCTAssertEqual(store.cameras().map(\.name), ["Fujifilm X100V"])
        let d = store.details("ast_1")
        XCTAssertEqual(d?.camera, "Fujifilm X100V"); XCTAssertEqual(d?.lens, "f/2, 1/250 s, ISO 160"); XCTAssertEqual(d?.place, "Paris France")
        XCTAssertEqual(store.wall(.locked).map(\.id), ["ast_l"], "the locked ones are read too, for their folder")
        XCTAssertEqual(lib.asked, 1)
        try await sync().run()
        XCTAssertEqual(lib.asked, 1, "nothing is asked twice, also what the server says nothing of")
        // Somebody corrects the place on the website.
        lib.about["ast_1"] = "{\"place\":{\"city\":\"Lyon\",\"country\":\"FR\"},\"exif\":null}"
        lib.feed = ["{\"kind\":\"asset\",\"id\":\"ast_1\",\"op\":\"upsert\",\"asset\":\(lib.assets[0])}"]
        try await sync().run()
        XCTAssertEqual(ids("paris"), []); XCTAssertEqual(ids("lyon"), ["ast_1"])
        store.belong(to: "somebody else")
        XCTAssertEqual(ids("lyon"), []); XCTAssertEqual(store.places(), [])
    }
    func testWhatWasDoneWithoutANetworkIsToldInOrder() async throws {
        try await sync().run()
        lib.offline = true
        store.favourite(["ast_1"], true); store.show(["ast_2"], .archive); store.describe("ast_1", "Boats"); store.trash(["ast_1"])
        do { try await sync().run(); XCTFail("there is no network") } catch {}
        XCTAssertEqual(store.waiting().count, 4); XCTAssertTrue(store.wall().isEmpty)
        lib.offline = false
        try await sync().run()
        XCTAssertEqual(lib.told.map(\.0), ["update", "update", "update", "trash"])
        XCTAssertEqual(lib.told[0].1["favourite"] as? Bool, true); XCTAssertEqual(lib.told[1].1["visibility"] as? String, "archive"); XCTAssertEqual(lib.told[2].1["description"] as? String, "Boats")
        XCTAssertTrue(store.waiting().isEmpty)
    }
    func testWhatTheServerRefusesForGoodDoesNotHoldUpTheRest() async throws {
        try await sync().run()
        store.favourite(["ast_1"], true)
        lib.refuse = true
        try await sync().run()
        XCTAssertTrue(store.waiting().isEmpty)
    }
}

final class SettingsTests: XCTestCase {
    func testWhatIsSetAboutOneself() async throws {
        let net = Fake { r, body in
            switch (r.httpMethod!, r.url!.path) {
            case ("PATCH", "/v1/auth/profile"): return ok("{\"user\":{\"id\":\"usr_1\",\"email\":\"a@example.com\",\"displayName\":\"\(object(body)["displayName"] as! String)\"}}")
            case ("GET", "/v1/auth/profile"): return ok("{\"user\":{\"id\":\"usr_1\",\"email\":\"a@example.com\"}}")
            case ("GET", "/v1/notifications/preferences"): return ok("{\"preferences\":[{\"channel\":\"email\",\"categories\":{\"billing\":false,\"support\":null}}]}")
            case ("PUT", "/v1/notifications/preferences"):
                let b = object(body), c = b["categories"] as! [String: Bool]
                XCTAssertEqual(b["subjectId"] as? String, "usr_1"); XCTAssertEqual(b["orgId"] as? String, "org_1"); XCTAssertEqual(b["channel"] as? String, "email")
                XCTAssertEqual(c, ["security": true, "invitation": true, "billing": false, "product": false, "support": true])
                return ok("{}")
            default: return ok("{\"customer\":null,\"plan\":\(r.url!.path.contains("org_2") ? "null" : "{\"id\":\"p\",\"code\":\"pro\",\"name\":\"Pro\"}"),\"entitlements\":[]}")
            }
        }
        let api = Api("https://p.test", net: net, tokens: Fixed("t"))!
        let name = try await api.rename("Asha").displayName
        XCTAssertEqual(name, "Asha")
        var l = try await api.letters("org_1")
        XCTAssertFalse(l.billing); XCTAssertTrue(l.support && l.security && l.product && l.invitation, "what was never chosen is on")
        l.product = false
        try await api.letters("org_1", l)
        let one = try await api.plan("org_1").name, none = try await api.plan("org_2").name
        XCTAssertEqual(one, "Pro"); XCTAssertNil(none)
        XCTAssertEqual(net.log.filter { $0.0.hasPrefix("PUT") }.count, 1)
    }
}
