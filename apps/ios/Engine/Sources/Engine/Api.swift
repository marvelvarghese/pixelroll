import Foundation

/** What PixelRoll refused, by its own code. */
public struct ApiError: Error, Equatable {
    public let status: Int
    public let code: String
    public let message: String
    /** Trying again can help. What is refused for good is for the person to hear. */
    public var passing: Bool {
        status == 429 || status == 408 || status >= 500 || ["upload_incomplete", "upload_offset_mismatch", "upload_superseded", "provider_rate_limited", "connection_tripped"].contains(code)
    }
    public var signedOut: Bool { status == 401 }
}
/** The request did not get there, or its answer not back. */
public struct NoNetwork: Error { public init() {} }

/** One request and its answer. The app's goes out by URLSession; a test's stays in the test. */
public protocol Net: Sendable { func send(_ r: URLRequest, _ body: Data?) async throws -> (Data, HTTPURLResponse) }

/** Knows no cookies and keeps nothing on disk. */
public final class WebNet: Net, @unchecked Sendable {
    public let session: URLSession
    public init(_ session: URLSession? = nil) {
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.timeoutIntervalForRequest = 120
        self.session = session ?? URLSession(configuration: c)
    }
    /**
     * The body goes in the request and not as an upload task: iOS adds the headers
     * of the resumable-upload draft to those, and what is sent here is whole.
     */
    public func send(_ r: URLRequest, _ body: Data?) async throws -> (Data, HTTPURLResponse) {
        do {
            var r = r
            r.httpBody = body
            let (data, res) = try await session.data(for: r)
            guard let http = res as? HTTPURLResponse else { throw NoNetwork() }
            return (data, http)
        } catch let e as URLError {
            if e.code == .cancelled { throw CancellationError() }
            throw NoNetwork()
        }
    }
}

/** The token for a request. `refused` is one the server has just turned down: then another, if there is one. */
public protocol Tokens: Sendable { func token(refused: String?) async throws -> String? }
public struct Fixed: Tokens { let t: String?; public init(_ t: String?) { self.t = t }; public func token(refused: String?) async -> String? { t } }

/**
 * PixelRoll's API, as far as the app needs it. The session goes to this server
 * and nowhere else: the requests to a person's own storage are made elsewhere,
 * without it.
 */
public final class Api: Sendable {
    public let base: String
    public let net: Net
    let tokens: Tokens

    /** Only https, but for a PixelRoll on this machine, in tests. */
    public init?(_ server: String, net: Net, tokens: Tokens) {
        var s = server.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        guard let u = URLComponents(string: s), let host = u.host, !host.isEmpty, u.path.isEmpty, u.query == nil, u.user == nil, u.scheme == "https" || (u.scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return nil }
        base = s
        self.net = net
        self.tokens = tokens
    }

    static func enc(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.*")) ?? ""
    }
    private func at(_ org: String) -> String { "/v1/organizations/\(Api.enc(org))" }

    func raw(_ method: String, _ path: String, _ body: Data? = nil, headers: [String: String] = [:]) async throws -> Data {
        guard let url = URL(string: base + path) else { throw ApiError(status: 400, code: "bad_address", message: path) }
        var r = URLRequest(url: url)
        r.httpMethod = method
        if body != nil && headers["content-type"] == nil { r.setValue("application/json", forHTTPHeaderField: "content-type") }
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        let first = try await tokens.token(refused: nil)
        if let first { r.setValue("Bearer \(first)", forHTTPHeaderField: "authorization") }
        let content = body ?? (["POST", "PUT", "PATCH"].contains(method) ? Data() : nil)
        var (data, res) = try await net.send(r, content)
        if res.statusCode == 401, let first, let other = try await tokens.token(refused: first), other != first {
            r.setValue("Bearer \(other)", forHTTPHeaderField: "authorization")
            (data, res) = try await net.send(r, content)
        }
        if (200 ..< 300).contains(res.statusCode) { return data }
        let e = (try? JSONDecoder().decode(Failure.self, from: data))?.error
        throw ApiError(status: res.statusCode, code: e?.code ?? "http_\(res.statusCode)", message: e?.message ?? "The server answered \(res.statusCode)")
    }
    private func read<T: Decodable>(_ d: Data, _: T.Type = T.self) throws -> T { try JSONDecoder().decode(T.self, from: d) }
    private func get<T: Decodable>(_ path: String) async throws -> T { try read(try await raw("GET", path), Envelope<T>.self).data }
    private func send<T: Decodable>(_ method: String, _ path: String, _ body: some Encodable) async throws -> T { try read(try await raw(method, path, JSONEncoder().encode(body)), Envelope<T>.self).data }
    private func json(_ o: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: o) }

    /** A request for a picture or a video of the library, with the session in it. */
    public func signed(_ path: String, refused: String? = nil) async throws -> URLRequest {
        var r = URLRequest(url: URL(string: base + path)!)
        if let t = try await tokens.token(refused: refused) { r.setValue("Bearer \(t)", forHTTPHeaderField: "authorization") }
        return r
    }

    // Signing in

    public func loginStart(_ email: String) async throws -> LoginStarted { try await send("POST", "/v1/auth/login/start", ["email": email]) }
    public func loginComplete(_ challenge: String, code: String, phone: String) async throws -> SignedIn {
        try read(try await raw("POST", "/v1/auth/login/complete", json(["challengeId": challenge, "code": code, "device": ["name": phone, "kind": "ios"]])), Envelope<SignedIn>.self).data
    }
    func renew(_ token: String) async throws -> Renewed { try await send("POST", "/v1/auth/devices:renew", ["renewalToken": token]) }
    public func logout() async throws { _ = try await raw("POST", "/v1/auth/logout") }
    public func devices() async throws -> [Device] { try await get("/v1/auth/devices") }
    /** Ended by somebody else meanwhile is ended as well. */
    public func endDevice(_ id: String) async throws {
        do { _ = try await raw("DELETE", "/v1/auth/devices/\(Api.enc(id))") } catch let e as ApiError where e.code == "not_found" {}
    }
    public func organizations() async throws -> [Org] { (try await get("/v1/organizations") as Orgs).organizations }

    // What can be set

    public func rename(_ name: String) async throws -> User { (try await send("PATCH", "/v1/auth/profile", ["displayName": name]) as Profile).user }
    public func letters(_ org: String) async throws -> Letters {
        let all = try await get("/v1/notifications/preferences?orgId=\(Api.enc(org))&channel=email") as AllLetters
        let c = all.preferences.first { $0.channel == "email" }?.categories ?? [:]
        func on(_ what: String) -> Bool { (c[what] ?? nil) != false }
        var l = Letters()
        l.security = on("security"); l.invitation = on("invitation"); l.billing = on("billing"); l.product = on("product"); l.support = on("support")
        return l
    }
    /** All of them at once, as the server keeps them. */
    public func letters(_ org: String, _ to: Letters) async throws {
        let who = (try await get("/v1/auth/profile") as Profile).user.id
        _ = try await raw("PUT", "/v1/notifications/preferences", json(["orgId": org, "subjectKind": "user", "subjectId": who, "channel": "email", "categories": ["security": to.security, "invitation": to.invitation, "billing": to.billing, "product": to.product, "support": to.support]]))
    }
    public func plan(_ org: String) async throws -> Plan { (try await get("\(at(org))/billing/summary") as Billing).plan ?? Plan() }

    // Libraries and storage

    /** Makes the photo service's own record of the workspace, or finds it. */
    public func setup(_ org: String) async throws -> Setup { try read(try await raw("POST", "\(at(org))/photos/tenants"), Envelope<Setup>.self).data }
    public func connections(_ org: String) async throws -> [Connection] { try await get("\(at(org))/storage/connections") }
    public func health(_ org: String) async throws -> Health { try await get("\(at(org))/storage/health") }
    public func connect(_ org: String, _ c: NewConnection) async throws -> Connection { try await send("POST", "\(at(org))/storage/connections", c) }

    // Photos

    func changes(_ org: String, since: String) async throws -> Changes { try await get("\(at(org))/photos/changes?since=\(Api.enc(since))") }
    func search(_ org: String, library: String?, _ filter: [String: Any], cursor: String?) async throws -> AssetList {
        var b = filter
        b["limit"] = 500
        if let library { b["libraryId"] = library }
        if let cursor { b["cursor"] = cursor }
        return try read(try await raw("POST", "\(at(org))/photos/search", json(b)))
    }
    func trashed(_ org: String, cursor: String?) async throws -> AssetList { try read(try await raw("GET", "\(at(org))/photos/trash\(page(cursor))")) }
    private func page(_ cursor: String?) -> String { cursor.map { "?cursor=\(Api.enc($0))" } ?? "" }

    public func trash(_ org: String, _ ids: [String]) async throws -> Did { try await act(org, "trash", ids) }
    public func restore(_ org: String, _ ids: [String]) async throws -> Did { try await act(org, "restore", ids) }
    private func act(_ org: String, _ what: String, _ ids: [String]) async throws -> Did {
        try await many(ids) { some in
            let a: Acted = try await self.send("POST", "\(self.at(org))/photos/assets:\(what)", ["assetIds": some])
            return Did(done: a.changed, refused: a.refused.count)
        }
    }
    /** `what`: favourite, visibility, description or takenAt. */
    public func update(_ org: String, _ ids: [String], _ what: [String: Any]) async throws -> Did {
        let text = try json(what)
        return try await many(ids) { some in
            var b = (try JSONSerialization.jsonObject(with: text) as? [String: Any]) ?? [:]
            b["assetIds"] = some
            let u = try self.read(try await self.raw("POST", "\(self.at(org))/photos/assets:update", self.json(b)), Envelope<Updated>.self).data
            return Did(done: u.assets.all.map(\.id), refused: u.refused.count)
        }
    }
    /** The server takes so many at once, for what it can undo and what it cannot. */
    private func many(_ ids: [String], _ ask: ([String]) async throws -> Did) async throws -> Did {
        var so = Did(done: [], refused: 0), at = 0
        while at < ids.count {
            let d = try await ask(Array(ids[at ..< min(at + 100, ids.count)]))
            so.done += d.done; so.refused += d.refused; at += 100
        }
        return so
    }
    public static func file(_ org: String, _ asset: String, _ part: String) -> String { "/v1/organizations/\(enc(org))/photos/assets/\(enc(asset))/\(part)" }

    /** Which of them there are and this person may see, wherever they are. At most 500. */
    func known(_ org: String, _ ids: [String]) async throws -> Set<String> { Set((try await send("POST", "\(at(org))/photos/assets:view", ["assetIds": ids]) as Viewed).assets.keys) }
    /** Where and with what each was taken; at most 500. One that is not in the answer is not this person's to see, or gone. */
    func about(_ org: String, _ ids: [String]) async throws -> [String: About] { (try await send("POST", "\(at(org))/photos/assets:view", ["assetIds": ids]) as Told).assets.compactMapValues(\.about) }
    func asset(_ org: String, _ id: String) async throws -> Asset { try await get("\(at(org))/photos/assets/\(Api.enc(id))") }

    /** What was done to a photo's picture, or nil where nothing was. */
    public func savedEdit(_ org: String, _ id: String) async throws -> SavedEdit? {
        let all = try JSONSerialization.jsonObject(with: try await raw("GET", "\(at(org))/photos/assets/\(Api.enc(id))/edit")) as? [String: Any]
        guard let d = all?["data"] as? [String: Any], let edit = d["edit"] as? [String: Any], let n = d["revision"] as? Int, let when = d["updatedAt"] as? String else { return nil }
        return SavedEdit(edit: try json(edit), revision: n, updatedAt: when)
    }
    /** The picture that was made of it, beside its original. `revision` of the edit it goes on from, 0 for none; `conflict` when there is another by now. */
    public func keepEdit(_ org: String, _ id: String, _ edit: Data, revision: Int, picture: Data, type: String) async throws -> Asset {
        let said = edit.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return try read(try await raw("PUT", "\(at(org))/photos/assets/\(Api.enc(id))/edit", picture, headers: ["content-type": type, "x-pixelroll-edit": said, "x-pixelroll-edit-revision": "\(revision)"]), Envelope<EditedPhoto>.self).data.asset
    }
    /** Back to the original. */
    public func dropEdit(_ org: String, _ id: String, revision: Int) async throws -> Asset {
        try read(try await raw("DELETE", "\(at(org))/photos/assets/\(Api.enc(id))/edit?revision=\(revision)"), Envelope<EditedPhoto>.self).data.asset
    }
    public func members(_ org: String) async throws -> [Member] { (try await get("\(at(org))/members") as Members).members }

    // Albums, what is said in them, and links

    public func albums(_ org: String) async throws -> [Album] { try await get("\(at(org))/photos/albums") }
    public func album(_ org: String, _ id: String) async throws -> Album { try await get("\(at(org))/photos/albums/\(Api.enc(id))") }
    func albumAssets(_ org: String, _ id: String, cursor: String?) async throws -> AssetList { try read(try await raw("GET", "\(at(org))/photos/albums/\(Api.enc(id))/assets\(page(cursor))")) }
    public func makeAlbum(_ org: String, _ name: String) async throws -> Album { try await send("POST", "\(at(org))/photos/albums", ["name": name]) }
    public func deleteAlbum(_ org: String, _ id: String) async throws { _ = try await raw("DELETE", "\(at(org))/photos/albums/\(Api.enc(id))") }
    public func addToAlbum(_ org: String, _ id: String, _ assets: [String]) async throws -> Did {
        try await many(assets) { some in
            let a: Added = try await self.send("POST", "\(self.at(org))/photos/albums/\(Api.enc(id))/assets", ["assetIds": some])
            return Did(done: a.added, refused: a.refused.count)
        }
    }
    /** `role`: editor, who may add photos, or viewer. */
    public func share(_ org: String, _ album: String, with user: String, role: String) async throws { _ = try await raw("PUT", "\(at(org))/photos/albums/\(Api.enc(album))/members/\(Api.enc(user))", json(["role": role])) }
    public func activities(_ org: String, _ album: String) async throws -> [Activity] { try await get("\(at(org))/photos/albums/\(Api.enc(album))/activities") }
    public func like(_ org: String, _ album: String, asset: String?) async throws { _ = try await raw("POST", "\(at(org))/photos/albums/\(Api.enc(album))/activities", json(["kind": "like"].merging(asset.map { ["assetId": $0] } ?? [:]) { a, _ in a })) }
    public func comment(_ org: String, _ album: String, _ text: String) async throws { _ = try await raw("POST", "\(at(org))/photos/albums/\(Api.enc(album))/activities", json(["kind": "comment", "text": text])) }
    public func links(_ org: String) async throws -> [SharedLink] { try await get("\(at(org))/photos/shared-links") }
    public func makeLink(_ org: String, _ l: NewLink) async throws -> SharedLink { try await send("POST", "\(at(org))/photos/shared-links", l) }
    public func endLink(_ org: String, _ id: String) async throws { _ = try await raw("DELETE", "\(at(org))/photos/shared-links/\(Api.enc(id))") }

    // Uploads

    func library(_ org: String, _ id: String) -> String { "\(at(org))/photos/libraries/\(Api.enc(id))" }
    func uploadWhole(_ org: String, _ library: String, _ body: Data, headers: [String: String]) async throws -> UploadedAsset { try read(try await raw("POST", "\(self.library(org, library))/assets", body, headers: headers), Envelope<UploadedAsset>.self).data }
    func uploadStart(_ org: String, _ library: String, _ f: NewUpload) async throws -> Started { try await send("POST", "\(self.library(org, library))/uploads", f) }
    func upload(_ org: String, _ id: String) async throws -> Upload { try await get("\(at(org))/photos/uploads/\(Api.enc(id))") }
    func uploadLinks(_ org: String, _ id: String, _ parts: [Int]) async throws -> Links { try await send("POST", "\(at(org))/photos/uploads/\(Api.enc(id))/links", ["parts": parts]) }
    func uploadSend(_ org: String, _ id: String, offset: Int64, _ bytes: Data) async throws -> Upload {
        try read(try await raw("PUT", "\(at(org))/photos/uploads/\(Api.enc(id))/content?offset=\(offset)", bytes, headers: ["content-type": "application/octet-stream"]), Envelope<Upload>.self).data
    }
    func uploadComplete(_ org: String, _ id: String, _ checksum: String) async throws -> Upload { try await send("POST", "\(at(org))/photos/uploads/\(Api.enc(id)):complete", ["checksum": checksum]) }
}
