import Foundation
import SQLite3

/** What SQLite said when something did not work. */
public struct DbError: Error, CustomStringConvertible { public let description: String }

/** One connection to a database, used by one thread at a time. */
final class SQLite {
    private var db: OpaquePointer?
    private let lock = NSRecursiveLock()
    private var known: [String: OpaquePointer] = [:]
    private static let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(_ file: String, readOnly: Bool = false) throws {
        let flags = readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
        guard sqlite3_open_v2(file, &db, flags | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else { throw fault() }
        sqlite3_busy_timeout(db, 5000)
        if !readOnly { try run("PRAGMA journal_mode = WAL"); try run("PRAGMA synchronous = NORMAL") }
    }
    deinit { for s in known.values { sqlite3_finalize(s) }; sqlite3_close_v2(db) }

    private func fault() -> DbError { DbError(description: db.flatMap { sqlite3_errmsg($0) }.map { String(cString: $0) } ?? "No database") }

    struct Row {
        let s: OpaquePointer
        func int(_ i: Int32) -> Int { Int(sqlite3_column_int64(s, i)) }
        func double(_ i: Int32) -> Double { sqlite3_column_double(s, i) }
        func flag(_ i: Int32) -> Bool { sqlite3_column_int64(s, i) != 0 }
        func text(_ i: Int32) -> String? { sqlite3_column_text(s, i).map { String(cString: $0) } }
        func bytes(_ i: Int32) -> Data? { sqlite3_column_blob(s, i).map { Data(bytes: $0, count: Int(sqlite3_column_bytes(s, i))) } }
        func none(_ i: Int32) -> Bool { sqlite3_column_type(s, i) == SQLITE_NULL }
    }

    private func bound(_ sql: String, _ args: [Any?]) throws -> OpaquePointer {
        var s = known[sql]
        if s == nil {
            guard sqlite3_prepare_v2(db, sql, -1, &s, nil) == SQLITE_OK, let made = s else { throw fault() }
            known[sql] = made
        }
        guard let s else { throw fault() }
        sqlite3_reset(s)
        sqlite3_clear_bindings(s)
        for (n, a) in args.enumerated() {
            let i = Int32(n + 1)
            switch a {
            case nil: sqlite3_bind_null(s, i)
            case let v as String: sqlite3_bind_text(s, i, v, -1, SQLite.copy)
            case let v as Bool: sqlite3_bind_int64(s, i, v ? 1 : 0)
            case let v as Int: sqlite3_bind_int64(s, i, Int64(v))
            case let v as Int64: sqlite3_bind_int64(s, i, v)
            case let v as Double: sqlite3_bind_double(s, i, v)
            case let v as Data: _ = v.withUnsafeBytes { sqlite3_bind_blob(s, i, $0.baseAddress, Int32(v.count), SQLite.copy) }
            default: throw DbError(description: "Cannot keep a \(type(of: a!))")
            }
        }
        return s
    }

    /** - Returns: how many rows it changed. */
    @discardableResult func run(_ sql: String, _ args: Any?...) throws -> Int { try run(sql, args) }
    @discardableResult func run(_ sql: String, _ args: [Any?]) throws -> Int {
        lock.lock(); defer { lock.unlock() }
        let s = try bound(sql, args)
        defer { sqlite3_reset(s) }
        while true {
            let r = sqlite3_step(s)
            if r == SQLITE_DONE { return Int(sqlite3_changes(db)) }
            if r != SQLITE_ROW { throw fault() }
        }
    }
    func rows<T>(_ sql: String, _ args: [Any?] = [], _ read: (Row) -> T) throws -> [T] {
        lock.lock(); defer { lock.unlock() }
        let s = try bound(sql, args)
        defer { sqlite3_reset(s) }
        var out = [T]()
        while true {
            let r = sqlite3_step(s)
            if r == SQLITE_DONE { return out }
            if r != SQLITE_ROW { throw fault() }
            out.append(read(Row(s: s)))
        }
    }
    func one<T>(_ sql: String, _ args: [Any?] = [], _ read: (Row) -> T) throws -> T? { try rows(sql, args, read).first }
    func together(_ work: () throws -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        if sqlite3_get_autocommit(db) == 0 { return try work() }
        try run("BEGIN IMMEDIATE")
        do { try work(); try run("COMMIT") } catch { _ = try? run("ROLLBACK"); throw error }
    }
}
