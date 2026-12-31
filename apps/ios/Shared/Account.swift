import Engine
import Foundation
import Security

/** Shared between the app and its upload extension. */
enum Shared {
    static let group = "group.app.pixelroll.ios"
    /** Where both can reach it; without the group, where only the app can. */
    static let folder: URL = {
        let f = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) ?? URL.applicationSupportDirectory
        try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        return f
    }()
    nonisolated(unsafe) static let settings = UserDefaults(suiteName: group) ?? .standard
    static func store() throws -> Store {
        let file = folder.appending(path: "photos.db")
        let s = try Store(file.path)
        // A phone that is locked still backs up. The names of photos are not on a computer's backup of it.
        for end in ["", "-wal", "-shm"] { try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path + end) }
        var f = file, v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? f.setResourceValues(v)
        return s
    }
}

/** Who is signed in, where, and what of theirs this phone sends to. No secret is in it. */
struct Account: Codable, Equatable {
    var server: String, user: String, email: String, name: String?, org: String, library: String?, hasStorage: Bool
    /** The workspace's name in the website's addresses. */
    var slug: String?
    var initial: String { String((name ?? email).prefix(1)).uppercased() }

    static var current: Account? {
        get { Shared.settings.data(forKey: "account").flatMap { try? JSONDecoder().decode(Account.self, from: $0) } }
        set { Shared.settings.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "account") }
    }
    /** This phone, to the server: a random word, made once. */
    static var device: String {
        if let d = Shared.settings.string(forKey: "device") { return d }
        let d = UUID().uuidString.lowercased()
        Shared.settings.set(d, forKey: "device")
        return d
    }
}

/** The session, in the keychain, on this phone only, and there once the phone was unlocked after it was started. */
final class Keychain: Keep, @unchecked Sendable {
    static let shared = Keychain()
    private let lock = NSLock()
    private let base: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "app.pixelroll.session", kSecAttrAccount: "held"]

    func read() -> Held? { lock.withLock { get() } }
    func swap(_ old: Held, _ new: Held) -> Bool { lock.withLock { get() == old && put(new) } }
    @discardableResult func write(_ h: Held?) -> Bool { lock.withLock { h.map(put) ?? (SecItemDelete(base as CFDictionary) == errSecSuccess) } }

    private func get() -> Held? {
        var q = base, out: CFTypeRef?
        q[kSecReturnData] = true
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return try? JSONDecoder().decode(Held.self, from: d)
    }
    private func put(_ h: Held) -> Bool {
        guard let d = try? JSONEncoder().encode(h) else { return false }
        let new: [CFString: Any] = [kSecValueData: d, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let r = SecItemUpdate(base as CFDictionary, new as CFDictionary)
        return r == errSecSuccess || (r == errSecItemNotFound && SecItemAdd(base.merging(new) { a, _ in a } as CFDictionary, nil) == errSecSuccess)
    }
}
