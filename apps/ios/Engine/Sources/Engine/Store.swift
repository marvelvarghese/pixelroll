import Foundation

/** A photo or video as the phone's library has it now. */
public struct Local: Equatable, Sendable {
    public var id: String, video: Bool, live: Bool, taken: Date, duration: Double, width: Int, height: Int, favourite: Bool, modified: Double, lat: Double?, lon: Double?, kind: String
    public init(id: String, video: Bool, live: Bool, taken: Date, duration: Double, width: Int, height: Int, favourite: Bool, modified: Double, lat: Double? = nil, lon: Double? = nil, kind: String = "") {
        self.id = id; self.video = video; self.live = live; self.taken = taken; self.duration = duration; self.width = width; self.height = height; self.favourite = favourite; self.modified = modified; self.lat = lat; self.lon = lon; self.kind = kind
    }
}
/** What a photo's details say. */
public struct Details: Equatable, Sendable {
    public var name: String?
    public var camera: String?
    public var lens: String?
    public var words: String?
    public var place: String?
    public var size: Int64
    public var copies: Copies?
    public var onPhone: Bool
    public var sent: Bool
    public var albums: [String]
}
/** An album of the phone's, or of the library's. */
public struct AlbumRow: Identifiable, Hashable, Sendable {
    public enum Source: Int, Sendable { case phone = 0, library = 1 }
    public let id: String
    public var title: String
    public var source: Source
    public var count: Int
    public var cover: String?
    public var shared: Bool
    public var role: String?
    public init(id: String, title: String, source: Source, count: Int, cover: String?, shared: Bool = false, role: String? = nil) { self.id = id; self.title = title; self.source = source; self.count = count; self.cover = cover; self.shared = shared; self.role = role }
}
/** `onlyHere`: not in the library. `unsafe`: sent, and not yet with as many copies as wanted. */
public struct Counts: Equatable, Sendable { public init() {}; public var photos = 0, videos = 0, safe = 0, unsafe = 0, onlyHere = 0, freeable = 0, freeableBytes: Int64 = 0, inCleanup = 0 }
/** Something somebody did that the server does not know yet. */
public struct Waiting: Equatable, Sendable { public enum What: String, Sendable { case favourite, visibility, description, taken, trash, restore }; public let n: Int, what: What, ids: [String], value: String? }
/** An edit that the library is to have; without `edit` it is to go back to the original. `revision`: the one that is there. */
public struct ToKeep: Equatable, Sendable { public let id: String, asset: String, edit: Data?, revision: Int }
/** A photo that this app put into the phone's Hidden album. */
public struct Hid: Equatable, Sendable { public let id: String, shown: Shown, asset: String?, safe: Bool }
public struct Found: Hashable, Identifiable, Sendable { public let name: String; public let count: Int; public let cover: String; public var id: String { name } }
/** What Siri can be asked for. */
public enum Wanted: Sendable { case favourites, place(String), album(String), time(Range<Date>), words(String), these([String]) }
/** What the phone's own list has of a photo: words, and no picture. */
public struct Listed: Sendable { public let id: String, taken: Date, favourite: Bool, video: Bool, place: String?; public internal(set) var albums: [String]; let what: String }
/** A time in words, as somebody says it. */
public enum Span: String, CaseIterable, Sendable {
    case today, yesterday, thisWeek, lastWeek, thisMonth, lastMonth, thisYear, lastYear
    public func range(_ now: Date = Date(), _ calendar: Calendar = .current) -> Range<Date> {
        let (part, back): (Calendar.Component, Int) = switch self {
        case .today: (.day, 0); case .yesterday: (.day, 1); case .thisWeek: (.weekOfYear, 0); case .lastWeek: (.weekOfYear, 1)
        case .thisMonth: (.month, 0); case .lastMonth: (.month, 1); case .thisYear: (.year, 0); case .lastYear: (.year, 1)
        }
        let this = calendar.dateInterval(of: part, for: now) ?? DateInterval(start: now, duration: 0)
        guard back > 0, let i = calendar.dateInterval(of: part, for: this.start.addingTimeInterval(-3600)) else { return this.start ..< this.end }
        return i.start ..< i.end
    }
}
/** What is to be sent. */
public struct Due: Sendable { public let id: String, taken: Date, video: Bool, sha1: String?, tries: Int }

/**
 * What the app knows: the phone's photos, a copy of the library, and what was
 * done and not told to the server yet. It is what the app shows and changes; no
 * screen waits for a server.
 */
public final class Store: @unchecked Sendable {
    private let w: SQLite
    private let r: SQLite
    /** For what a screen asks while it is drawn: it never waits for a long reading of the others. */
    private let q: SQLite
    /** Told after anything changed, on whichever thread changed it. */
    public var changed: (@Sendable () -> Void)?

    public init(_ file: String) throws {
        w = try SQLite(file)
        try Store.make(w)
        r = try SQLite(file, readOnly: true)
        q = try SQLite(file, readOnly: true)
    }

    /** What each version added. One that was made before gets what came since, and keeps what it has. */
    private static func make(_ db: SQLite) throws {
        func has() throws -> Int { try db.one("PRAGMA user_version") { $0.int(0) } ?? 0 }
        if try has() >= versions.count { return }
        // Asked again once nobody else writes: the backup opens the same file.
        try db.together {
            let n = try has()
            for v in versions.dropFirst(n) { for s in v { try db.run(s) } }
            if n < versions.count { try db.run("PRAGMA user_version = \(versions.count)") }
        }
    }
    private static let versions = [
            [
                """
                CREATE TABLE local (id TEXT PRIMARY KEY, video INTEGER NOT NULL, live INTEGER NOT NULL, taken REAL NOT NULL, duration REAL NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
                favourite INTEGER NOT NULL, modified REAL NOT NULL, lat REAL, lon REAL, kind TEXT NOT NULL, place TEXT, places TEXT, name TEXT, camera TEXT, lens TEXT, words TEXT, size INTEGER NOT NULL DEFAULT 0, read INTEGER NOT NULL DEFAULT 0,
                shown INTEGER NOT NULL DEFAULT 0, sha1 TEXT, asset_id TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try REAL NOT NULL DEFAULT 0, error TEXT)
                """,
                "CREATE INDEX local_wall ON local (shown, taken)", "CREATE INDEX local_asset ON local (asset_id)", "CREATE INDEX local_sum ON local (sha1)",
                """
                CREATE TABLE remote (id TEXT PRIMARY KEY, library TEXT NOT NULL, video INTEGER NOT NULL, live INTEGER NOT NULL, taken REAL NOT NULL, duration REAL NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
                favourite INTEGER NOT NULL, shown INTEGER NOT NULL, safe INTEGER NOT NULL, sha1 TEXT, words TEXT, json TEXT NOT NULL) WITHOUT ROWID
                """,
                "CREATE INDEX remote_wall ON remote (shown, taken)", "CREATE INDEX remote_sum ON remote (sha1)",
                "CREATE TABLE word (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID",
                // The checksums of files that somebody deleted from the library. They are not sent again by themselves.
                "CREATE TABLE removed (sha1 TEXT PRIMARY KEY) WITHOUT ROWID",
                "CREATE TABLE pending (n INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT NOT NULL, ids TEXT NOT NULL, value TEXT, made REAL NOT NULL, tries INTEGER NOT NULL DEFAULT 0)",
                "CREATE TABLE album (id TEXT PRIMARY KEY, title TEXT NOT NULL, source INTEGER NOT NULL, count INTEGER NOT NULL, cover TEXT, shared INTEGER NOT NULL DEFAULT 0, role TEXT, place INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID",
                "CREATE TABLE album_photo (album TEXT NOT NULL, photo TEXT NOT NULL, PRIMARY KEY (album, photo)) WITHOUT ROWID", "CREATE INDEX album_of ON album_photo (photo)",
                "CREATE TABLE tiny (id TEXT PRIMARY KEY, jpg BLOB NOT NULL) WITHOUT ROWID",
                "CREATE TABLE row (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)",
                "CREATE VIRTUAL TABLE look USING fts5(name, words, date, camera, kind, album, place, tokenize = 'unicode61 remove_diacritics 2')",
            ],
            [
                // What the server knows of a photo besides what a list says. `old`: asked for once more.
                "CREATE TABLE about (id TEXT PRIMARY KEY, old INTEGER NOT NULL DEFAULT 0, camera TEXT, lens TEXT, words TEXT, kind TEXT, place TEXT, places TEXT) WITHOUT ROWID",
                // When this app put it into the phone's Hidden album, where no app sees it. It is still there, so it is not forgotten.
                "ALTER TABLE local ADD COLUMN hidden REAL NOT NULL DEFAULT 0",
            ],
            [
                // What was seen in each picture on the phone, for what can go: a small picture, which is empty where the photo is not on the phone itself, and how
                // sharp it is. `fixed`: it was edited, or is not this person's to delete. `keep`: somebody said that it stays, and is not asked about it again.
                "CREATE TABLE looked (id TEXT PRIMARY KEY, stamp REAL NOT NULL, light BLOB, colour BLOB, sharp REAL, fixed INTEGER NOT NULL DEFAULT 1, keep INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID",
                // The journeys that somebody said yes or no to, by their first and their last day.
                "CREATE TABLE answered (first INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (first, last)) WITHOUT ROWID",
                "ALTER TABLE about ADD COLUMN state TEXT", "ALTER TABLE about ADD COLUMN country TEXT", "UPDATE about SET old = 1",
                // What the phone's own list was given of each photo, for Siri: to take a photo out again, and to give what has changed.
                "CREATE TABLE listed (id TEXT PRIMARY KEY, what TEXT NOT NULL) WITHOUT ROWID",
            ],
            [
                // The library's edit of a photo: when it was made, and which one it is.
                "ALTER TABLE remote ADD COLUMN edit TEXT", "ALTER TABLE remote ADD COLUMN revision INTEGER NOT NULL DEFAULT 0",
                // What PixelRoll did to photos of this phone: the picture is with Apple's, and goes to the library beside the original. `edit` is nothing where it was
                // taken back, `waits` until the library knows, and `at` says which of its edits that became. Where it has another by now, that one is shown.
                "CREATE TABLE edited (id TEXT PRIMARY KEY, edit TEXT, waits INTEGER NOT NULL DEFAULT 1, at TEXT) WITHOUT ROWID",
            ],
    ]

    /** A database that fails cannot be helped by the one who asked; the screen shows what it had. */
    private func quietly<T>(_ none: T, _ f: () throws -> T) -> T {
        do { return try f() } catch { assertionFailure("\(error)"); return none }
    }
    private func write(_ f: () throws -> Void) { quietly(()) { try w.together(f) }; changed?() }

    public func word(_ k: String) -> String? { quietly(nil) { try w.one("SELECT v FROM word WHERE k = ?", [k]) { $0.text(0) } ?? nil } }
    public func word(_ k: String, _ v: String?) { quietly(()) { if let v { try w.run("INSERT INTO word VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, v) } else { try w.run("DELETE FROM word WHERE k = ?", k) } } }

    // The phone

    /** Takes what the phone's library says now. A photo whose file changed is new again to the backup. `asked`: when the library was asked, which may be before something was hidden. */
    @discardableResult public func seen(_ items: [Local], all: Bool, asked: Date = Date()) -> Int {
        var n = 0
        quietly(()) {
            var had = [String: (Double, Bool, Double)]()
            for h in try w.rows("SELECT id, modified, favourite, taken FROM local", [], { ($0.text(0)!, $0.double(1), $0.flag(2), $0.double(3)) }) { had[h.0] = (h.1, h.2, h.3) }
            let new = items.filter { i in had[i.id].map { $0.0 != i.modified || $0.1 != i.favourite || $0.2 != i.taken.timeIntervalSince1970 } ?? true }
            let hid = Dictionary(uniqueKeysWithValues: try w.rows("SELECT id, hidden FROM local WHERE hidden > 0") { ($0.text(0)!, $0.double(1)) })
            // Somebody took it out of the Hidden album again. What was read about the moment it was hidden is no word of that.
            let back = hid.isEmpty ? [] : items.filter { i in hid[i.id].map { asked.timeIntervalSince1970 > $0 + 5 } ?? false }.map(\.id)
            let gone = all ? Set(had.keys).subtracting(items.map(\.id)).subtracting(hid.keys) : []
            n = new.count + gone.count + back.count
            if n == 0 { return }
            try w.together {
                for i in new {
                    let town = i.lat.flatMap { lat in i.lon.flatMap { Places.shared.nearest(lat, $0) } }
                    try w.run("""
                        INSERT INTO local (id, video, live, taken, duration, width, height, favourite, modified, lat, lon, kind, place, places) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                        ON CONFLICT (id) DO UPDATE SET video = excluded.video, live = excluded.live, taken = excluded.taken, duration = excluded.duration, favourite = excluded.favourite, lat = excluded.lat, lon = excluded.lon, kind = excluded.kind, place = excluded.place, places = excluded.places,
                        sha1 = CASE WHEN width = excluded.width AND height = excluded.height THEN sha1 END, read = CASE WHEN width = excluded.width AND height = excluded.height THEN read ELSE 0 END, width = excluded.width, height = excluded.height, modified = excluded.modified
                        """, i.id, i.video, i.live, i.taken.timeIntervalSince1970, i.duration, i.width, i.height, i.favourite, i.modified, i.lat, i.lon, i.kind, town?.city, town?.words)
                    if let was = had[i.id], was.1 != i.favourite { try later(.favourite, [i.id], i.favourite ? "1" : "0") }
                    try index(i.id)
                }
                for id in gone { try forget(id) }
                for id in back { try w.run("UPDATE local SET hidden = 0 WHERE id = ?", id) }
            }
        }
        if n > 0 { changed?() }
        return n
    }
    /** Photos that were edited since: what is in memory of them is another picture. */
    public func changedFiles(_ items: [Local]) -> Set<String> {
        quietly([]) {
            let had = Dictionary(try r.rows("SELECT id, modified FROM local") { ($0.text(0)!, $0.double(1)) }, uniquingKeysWith: { a, _ in a })
            return Set(items.filter { i in had[i.id].map { $0 != i.modified } ?? false }.map(\.id))
        }
    }
    private func forget(_ id: String) throws {
        try w.run("DELETE FROM local WHERE id = ?", id)
        try w.run("DELETE FROM album_photo WHERE photo = ?", id)
        try w.run("DELETE FROM tiny WHERE id = ?", id)
        try w.run("DELETE FROM looked WHERE id = ?", id)
        try w.run("DELETE FROM edited WHERE id = ?", id)
        if let n = try w.one("SELECT n FROM row WHERE id = ?", [id], { $0.int(0) }) { try w.run("DELETE FROM look WHERE rowid = ?", n); try w.run("DELETE FROM row WHERE n = ?", n) }
    }
    /** Deleted from the phone just now, by this app. */
    public func gone(_ ids: [String]) { write { for id in ids { try forget(id) } } }

    // Edited photos

    /** What PixelRoll did to a photo of this phone just now, as JSON; nil: it is as it was taken again. */
    public func edited(_ id: String, _ edit: Data?) {
        write { try w.run("INSERT INTO edited (id, edit) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET edit = excluded.edit, waits = 1, at = NULL", id, edit.map { String(decoding: $0, as: UTF8.self) }) }
    }
    /** What the library is to hear of, of photos that it has. */
    public func toKeep() -> [ToKeep] {
        quietly([]) {
            try w.rows("SELECT d.id, x.id, d.edit, x.revision FROM edited d JOIN local l ON l.id = d.id JOIN remote x ON x.id = l.asset_id WHERE d.waits = 1 AND x.shown >= 0 ORDER BY l.taken DESC") {
                ToKeep(id: $0.text(0)!, asset: $0.text(1)!, edit: $0.text(2).map { Data($0.utf8) }, revision: $0.int(3))
            }
        }
    }
    /** The library has it, unless it was edited further meanwhile: then that goes on from there. */
    public func kept(_ k: ToKeep, _ a: Asset) {
        write {
            try keep([a])
            try w.run("UPDATE edited SET waits = 0, at = ? WHERE id = ? AND edit IS ?", a.edit?.updatedAt, k.id, k.edit.map { String(decoding: $0, as: UTF8.self) })
        }
    }
    /** The library has another, or will not have this one. */
    public func notKept(_ k: ToKeep) { write { try w.run("UPDATE edited SET waits = 0, at = NULL WHERE id = ?", k.id) } }
    public func revision(_ asset: String) -> Int { quietly(0) { try w.one("SELECT revision FROM remote WHERE id = ?", [asset]) { $0.int(0) } ?? 0 } }
    /** The library's edit of a photo, by when it was made. */
    public func editThere(_ asset: String) -> String? { quietly(nil) { try w.one("SELECT edit FROM remote WHERE id = ?", [asset]) { $0.text(0) } ?? nil } }
    /** It looks different now: the very small pictures of these are made anew. */
    public func looksNew(_ ids: Set<String>) { quietly(()) { try w.together { for i in ids { try w.run("DELETE FROM tiny WHERE id = ?", i) } } } }

    // The phone's Hidden album

    /** Nil: it is not there, or no longer. */
    public func hide(_ ids: [String], _ at: Date?) { write { for id in ids { try w.run("UPDATE local SET hidden = ? WHERE id = ?", at?.timeIntervalSince1970 ?? 0, id) } } }
    public func hidden() -> [Hid] {
        quietly([]) { try w.rows("SELECT l.id, l.shown, l.asset_id, coalesce(x.safe, 0) FROM local l LEFT JOIN remote x ON x.id = l.asset_id WHERE l.hidden > 0") { Hid(id: $0.text(0)!, shown: Shown(rawValue: $0.int(1)) ?? .locked, asset: $0.text(2), safe: $0.flag(3)) } }
    }
    /** One that is in the Hidden album, and that this database knows nothing of: it was made anew. */
    public func putBack(_ l: Local, hidden at: Date) {
        if (quietly(nil) { try w.one("SELECT 1 FROM local WHERE id = ?", [l.id]) { $0.int(0) } }) != nil { return }
        seen([l], all: false)
        write { try w.run("UPDATE local SET hidden = ?, shown = 2, read = 1 WHERE id = ?", at.timeIntervalSince1970, l.id) }
    }

    /** Photos of which nobody has read name and camera yet, the newest first. */
    public func unread(_ n: Int, videos: Bool = false) -> [String] { quietly([]) { try r.rows("SELECT id FROM local WHERE read = 0 \(videos ? "AND video = 1 " : "")ORDER BY taken DESC LIMIT ?", [n]) { $0.text(0)! } } }
    public func read(_ id: String, name: String?, camera: String?, lens: String?, size: Int64) {
        quietly(()) { try w.together { try w.run("UPDATE local SET name = ?, camera = ?, lens = ?, size = ?, read = 1 WHERE id = ?", name, camera, lens, size, id); try index(id) } }
    }

    public func tiny(_ id: String) -> Data? { quietly(nil) { try q.one("SELECT jpg FROM tiny WHERE id = ?", [id]) { $0.bytes(0) } ?? nil } }
    public func tiny(_ id: String, _ d: Data) { quietly(()) { try w.run("INSERT OR REPLACE INTO tiny VALUES (?, ?)", id, d) } }

    // What there is to see

    private static let photo = "id, local_id, asset_id, taken, width, height, video, live, duration, favourite, safe, place, there"
    /** The library has an edit of `l` that is not the one that was made here. */
    private static let other = "x.edit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM edited d WHERE d.id = l.id AND (d.waits = 1 OR d.at = x.edit))"
    /** Each photo once: one that is on the phone and in the library is one photo. */
    private static let every = """
        (SELECT l.id AS id, l.id AS local_id, l.asset_id AS asset_id, l.taken AS taken, CASE WHEN \(other) THEN x.width ELSE l.width END AS width, CASE WHEN \(other) THEN x.height ELSE l.height END AS height, l.video AS video, CASE WHEN \(other) THEN 0 ELSE l.live END AS live, l.duration AS duration, l.favourite AS favourite,
          coalesce(x.safe, 0) AS safe, l.place AS place, l.shown AS shown, CASE WHEN \(other) THEN x.edit END AS there FROM local l LEFT JOIN remote x ON x.id = l.asset_id
        UNION ALL SELECT m.id, NULL, m.id, m.taken, m.width, m.height, m.video, m.live, m.duration, m.favourite, m.safe, (SELECT place FROM about WHERE id = m.id), m.shown, m.edit FROM remote m WHERE m.shown >= 0 AND NOT EXISTS (SELECT 1 FROM local y WHERE y.asset_id = m.id))
        """
    private func photos(_ rule: String, _ args: [Any?] = [], order: String = "taken, id") -> [Photo] {
        let zone = TimeZone.current
        return quietly([]) {
            try r.rows("SELECT \(Store.photo) FROM \(Store.every) WHERE \(rule) ORDER BY \(order)", args) { c in
                Photo(id: c.text(0)!, localId: c.text(1), assetId: c.text(2), taken: Date(timeIntervalSince1970: c.double(3)), width: c.int(4), height: c.int(5), video: c.flag(6), live: c.flag(7), duration: c.double(8), favourite: c.flag(9), safe: c.flag(10), place: c.text(11), there: c.text(12), zone: zone)
            }
        }
    }
    /** The oldest first. */
    public func wall(_ where_: Shown = .wall) -> [Photo] { photos("shown = ?", [where_.rawValue]) }
    public func photos(ids: [String]) -> [Photo] {
        var out = [Photo]()
        var at = 0
        while at < ids.count { let some = Array(ids[at ..< min(at + 500, ids.count)]); out += photos("id IN (\(some.map { _ in "?" }.joined(separator: ",")))", some); at += 500 }
        return out
    }
    public func photos(album: String) -> [Photo] { photos("shown < 2 AND (id IN (SELECT photo FROM album_photo WHERE album = ?) OR asset_id IN (SELECT photo FROM album_photo WHERE album = ?))", [album, album]) }
    /** What Siri is asked for, the newest first: only ever photos on the wall. One that is locked, archived or deleted is not there, whatever it is asked by. */
    public func asked(_ a: Wanted) -> [Photo] {
        switch a {
        case .favourites: return photos("shown = 0 AND favourite = 1", order: "taken DESC, id")
        case let .place(n): return photos("shown = 0 AND place = ?", [n], order: "taken DESC, id")
        case let .album(id): return photos("shown = 0 AND (id IN (SELECT photo FROM album_photo WHERE album = ?) OR asset_id IN (SELECT photo FROM album_photo WHERE album = ?))", [id, id], order: "taken DESC, id")
        case let .time(t): return photos("shown = 0 AND taken >= ? AND taken < ?", [t.lowerBound.timeIntervalSince1970, t.upperBound.timeIntervalSince1970], order: "taken DESC, id")
        case let .words(t): return find(t)
        case let .these(ids):
            let on = Set(photos(ids: ids).map(\.id)).intersection(quietly([]) { try r.rows("SELECT id FROM \(Store.every) WHERE shown = 0") { $0.text(0)! } })
            return photos(ids: ids.filter(on.contains))
        }
    }

    // The phone's own list

    private static let listing = "CAST(e.taken AS INTEGER) || '|' || e.favourite || '|' || e.video || '|' || coalesce(e.place, '')"
    /** Photos on the wall that the list does not have, or not as they are now; the newest first. */
    public func toList(_ n: Int) -> [Listed] {
        quietly([]) {
            let some = try r.rows("SELECT e.id, e.taken, e.favourite, e.video, e.place, \(Store.listing), e.asset_id FROM \(Store.every) e LEFT JOIN listed g ON g.id = e.id WHERE e.shown = 0 AND g.what IS NOT \(Store.listing) ORDER BY e.taken DESC LIMIT ?", [n]) { c in
                (Listed(id: c.text(0)!, taken: Date(timeIntervalSince1970: c.double(1)), favourite: c.flag(2), video: c.flag(3), place: c.text(4), albums: [], what: c.text(5)!), c.text(6))
            }
            return try some.map { l, asset in
                var l = l
                l.albums = try r.rows("SELECT DISTINCT title FROM album WHERE id IN (SELECT album FROM album_photo WHERE photo IN (?, ?)) ORDER BY title", [l.id, asset ?? l.id]) { $0.text(0)! }
                return l
            }
        }
    }
    /** Those that the list has and must not: no longer on the wall, whatever became of them. */
    public func toUnlist() -> [String] { quietly([]) { try r.rows("SELECT id FROM listed WHERE id NOT IN (SELECT id FROM \(Store.every) WHERE shown = 0)") { $0.text(0)! } } }
    /** `sure`: the list has them now. Before that it may have them, so that they are taken out again whatever happens in between. */
    public func listed(_ some: [Listed], sure: Bool) { quietly(()) { try w.together { for l in some { try w.run("INSERT OR REPLACE INTO listed VALUES (?, ?)", l.id, sure ? l.what : "") } } } }
    /** nil: the whole list is gone. */
    public func unlisted(_ ids: [String]?) { quietly(()) { try w.together { if let ids { for i in ids { try w.run("DELETE FROM listed WHERE id = ?", i) } } else { try w.run("DELETE FROM listed") } } } }

    /** The same day in the years before, the newest year first. */
    public func onThisDay(_ d: Day) -> [(year: Int, photos: [Photo])] {
        let all = photos("shown = 0 AND strftime('%m%d', taken, 'unixepoch', 'localtime') = ?", [String(format: "%02d%02d", d.month, d.day)]).filter { $0.day.year < d.year }
        return Dictionary(grouping: all, by: \.day.year).sorted { $0.key > $1.key }.map { ($0.key, $0.value) }
    }
    public func counts() -> Counts {
        quietly(Counts()) {
            var c = Counts()
            if let t = try r.one("SELECT count(*), sum(video) FROM \(Store.every) WHERE shown = 0", [], { ($0.int(0), $0.int(1)) }) { c.videos = t.1; c.photos = t.0 - t.1 }
            if let t = try r.one("SELECT sum(safe), count(*) FROM remote WHERE shown >= 0", [], { ($0.int(0), $0.int(1)) }) { c.safe = t.0; c.unsafe = t.1 - t.0 }
            c.onlyHere = try r.one("SELECT count(*) FROM local WHERE asset_id IS NULL AND error IS NOT 'removed'", []) { $0.int(0) } ?? 0
            let there = offered
            for f in try safeHere() { if there.contains(f.0) { c.inCleanup += 1 } else { c.freeable += 1; c.freeableBytes += f.1 } }
            return c
        }
    }
    /** On the phone, and with every copy checked on storage. */
    public func freeable() -> [String] { quietly([]) { try free().map(\.0) } }
    /** What Cleanup offers is not counted here too: there the photo goes, and here only its file. */
    private func free() throws -> [(String, Int64)] {
        let there = offered
        return try safeHere().filter { !there.contains($0.0) }
    }
    private func safeHere() throws -> [(String, Int64)] { try r.rows("SELECT l.id, l.size FROM local l JOIN remote x ON x.id = l.asset_id WHERE x.safe = 1 AND l.size > 0 AND l.hidden = 0 AND NOT EXISTS (SELECT 1 FROM edited d WHERE d.id = l.id AND d.waits = 1)") { ($0.text(0)!, Int64($0.int(1))) } }
    private let offers = NSLock()
    private var given = Set<String>()
    /** What Cleanup offered when it was last worked out. */
    public var offered: Set<String> { get { offers.withLock { given } } set { offers.withLock { given = newValue } } }

    // What can go, and journeys

    /** The photos on this phone, for the rules of what can go. One that nobody looked at yet, or that has changed since, is not offered, nor what is locked or archived. */
    public func loose() -> [Loose] {
        quietly([]) {
            try r.rows("""
                SELECT l.id, l.taken, l.width, l.height, l.size, l.sha1, k.light, k.colour, k.sharp, l.video, l.kind, l.name,
                  l.favourite = 1 OR coalesce(k.keep, 0) = 1 OR k.id IS NULL OR k.stamp <> l.modified OR k.fixed = 1 OR l.id IN (SELECT photo FROM album_photo) OR coalesce(l.asset_id, '') IN (SELECT photo FROM album_photo),
                  l.read = 1 AND l.camera IS NULL FROM local l LEFT JOIN looked k ON k.id = l.id WHERE l.shown = 0 AND l.hidden = 0
                """) { c in
                let light = c.bytes(6).flatMap { $0.count < 256 ? nil : SmallPicture(light: [UInt8]($0), colour: [UInt8](c.bytes(7) ?? Data())) }
                let size = c.int(4), name = c.text(11) ?? ""
                // What was sent in a message has lost its camera.
                return Loose(c.text(0)!, takenAt: Int64(c.double(1) * 1000), width: c.int(2), height: c.int(3), bytes: Int64(size), checksum: size > 0 ? c.text(5) : nil, small: light, sharp: c.none(8) ? nil : c.double(8), video: c.flag(9),
                             screenshot: (c.text(10) ?? "").contains("screenshot"), received: c.flag(13) || name.range(of: "-WA[0-9]{4}", options: .regularExpression) != nil, kept: c.flag(12))
            }
        }
    }
    /** Photos that nobody looked at yet, or that changed since, the newest first, each with when it changed. */
    public func toLook(_ n: Int) -> [(String, Double)] { quietly([]) { try w.rows("SELECT l.id, l.modified \(Store.notLooked) ORDER BY l.taken DESC LIMIT ?", [n]) { ($0.text(0)!, $0.double(1)) } } }
    public func leftToLook() -> Int { quietly(0) { try w.one("SELECT count(*) \(Store.notLooked)") { $0.int(0) } ?? 0 } }
    private static let notLooked = "FROM local l LEFT JOIN looked k ON k.id = l.id AND k.stamp = l.modified AND k.light IS NOT NULL WHERE l.shown = 0 AND l.hidden = 0 AND k.id IS NULL"
    public func looked(_ id: String, _ stamp: Double, _ p: SmallPicture?, sharp: Double?, fixed: Bool) {
        // Nothing to see is a byte that is no picture: SQLite takes no bytes for nothing at all.
        let light = p.map { Data($0.light) } ?? Data([0]), colour = p.map { Data($0.colour) } ?? Data([0])
        quietly(()) { try w.run("INSERT INTO looked (id, stamp, light, colour, sharp, fixed) VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET stamp = excluded.stamp, light = excluded.light, colour = excluded.colour, sharp = excluded.sharp, fixed = excluded.fixed", id, stamp, light, colour, sharp, fixed) }
    }
    /** Files that are as large as another, and whose checksum nobody has reckoned: they may be the same. */
    public func sameSize() -> [String] { quietly([]) { try w.rows("SELECT id FROM local WHERE sha1 IS NULL AND size > 0 AND shown = 0 AND hidden = 0 AND size IN (SELECT size FROM local WHERE shown = 0 AND hidden = 0 GROUP BY size HAVING count(*) > 1)") { $0.text(0)! } } }
    /** Somebody said that these stay, or takes that back. */
    public func stay(_ ids: [String], _ on: Bool) { write { for id in ids { try w.run("INSERT INTO looked (id, stamp, keep) VALUES (?, -1, ?) ON CONFLICT (id) DO UPDATE SET keep = excluded.keep", id, on) } } }
    /** The photos of the library that go along when these go from the phone: not those of which the phone keeps the same file once more. That one is the photo from then on. */
    public func goWith(_ ids: [String]) -> [String] {
        let going = Set(ids)
        return quietly([]) {
            let assets = Set(try ids.compactMap { id in try w.one("SELECT asset_id FROM local WHERE id = ?", [id]) { $0.text(0) } ?? nil })
            return try assets.filter { a in try w.rows("SELECT id FROM local WHERE asset_id = ? OR sha1 IN (SELECT sha1 FROM local WHERE asset_id = ? AND sha1 IS NOT NULL)", [a, a]) { $0.text(0)! }.allSatisfy(going.contains) }.sorted()
        }
    }

    /** What the wall has, with the day and the place of each where they are known. */
    public func taken(_ zone: TimeZone = .current) -> [TakenPhoto] {
        struct Where { var id: String, at: Double, lat: Double?, lon: Double?, kind, city, state, country: String? }
        let all = quietly([Where]()) {
            try r.rows("SELECT e.id, e.taken, l.lat, l.lon, l.kind, b.place, b.state, b.country FROM \(Store.every) e LEFT JOIN local l ON l.id = e.local_id LEFT JOIN about b ON e.local_id IS NULL AND b.id = e.id WHERE e.shown = 0") { c in
                Where(id: c.text(0)!, at: c.double(1), lat: c.none(2) ? nil : c.double(2), lon: c.none(3) ? nil : c.double(3), kind: c.text(4), city: c.text(5), state: c.text(6), country: c.text(7))
            }
        }
        // Many photos are of one place, and finding its town takes a while.
        var near = [String: Places.Town?](), towns = [String: Spot?]()
        return all.map { p in
            var at: Spot?, town: String?, country = p.country
            if let lat = p.lat, let lon = p.lon, lat != 0 || lon != 0 {
                let k = "\(Int((lat * 100).rounded())) \(Int((lon * 100).rounded()))", t = near[k] ?? Places.shared.nearest(lat, lon)
                near[k] = .some(t)
                at = Spot(lat, lon); town = t?.city; country = t?.country
            } else if let city = p.city, let land = p.country {
                // Of those in the library only the town is known here, which is near enough.
                let k = "\(land) \(p.state ?? "") \(city)", t = towns[k] ?? Places.shared.at(city, p.state, land)
                towns[k] = .some(t)
                at = t; town = t == nil ? nil : city
            }
            let clock = Date(timeIntervalSince1970: p.at), day = Int(((p.at + Double(zone.secondsFromGMT(for: clock))) / 86_400).rounded(.down))
            return TakenPhoto(p.id, takenAt: Int64(p.at * 1000), day: day, place: at, town: town, country: country, screenshot: (p.kind ?? "").contains("screenshot"))
        }
    }
    public func answered() -> [ClosedRange<Int>] { quietly([]) { try r.rows("SELECT first, last FROM answered") { $0.int(0) ... max($0.int(0), $0.int(1)) } } }
    public func answer(_ first: Int, _ last: Int, _ on: Bool) { write { if on { try w.run("INSERT OR IGNORE INTO answered VALUES (?, ?)", first, last) } else { try w.run("DELETE FROM answered WHERE first = ? AND last = ?", first, last) } } }

    public func details(_ id: String) -> Details? {
        quietly(nil) {
            let albums = try q.rows("SELECT title FROM album WHERE id IN (SELECT album FROM album_photo WHERE photo = ? OR photo = (SELECT asset_id FROM local WHERE id = ?)) ORDER BY title", [id, id]) { $0.text(0)! }
            if let d = try q.one("SELECT name, camera, lens, words, places, size, asset_id FROM local WHERE id = ?", [id], { c in (Details(name: c.text(0), camera: c.text(1), lens: c.text(2), words: c.text(3), place: c.text(4), size: Int64(c.int(5)), copies: nil, onPhone: true, sent: !c.none(6), albums: albums), c.text(6)) }) {
                var out = d.0
                if let a = d.1 { out.copies = try asset(a)?.copies }
                return out
            }
            guard let a = try asset(id) else { return nil }
            let words = try q.one("SELECT words FROM remote WHERE id = ?", [id]) { $0.text(0) } ?? nil
            let b = try q.one("SELECT camera, lens, places FROM about WHERE id = ?", [id]) { ($0.text(0), $0.text(1), $0.text(2)) }
            return Details(name: a.originalName, camera: b?.0, lens: b?.1, words: words, place: b?.2, size: a.sizeBytes, copies: a.copies, onPhone: false, sent: true, albums: albums)
        }
    }
    private func asset(_ id: String) throws -> Asset? { try r.one("SELECT json FROM remote WHERE id = ?", [id]) { $0.text(0) }.flatMap { $0 }.flatMap { try? JSONDecoder().decode(Asset.self, from: Data($0.utf8)) } }

    // Albums

    public func albums() -> [AlbumRow] {
        // A locked photo is no cover: another of its photos is.
        let locked = "SELECT id FROM local WHERE shown = 2 UNION SELECT id FROM remote WHERE shown = 2 UNION SELECT asset_id FROM local WHERE shown = 2 AND asset_id IS NOT NULL"
        return quietly([]) { try r.rows("SELECT id, title, source, count, CASE WHEN cover IN (\(locked)) THEN (SELECT photo FROM album_photo WHERE album = album.id AND photo NOT IN (\(locked)) LIMIT 1) ELSE cover END, shared, role FROM album ORDER BY source, place, title") { AlbumRow(id: $0.text(0)!, title: $0.text(1)!, source: AlbumRow.Source(rawValue: $0.int(2)) ?? .phone, count: $0.int(3), cover: $0.text(4), shared: $0.flag(5), role: $0.text(6)) } }
    }
    /** All albums of one source as they are now, with the photos in them. An album without a list of photos keeps the one it had. */
    public func albums(_ source: AlbumRow.Source, _ all: [(AlbumRow, [String]?)]) {
        write {
            let had = Set(try w.rows("SELECT id FROM album WHERE source = ?", [source.rawValue]) { $0.text(0)! })
            for id in had.subtracting(all.map(\.0.id)) { try w.run("DELETE FROM album WHERE id = ?", id); try w.run("DELETE FROM album_photo WHERE album = ?", id) }
            var touched = Set<String>()
            for (n, (a, photos)) in all.enumerated() {
                try w.run("INSERT INTO album VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET title = excluded.title, count = excluded.count, cover = excluded.cover, shared = excluded.shared, role = excluded.role, place = excluded.place", a.id, a.title, source.rawValue, a.count, a.cover, a.shared, a.role, n)
                guard let photos else { continue }
                let before = Set(try w.rows("SELECT photo FROM album_photo WHERE album = ?", [a.id]) { $0.text(0)! }), now = Set(photos)
                for p in before.subtracting(now) { try w.run("DELETE FROM album_photo WHERE album = ? AND photo = ?", a.id, p) }
                for p in now.subtracting(before) { try w.run("INSERT OR IGNORE INTO album_photo VALUES (?, ?)", a.id, p) }
                touched.formUnion(before.symmetricDifference(now))
            }
            for p in touched { try index(p) }
        }
    }

    // Finding

    private static let long: DateFormatter = { let d = DateFormatter(); d.dateFormat = "d MMMM yyyy EEEE MMM"; return d }()
    /** Writes anew what a photo is found by. */
    private func index(_ id: String) throws {
        let albums = try w.rows("SELECT title FROM album WHERE id IN (SELECT album FROM album_photo WHERE photo = ?)", [id]) { $0.text(0)! }.joined(separator: " ")
        struct Words { var name, words, camera, kind, place: String?; var taken: Double; var video, live: Bool }
        guard let f = try w.one("SELECT name, words, camera, kind, places, taken, video, live FROM local WHERE id = ?", [id], { Words(name: $0.text(0), words: $0.text(1), camera: $0.text(2), kind: $0.text(3), place: $0.text(4), taken: $0.double(5), video: $0.flag(6), live: $0.flag(7)) })
            ?? (try w.one("SELECT json, x.words, taken, video, live, trim(coalesce(b.camera, '') || ' ' || coalesce(b.words, '')), b.kind, b.places FROM remote x LEFT JOIN about b ON b.id = x.id WHERE x.id = ?", [id], { c in Words(name: c.text(0).flatMap { try? JSONDecoder().decode(Asset.self, from: Data($0.utf8)) }?.originalName, words: c.text(1), camera: c.text(5), kind: c.text(6), place: c.text(7), taken: c.double(2), video: c.flag(3), live: c.flag(4)) }))
        else { return }
        try w.run("INSERT OR IGNORE INTO row (id) VALUES (?)", id)
        let n = try w.one("SELECT n FROM row WHERE id = ?", [id]) { $0.int(0) }!
        try w.run("DELETE FROM look WHERE rowid = ?", n)
        let at = Date(timeIntervalSince1970: f.taken), d = Day(at)
        let date = "\(Store.long.string(from: at)) \(d.year) \(String(format: "%02d %02d", d.month, d.day))"
        let kind = [f.video ? "video videos" : "photo photos", f.live ? "live" : "", f.kind ?? ""].joined(separator: " ")
        // IMG_2041 is one word to the table, so its number is given beside it.
        let name = f.name.map { "\($0) \($0.replacingOccurrences(of: "_", with: " "))" }
        try w.run("INSERT INTO look (rowid, name, words, date, camera, kind, album, place) VALUES (?,?,?,?,?,?,?,?)", n, name, f.words, date, f.camera, kind, albums, f.place)
    }

    /** Every word must be there, as the start of a word at least. The newest first. */
    public func find(_ text: String) -> [Photo] {
        var words = text.lowercased().split { !($0.isLetter || $0.isNumber) }.map(String.init)
        if words.isEmpty { return [] }
        let hearts = words.filter { $0.count > 3 && ("favourites".hasPrefix($0) || "favorites".hasPrefix($0)) }
        words.removeAll { hearts.contains($0) }
        var rule = "shown = 0", args = [Any?]()
        if !hearts.isEmpty { rule += " AND favourite = 1" }
        if !words.isEmpty { rule += " AND id IN (SELECT id FROM row WHERE n IN (SELECT rowid FROM look WHERE look MATCH ?))"; args.append(words.map { "\"\($0)\"*" }.joined(separator: " AND ")) }
        return photos(rule, args, order: "taken DESC, id")
    }
    /** Places there are photos of, the most frequent first. */
    public func places(_ n: Int = 12) -> [Found] { some("place", n) }
    public func cameras(_ n: Int = 4) -> [Found] { some("camera", n) }
    /** On the phone or not. The newest of them stands for all. */
    private func some(_ what: String, _ n: Int) -> [Found] {
        quietly([]) {
            try r.rows("""
                SELECT what, count(*), id, max(taken) FROM (SELECT \(what) AS what, id, taken FROM local WHERE \(what) IS NOT NULL AND shown = 0
                UNION ALL SELECT b.\(what), x.id, x.taken FROM about b JOIN remote x ON x.id = b.id WHERE b.\(what) IS NOT NULL AND x.shown = 0 AND NOT EXISTS (SELECT 1 FROM local y WHERE y.asset_id = x.id))
                GROUP BY what ORDER BY 2 DESC, what LIMIT ?
                """, [n]) { Found(name: $0.text(0)!, count: $0.int(1), cover: $0.text(2) ?? "") }
        }
    }
    public func years() -> [Int] { quietly([]) { try r.rows("SELECT DISTINCT CAST(strftime('%Y', taken, 'unixepoch', 'localtime') AS INTEGER) FROM \(Store.every) WHERE shown = 0 ORDER BY 1 DESC") { $0.int(0) } } }

    // What somebody does. It is so at once here, and waits for the server.

    public func favourite(_ ids: [String], _ on: Bool) { change(ids, .favourite, on ? "1" : "0") }
    public func show(_ ids: [String], _ in_: Shown) { change(ids, .visibility, ["timeline", "archive", "locked"][in_.rawValue]) }
    public func describe(_ id: String, _ text: String) { change([id], .description, text) }
    /** For what is only on storage. It can come back for 30 days. */
    public func trash(_ ids: [String]) { change(ids, .trash, nil) }
    public func restore(_ ids: [String]) { change(ids, .restore, nil) }

    private func change(_ ids: [String], _ what: Waiting.What, _ value: String?) {
        write {
            for id in ids {
                let asset = try w.one("SELECT asset_id FROM local WHERE id = ?", [id]) { $0.text(0) } ?? nil
                for (table, key) in [("local", id), ("remote", asset ?? id)] { try apply(table, key, what, value) }
                if what == .description { try index(id) }
            }
            try later(what, ids, value)
        }
    }
    private func apply(_ table: String, _ id: String, _ what: Waiting.What, _ value: String?) throws {
        switch what {
        case .favourite: try w.run("UPDATE \(table) SET favourite = ? WHERE id = ?", value == "1", id)
        case .visibility: try w.run("UPDATE \(table) SET shown = ? WHERE id = ?", ["timeline": 0, "archive": 1, "locked": 2][value ?? ""] ?? 0, id)
        case .description: try w.run("UPDATE \(table) SET words = ? WHERE id = ?", value, id)
        case .taken: try w.run("UPDATE \(table) SET taken = ? WHERE id = ?", Double(value ?? "") ?? 0, id)
        case .trash: if table == "remote" { try w.run("UPDATE remote SET shown = -1 WHERE id = ?", id) }
        case .restore: if table == "remote" { try w.run("UPDATE remote SET shown = 0 WHERE id = ?", id) }
        }
    }
    /** Of two changes of one thing the later counts. What is not in the library yet is told when it gets there. */
    private func later(_ what: Waiting.What, _ ids: [String], _ value: String?) throws {
        let assets = try ids.compactMap { id in try w.one("SELECT asset_id FROM local WHERE id = ?", [id], { $0.text(0) }) ?? (try w.one("SELECT id FROM remote WHERE id = ?", [id]) { $0.text(0) } ?? nil) }
        if assets.isEmpty { return }
        let now = Set(assets), same = what == .restore || what == .trash ? ["trash", "restore"] : [what.rawValue]
        var undone = Set<String>()
        for p in try w.rows("SELECT n, what, ids, value FROM pending WHERE tries = 0 AND what IN (\(same.map { _ in "?" }.joined(separator: ",")))", same, Store.waiting) {
            let left = p.ids.filter { !now.contains($0) }
            if left.count == p.ids.count { continue }
            // Deleted and brought back before anybody heard of it: nothing happened.
            if p.what == .trash && what == .restore { undone.formUnion(now.intersection(p.ids)) }
            if left.isEmpty { try w.run("DELETE FROM pending WHERE n = ?", p.n) } else { try w.run("UPDATE pending SET ids = ? WHERE n = ?", Store.list(left), p.n) }
        }
        let tell = assets.filter { !undone.contains($0) }
        if !tell.isEmpty { try w.run("INSERT INTO pending (what, ids, value, made) VALUES (?, ?, ?, ?)", what.rawValue, Store.list(tell), value, Date().timeIntervalSince1970) }
    }
    private static func list(_ ids: [String]) -> String { String(decoding: (try? JSONEncoder().encode(ids)) ?? Data("[]".utf8), as: UTF8.self) }
    private static func waiting(_ c: SQLite.Row) -> Waiting {
        Waiting(n: c.int(0), what: Waiting.What(rawValue: c.text(1)!)!, ids: (try? JSONDecoder().decode([String].self, from: Data(c.text(2)!.utf8))) ?? [], value: c.text(3))
    }
    public func waiting() -> [Waiting] { quietly([]) { try w.rows("SELECT n, what, ids, value FROM pending ORDER BY n", [], Store.waiting) } }
    /** From here on it may have reached the server, so it is not taken back quietly any more. */
    func trying(_ n: Int) { quietly(()) { try w.run("UPDATE pending SET tries = tries + 1 WHERE n = ?", n) } }
    func told(_ n: Int) { quietly(()) { try w.run("DELETE FROM pending WHERE n = ?", n) } }

    // The backup

    /** What to send next: the newest first, so that what was just taken is safe soonest. */
    public func due(now: Date = Date(), not: Set<String> = [], limit: Int = 1) -> [Due] {
        quietly([]) {
            Array(try r.rows("SELECT id, taken, video, sha1, tries FROM local WHERE asset_id IS NULL AND next_try <= ? AND error IS NOT 'removed' ORDER BY tries > 0, taken DESC LIMIT ?", [now.timeIntervalSince1970, limit + not.count]) {
                Due(id: $0.text(0)!, taken: Date(timeIntervalSince1970: $0.double(1)), video: $0.flag(2), sha1: $0.text(3), tries: $0.int(4))
            }.filter { !not.contains($0.id) }.prefix(limit))
        }
    }
    /**
     * Photos of the phone that may be in the library already: something there was
     * taken in the same second, or whole quarters of an hour apart, as two clocks
     * are, or is exactly as large, as with a video whose file says another time.
     * Their checksum says whether it is so; until then the wall shows both.
     */
    public func twins(limit: Int = 20) -> [String] {
        quietly([]) {
            try r.rows("""
                SELECT l.id FROM local l WHERE l.asset_id IS NULL AND l.sha1 IS NULL AND l.error IS NOT 'removed' AND (
                EXISTS (SELECT 1 FROM remote x WHERE x.shown IN (0, 1, 2) AND x.taken BETWEEN l.taken - 50400 AND l.taken + 50400 AND x.video = l.video AND abs(x.taken - l.taken - round((x.taken - l.taken) / 900.0) * 900) < 1.5 AND NOT EXISTS (SELECT 1 FROM local o WHERE o.asset_id = x.id))
                OR l.size IN (SELECT json_extract(json, '$.sizeBytes') FROM remote WHERE shown >= 0 AND id NOT IN (SELECT asset_id FROM local WHERE asset_id IS NOT NULL))
                ) ORDER BY l.taken DESC LIMIT ?
                """, [limit]) { $0.text(0)! }
        }
    }
    /** What the wall needs of the library's own photos, the newest first. */
    public func onlyThere(limit: Int) -> [String] { quietly([]) { try r.rows("SELECT id FROM remote x WHERE shown = 0 AND edit IS NULL AND NOT EXISTS (SELECT 1 FROM local WHERE asset_id = x.id) ORDER BY taken DESC LIMIT ?", [limit]) { $0.text(0)! } } }
    /** The photo is in the library already, sent from somewhere else; or somebody deleted it there, and then it stays out. */
    public func hashed(_ id: String, _ sum: String) -> (there: Bool, removed: Bool) {
        quietly((false, false)) {
            try w.run("UPDATE local SET sha1 = ? WHERE id = ?", sum, id)
            if let a = try w.one("SELECT id FROM remote WHERE sha1 = ? AND shown >= 0", [sum], { $0.text(0)! }) { try w.run("UPDATE local SET asset_id = ?, error = NULL WHERE id = ?", a, id); return (true, false) }
            guard try w.one("SELECT 1 FROM removed WHERE sha1 = ?", [sum], { $0.int(0) }) != nil else { return (false, false) }
            try w.run("UPDATE local SET error = 'removed' WHERE id = ?", id)
            return (false, true)
        }
    }
    public func sent(_ id: String, _ a: Asset, sha1: String?) {
        write {
            try keep([a])
            try w.run("UPDATE local SET asset_id = ?, sha1 = coalesce(?, sha1), error = NULL, tries = 0 WHERE id = ?", a.id, sha1, id)
            // What was done to it before it got there is told now.
            guard let l = try w.one("SELECT favourite, shown, words FROM local WHERE id = ?", [id], { ($0.flag(0), $0.int(1), $0.text(2)) }) else { return }
            if l.0 != (a.favourite ?? false) { try later(.favourite, [id], l.0 ? "1" : "0") }
            if l.1 > 0 { try later(.visibility, [id], l.1 == 1 ? "archive" : "locked") }
            if let t = l.2, !t.isEmpty { try later(.description, [id], t) }
        }
    }
    public func failed(_ id: String, _ why: String, next: Date) { write { try w.run("UPDATE local SET error = ?, tries = tries + 1, next_try = ? WHERE id = ?", why, next.timeIntervalSince1970, id) } }
    /** Somebody else sends these for now; or not any more. */
    public func handed(_ ids: [String], until: Date) { if ids.isEmpty { return }; write { for id in ids { try w.run("UPDATE local SET next_try = ? WHERE id = ?", until.timeIntervalSince1970, id) } } }
    /** Someone asked for another try now. */
    public func tryAgain() { quietly(()) { try w.run("UPDATE local SET next_try = 0 WHERE next_try > 0") } }

    // The library

    /** Photos that are only in the library, of which nobody has asked yet where and with what they were taken; the newest first. */
    func toAsk(_ n: Int) -> [String] {
        quietly([]) { try w.rows("SELECT x.id FROM remote x LEFT JOIN about b ON b.id = x.id WHERE x.shown >= 0 AND (b.id IS NULL OR b.old = 1) ORDER BY x.taken DESC LIMIT ?", [n]) { $0.text(0)! } }
    }
    /** One of which the server says nothing is not asked for again. */
    func learn(_ all: [String: About?]) {
        write {
            for (id, a) in all {
                try w.run("INSERT OR REPLACE INTO about (id, camera, lens, words, kind, place, places, state, country) VALUES (?,?,?,?,?,?,?,?,?)", id, a?.camera, a?.lens, a?.words, a?.kind, a?.town, a?.places, a?.place?.state, a?.place?.country)
                if try w.one("SELECT 1 FROM local WHERE asset_id = ?", [id], { $0.int(0) }) == nil { try index(id) }
            }
        }
    }

    func keep(_ all: [Asset]) throws {
        for a in all {
            let shown = a.shown?.rawValue ?? -1
            try w.run("""
                INSERT INTO remote (id, library, video, live, taken, duration, width, height, favourite, shown, safe, sha1, json, edit, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT (id) DO UPDATE SET taken = excluded.taken, duration = excluded.duration, width = excluded.width, height = excluded.height, favourite = excluded.favourite, shown = excluded.shown, safe = excluded.safe, sha1 = excluded.sha1, json = excluded.json, edit = excluded.edit, revision = excluded.revision
                """, a.id, a.libraryId, a.video, a.motion ?? false, a.taken.timeIntervalSince1970, Double(a.durationMs ?? 0) / 1000, a.width ?? 1, a.height ?? 1, a.favourite ?? false, shown, a.safe, a.sha1, String(decoding: (try? JSONEncoder().encode(a)) ?? Data(), as: UTF8.self), a.edit?.updatedAt, a.edit?.revision ?? 0)
            if let s = a.sha1, a.trashedAt == nil {
                try w.run("UPDATE local SET asset_id = ?, error = NULL WHERE asset_id IS NULL AND sha1 = ?", a.id, s)
                try w.run("DELETE FROM removed WHERE sha1 = ?", s)
            }
            // The phone follows what another device did.
            if shown >= 0 { try w.run("UPDATE local SET shown = ? WHERE asset_id = ?", shown, a.id) }
            if try w.one("SELECT 1 FROM local WHERE asset_id = ?", [a.id], { $0.int(0) }) == nil { try index(a.id) }
        }
        // What was done here and is not told yet is newer than what the server says.
        let ids = Set(all.map(\.id))
        for p in try w.rows("SELECT n, what, ids, value FROM pending ORDER BY n", [], Store.waiting) {
            for id in p.ids where ids.contains(id) {
                try apply("remote", id, p.what, p.value)
                if let l = try w.one("SELECT id FROM local WHERE asset_id = ?", [id], { $0.text(0)! }) { try apply("local", l, p.what, p.value) }
            }
        }
    }
    /** `changed`: something is another now, and nobody says what: it may be the place. */
    public func keep(assets: [Asset], changed: Bool = false) { write { try keep(assets); if changed { for a in assets { try w.run("UPDATE about SET old = 1 WHERE id = ?", a.id) } } } }
    /** No longer in the library: if it is on the phone, it is only there now, and it does not go back by itself. */
    public func drop(_ id: String) {
        write {
            try w.run("INSERT OR IGNORE INTO removed SELECT sha1 FROM local WHERE asset_id = ? AND sha1 IS NOT NULL", id)
            try w.run("UPDATE local SET asset_id = NULL, error = 'removed' WHERE asset_id = ?", id)
            try w.run("DELETE FROM remote WHERE id = ?", id)
            try w.run("DELETE FROM about WHERE id = ?", id)
            try w.run("DELETE FROM tiny WHERE id = ?", id)
        }
    }
    /** Photos that were sent and are not in the copy of the library: archived, in the trash, or gone. The server knows. */
    func unknown() -> [String] { quietly([]) { try w.rows("SELECT asset_id FROM local WHERE asset_id IS NOT NULL AND asset_id NOT IN (SELECT id FROM remote)") { $0.text(0)! } } }
    func forgetLibrary() { write { try w.run("DELETE FROM remote"); try w.run("UPDATE about SET old = 1") } }

    /** Whose library this is. For anybody else nothing of it is true; the phone's own photos stay as they are. */
    public func belong(to who: String?) {
        if word("whose") == who { return }
        write {
            for t in ["remote", "removed", "pending", "about"] { try w.run("DELETE FROM \(t)") }
            try w.run("DELETE FROM word WHERE k NOT LIKE 'phone:%'")
            try w.run("DELETE FROM album_photo WHERE album IN (SELECT id FROM album WHERE source = 1)")
            try w.run("DELETE FROM album WHERE source = 1")
            try w.run("UPDATE local SET asset_id = NULL, error = NULL, tries = 0, next_try = 0")
            // What was done to a photo of this phone stays true of it.
            try w.run("DELETE FROM edited WHERE edit IS NULL")
            try w.run("UPDATE edited SET waits = 1, at = NULL")
        }
        word("whose", who)
    }
}
