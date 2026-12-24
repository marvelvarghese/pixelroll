import Foundation

/**
 * Sorts what a person copied from Cloudflare's page for a new R2 key: all of it at
 * once, or a value at a time. The endpoint holds the account's id, so nobody has
 * to look for that. Nothing here is kept or logged.
 */
public struct R2Keys: Equatable, CustomStringConvertible {
    public private(set) var accountId: String?
    public private(set) var accessKeyId: String?
    public private(set) var secret: String?
    public private(set) var jurisdiction: String?
    public init() {}

    public var complete: Bool { accountId != nil && accessKeyId != nil && secret != nil }
    public var endpoint: String? { accountId.map { "https://\($0).\(jurisdiction.map { "\($0)." } ?? "")r2.cloudflarestorage.com" } }

    public mutating func take(_ text: String) {
        var rest = text
        if let m = text.firstMatch(of: /(?i)(?:https?:\/\/)?([0-9a-f]{32})\.(?:(eu|fedramp)\.)?r2\.cloudflarestorage\.com\S*/) {
            accountId = m.1.lowercased()
            jurisdiction = m.2.map { $0.lowercased() }
            rest.removeSubrange(m.range)
            rest.insert(" ", at: rest.index(rest.startIndex, offsetBy: text.distance(from: text.startIndex, to: m.range.lowerBound)))
        }
        let words = rest.lowercased().split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }.map(String.init)
        func hex(_ n: Int) -> String? { words.first { $0.count == n && $0.allSatisfy(\.isHexDigit) } }
        if let s = hex(64) { secret = s }
        // The account's id looks the same as a key's: 32 hex digits.
        if let k = hex(32), k != accountId { accessKeyId = k }
    }
    public func credentials(bucket: String) -> [String: String]? {
        guard let endpoint, let accessKeyId, let secret else { return nil }
        return ["endpoint": endpoint, "bucket": bucket, "region": "auto", "accessKeyId": accessKeyId, "secretAccessKey": secret]
    }
    public var description: String { "R2Keys(account=\(accountId != nil), key=\(accessKeyId != nil), secret=\(secret != nil))" }
    /** What Cloudflare allows as a bucket's name. */
    public static func bucketName(_ s: String) -> Bool { s.wholeMatch(of: /[a-z0-9][a-z0-9-]{1,61}[a-z0-9]/) != nil }
}

/** How it stands with everything, for one line and one colour. */
public struct Standing: Equatable, Sendable {
    public enum Tone: Sendable { case good, waiting, bad, unknown }
    public enum What: Sendable { case notChecked, lost, lastCopy, missing, noStorage, storageNeedsYou, onItsWay, noPhotos, oneCopy, allSafe }
    public let tone: Tone
    public let what: What
    public var count = 0
    init(_ tone: Tone, _ what: What, _ count: Int = 0) { self.tone = tone; self.what = what; self.count = count }

    /** What leads, most pressing first; the order of the console's home (redesign design §5.3). */
    public static func of(_ health: Health?, _ connections: [Connection]?, photos: Int, onlyHere: Int) -> Standing {
        let live = connections?.filter { $0.state == "active" || $0.state == "paused" }
        if let live, live.isEmpty { return Standing(.waiting, .noStorage, onlyHere) }
        guard let r = health?.replicas else { return Standing(.unknown, .notChecked) }
        if r.lost > 0 { return Standing(.bad, .lost, r.lost) }
        if r.lastCopy > 0 { return Standing(.bad, .lastCopy, r.lastCopy) }
        guard let live else { return Standing(.unknown, .notChecked) }
        if live.contains(where: { $0.breakerReason == "auth" }) { return Standing(.waiting, .storageNeedsYou) }
        if r.underReplicated > 0 { return Standing(.waiting, .missing, r.underReplicated) }
        if onlyHere > 0 { return Standing(.waiting, .onItsWay, onlyHere) }
        if photos == 0 { return Standing(.waiting, .noPhotos) }
        if !live.contains(where: { $0.role == "backup" }) { return Standing(.waiting, .oneCopy, photos) }
        return Standing(.good, .allSafe, photos)
    }
}
