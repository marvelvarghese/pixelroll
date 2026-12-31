import Foundation

// The shapes of packages/contracts (auth.ts, photos.ts, membership.ts) that the
// app reads. Only what it uses; a field it does not know is passed over.

public struct User: Codable, Sendable { public let id: String; public let email: String; public var displayName: String?; public var lastOrgSlug: String? }
public struct LoginStarted: Decodable, Sendable {
    /** Stage sends no email and gives the code here. Prod never does. */
    public struct Delivery: Decodable, Sendable { public var code: String? }
    public let challengeId: String
    public var delivery: Delivery?
}
public struct SignedIn: Decodable, Sendable { public let token: String; public let expiresAt: String; public let user: User; public var renewalToken: String?; public var deviceId: String? }
struct Renewed: Decodable { let token: String; let renewalToken: String; let deviceId: String }
/** `current` is the phone that asks. */
public struct Device: Decodable, Identifiable, Sendable { public let id: String; public let name: String; public let lastUsedAt: String; public var current: Bool? }
public struct Org: Decodable, Sendable { public let id: String; public let name: String; public let slug: String }
struct Orgs: Decodable { let organizations: [Org] }
struct Profile: Decodable { let user: User }
/** Which mails PixelRoll sends to somebody. What was never chosen is on. */
public struct Letters: Codable, Equatable, Sendable { public var security = true, invitation = true, billing = true, product = true, support = true; public init() {} }
struct LettersOf: Decodable { let channel: String; let categories: [String: Bool?] }
struct AllLetters: Decodable { let preferences: [LettersOf] }
public struct Plan: Decodable, Sendable { public var name: String? }
struct Billing: Decodable { var plan: Plan? }
struct Nothing: Decodable { init(from: Decoder) {} }

/** Something that is there or not, whatever it says. */
struct There: Codable, Hashable { init(from: Decoder) {}; func encode(to e: Encoder) throws { var c = e.singleValueContainer(); try c.encode(true) } }

public struct Library: Decodable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let role: String
    let encryption: There?
    public var encrypted: Bool { encryption != nil }
}
public struct Setup: Decodable, Sendable { public let libraries: [Library] }
public struct Copies: Codable, Hashable, Sendable { public let verified: Int; public let wanted: Int; public var reason: String? }

public struct Asset: Codable, Hashable, Sendable {
    public let id: String
    public let libraryId: String
    public let ownerId: String
    public let kind: String
    public let mime: String
    public let sizeBytes: Int64
    /** SHA-1 of what is stored. A server that is not up to date gives none. */
    public var checksum: String?
    var encrypted: There?
    public var originalName: String?
    public let takenAt: String
    public var width: Int?
    public var height: Int?
    public var durationMs: Int?
    public var favourite: Bool?
    public var visibility: String?
    public var trashedAt: String?
    public let replicaState: String
    public let copies: Copies
    public var thumbnail: String?
    public var playback: String?
    public var motion: Bool?
    /** It was edited, and the library keeps the picture that was made of it: its thumbnail, its preview and its size are that one's. */
    public var edit: OfEdit?

    /** The file's own, which an encrypted photo's is not. */
    public var sha1: String? { encrypted == nil ? checksum?.lowercased() : nil }
    public var video: Bool { kind == "video" }
    public var taken: Date { Iso.date(takenAt) ?? Date(timeIntervalSince1970: 0) }
    /** With as many proven copies as its library wants. Sent is not safe, and neither is what could not be counted. */
    public var safe: Bool { replicaState == "ok" && copies.verified >= max(1, copies.wanted) && trashedAt == nil }
    public var shown: Shown? {
        if trashedAt != nil { return nil }
        switch visibility ?? "timeline" { case "timeline": return .wall; case "archive": return .archive; case "locked": return .locked; default: return nil }
    }
}
extension There: Sendable {}

public enum Iso {
    private static let plain = ISO8601DateFormatter()
    private static let fine: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    private static let lock = NSLock()
    public static func date(_ s: String) -> Date? { lock.lock(); defer { lock.unlock() }; return plain.date(from: s) ?? fine.date(from: s) }
    public static func string(_ d: Date) -> String { lock.lock(); defer { lock.unlock() }; return plain.string(from: d) }
}

public struct Album: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let ownerId: String
    public var name: String
    /** owner, editor (adds and removes photos) or viewer. */
    public let role: String
    public var shared: Bool?
    public var assetCount: Int?
    public var coverAssetId: String?
    public var activity: Bool?
    public var members: [AlbumMember]?
    public var mayAdd: Bool { role != "viewer" }
}
public struct AlbumMember: Codable, Hashable, Sendable { public let userId: String; public let role: String }
public struct Activity: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let albumId: String
    public var assetId: String?
    public let userId: String
    /** like or comment */
    public let kind: String
    public var text: String?
    public let createdAt: String
}
public struct SharedLink: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let kind: String
    public var albumId: String?
    public var assetCount: Int?
    public var description: String?
    public let hasPassword: Bool
    public var expiresAt: String?
    public let expired: Bool
    /** Only in the answer that makes the link: it is not kept. */
    public var key: String?
}
public struct NewLink: Encodable, Sendable {
    public var albumId: String?
    public var assetIds: [String]?
    public var password: String?
    public var expiresAt: String?
    /** Visitors see names and dates only where the person says so. */
    public var showMetadata = false
    public init(albumId: String? = nil, assetIds: [String]? = nil, password: String? = nil, expiresAt: String? = nil) { self.albumId = albumId; self.assetIds = assetIds; self.password = password; self.expiresAt = expiresAt }
}
public struct Member: Decodable, Hashable, Identifiable, Sendable {
    public let subjectId: String
    public var displayName: String?
    public var subjectType: String?
    public var id: String { subjectId }
}
struct Members: Decodable { let members: [Member] }

/** What a change to many photos did. `refused`: not theirs to change, or gone. */
public struct Did: Equatable, Sendable { public var done: [String]; public var refused: Int }
struct Viewed: Decodable { let assets: [String: There] }
struct Told: Decodable { let assets: [String: One]; struct One: Decodable { let about: About?; init(from d: Decoder) { about = try? About(from: d) } } }
/** Where and with what a photo was taken, as the server found it in the file. */
struct About: Decodable, Sendable {
    struct Where: Decodable, Sendable { var city: String?; var state: String?; let country: String }
    struct Exif: Decodable, Sendable { var make, model, lensModel, exposureTime, projectionType: String?; var fNumber, iso, fps: Double? }
    var place: Where?
    var exif: Exif?
    var town: String? { place?.city ?? place?.state ?? place.map { Places.Town(city: "", state: nil, country: $0.country).countryName } }
    var places: String? { place.map { p in [p.city, p.state, Places.Town(city: "", state: nil, country: p.country).countryName].compactMap { $0 }.joined(separator: " ") } }
    var camera: String? { exif.flatMap { Camera.name(make: $0.make, model: $0.model) } }
    var lens: String? { exif.flatMap { Camera.lens(f: $0.fNumber, time: $0.exposureTime, iso: $0.iso.map { Int($0) }) } }
    /** To be found by only. */
    var words: String? { let w = [exif?.make, exif?.lensModel].compactMap { $0 }; return w.isEmpty ? nil : w.joined(separator: " ") }
    var kind: String? { let k = [exif?.projectionType == nil ? nil : "panorama", (exif?.fps ?? 0) >= 100 ? "slow motion" : nil].compactMap { $0 }; return k.isEmpty ? nil : k.joined(separator: " ") }
}
/** How a camera is called, for photos on the phone and for others. */
public enum Camera {
    /** "Apple iPhone 16 Pro" says one thing twice; "X100V" needs its maker. */
    public static func name(make: String?, model: String?) -> String? {
        let make = make?.trimmingCharacters(in: .whitespaces) ?? ""
        guard let model = model?.trimmingCharacters(in: .whitespaces), !model.isEmpty else { return nil }
        return make.isEmpty || make == "Apple" || model.lowercased().hasPrefix(make.lowercased().prefix(4)) ? model : "\(make.capitalized) \(model)"
    }
    public static func lens(f: Double?, time: String?, iso: Int?) -> String? {
        let l = [f.map { "f/\($0.formatted(.number.precision(.fractionLength(0 ... 1))))" }, time.map { "\($0) s" }, iso.map { "ISO \($0)" }].compactMap { $0 }
        return l.isEmpty ? nil : l.joined(separator: ", ")
    }
}
struct Added: Decodable { let added: [String]; let refused: [String] }
struct Removed: Decodable { let removed: [String] }
struct Acted: Decodable { let changed: [String]; let refused: [String] }
struct Updated: Decodable { let assets: Readable; let refused: [String] }

public struct UploadedAsset: Decodable, Sendable { public let asset: Asset; public var duplicate: Bool? }
struct NewUpload: Encodable { let filename: String; let type: String?; let sizeBytes: Int64; let checksum: String; let takenAt: String; let folder: String?; let deviceId: String?; let deviceAssetId: String? }
struct UploadError: Decodable { let code: String; let message: String }
struct Upload: Decodable {
    let id: String
    let state: String
    let sizeBytes: Int64
    let partBytes: Int64
    let receivedBytes: Int64
    var parts: [Int]?
    var direct: Bool?
    var sendBytes: Int64?
    var error: UploadError?
    var asset: Asset?
    var duplicate: Bool?
    /** False while its storage does not answer: then nothing here says how far it is. */
    var known: Bool { partBytes > 0 }
    var partCount: Int { Int((sizeBytes + partBytes - 1) / partBytes) }
    func partEnd(_ n: Int) -> Int64 { min(sizeBytes, Int64(n) * partBytes) }
    /** Bytes the storage has, in whichever order they came. */
    var held: Int64 { parts?.reduce(0) { $0 + partEnd($1) - Int64($1 - 1) * partBytes } ?? receivedBytes }
}
struct Started: Decodable { let duplicate: Bool; var upload: Upload?; var asset: Asset? }
struct PartLink: Decodable { let n: Int; let url: String }
struct Links: Decodable { let kind: String; var parts: [PartLink]?; var url: String?; var sendBytes: Int64? }

public struct Replicas: Decodable, Sendable { public let underReplicated: Int; public let lastCopy: Int; public let lost: Int }
public struct Health: Decodable, Sendable { public let status: String; public var replicas: Replicas? }
public struct Connection: Decodable, Identifiable, Sendable {
    public let id: String
    public let provider: String
    public let label: String
    public let role: String
    public let state: String
    public var breakerReason: String?
    public var usedBytes: Int64?
    public var quotaUsed: Int64?
    public var quotaTotal: Int64?
    public var capBytes: Int64?
    public var nearlyFull: Bool?
}
public struct NewConnection: Encodable, Sendable {
    let provider: String, label: String, role: String, credentials: [String: String]
    public init(provider: String, label: String, role: String, credentials: [String: String]) { self.provider = provider; self.label = label; self.role = role; self.credentials = credentials }
}

/** One photo that cannot be read is left out, and the others are there all the same. */
struct Readable: Decodable {
    struct One: Decodable { let asset: Asset?; init(from d: Decoder) { asset = try? Asset(from: d) } }
    let all: [Asset]
    init(from d: Decoder) throws { all = try [One](from: d).compactMap(\.asset) }
}
/** `revision`: the next edit says which one it goes on from. */
public struct OfEdit: Codable, Hashable, Sendable { public let revision: Int, updatedAt: String }
/** What was done to a photo of the library (PhotoEdit.swift), as its JSON. */
public struct SavedEdit: Sendable { public let edit: Data, revision: Int, updatedAt: String }
struct EditedPhoto: Decodable { let asset: Asset }

struct AssetList: Decodable { struct Meta: Decodable { var cursor: String? }; let data: Readable; var meta: Meta? }
struct Change: Decodable { let kind: String; var id: String?; var op: String?; var asset: Readable.One?; var album: Album?; var albumId: String?; var assetId: String? }
struct Changes: Decodable { let changes: [Change]; let cursor: String; var more: Bool?; var reset: Bool? }
struct Envelope<T: Decodable>: Decodable { let data: T }
struct Failure: Decodable { struct Body: Decodable { var code: String?; var message: String? }; var error: Body? }
