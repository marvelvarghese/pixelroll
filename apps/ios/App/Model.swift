import Engine
import Photos
import SwiftUI

/** Light or dark, or as the phone is. */
enum Look: String, CaseIterable {
    case phone, light, dark
    var words: String { switch self { case .phone: "As the phone"; case .light: "Light"; case .dark: "Dark" } }
    var style: UIUserInterfaceStyle { switch self { case .phone: .unspecified; case .light: .light; case .dark: .dark } }
}

/** What the person set, on this phone. */
@MainActor @Observable final class Settings {
    private let d = UserDefaults.standard
    var newestLast: Bool { didSet { d.set(newestLast, forKey: "newestLast") } }
    var sections: Bool { didSet { d.set(sections, forKey: "sections") } }
    var bigFavourites: Bool { didSet { d.set(bigFavourites, forKey: "bigFavourites") } }
    var look: Look { didSet { d.set(look.rawValue, forKey: "look"); Root.shared?.view.window?.overrideUserInterfaceStyle = look.style } }
    /** The card at the left has looked out once. */
    var looked: Bool { didSet { d.set(looked, forKey: "looked") } }
    var haptics: Bool { didSet { d.set(!haptics, forKey: "quiet") } }
    var playVideos: Bool { didSet { d.set(playVideos, forKey: "playVideos") } }
    var lock: Bool { didSet { d.set(lock, forKey: "lock") } }
    var size: Int { didSet { d.set(size, forKey: "size") } }
    var wifiOnly: Bool { didSet { Shared.settings.set(wifiOnly, forKey: "wifiOnly") } }
    var largeCharging: Bool { didSet { Shared.settings.set(largeCharging, forKey: "largeCharging") } }
    /** What is locked is hidden in Apple's Photos too: the last choice stays. */
    var hides: Bool { didSet { d.set(!hides, forKey: "locksHere") } }
    /** A word once a week at most, when there is much to clean up. */
    var nudges: Bool { didSet { d.set(!nudges, forKey: "noNudges") } }
    /** Photos on the wall are in the phone's own list, for Siri. */
    var siri: Bool { didSet { d.set(siri, forKey: "siri"); Siri.shared.changed() } }
    var backup: Bool { didSet { Shared.settings.set(backup, forKey: "backup") } }
    init() {
        d.register(defaults: ["newestLast": true, "playVideos": true, "size": 1])
        Shared.settings.register(defaults: ["wifiOnly": true, "largeCharging": true])
        newestLast = d.bool(forKey: "newestLast"); sections = d.bool(forKey: "sections"); bigFavourites = d.bool(forKey: "bigFavourites"); looked = d.bool(forKey: "looked"); look = Look(rawValue: d.string(forKey: "look") ?? "") ?? .phone; haptics = !d.bool(forKey: "quiet"); playVideos = d.bool(forKey: "playVideos"); lock = d.bool(forKey: "lock"); hides = !d.bool(forKey: "locksHere"); nudges = !d.bool(forKey: "noNudges"); siri = d.bool(forKey: "siri"); size = d.integer(forKey: "size")
        wifiOnly = Shared.settings.bool(forKey: "wifiOnly"); largeCharging = Shared.settings.bool(forKey: "largeCharging"); backup = Shared.settings.bool(forKey: "backup")
    }
}

extension Notification.Name { /** With the ids of photos that were edited. */ static let pictureChanged = Notification.Name("pictureChanged") }

/** A line at the bottom, with a way back where there is one. */
struct Told: Equatable { let id = UUID(); let text: String; var undo: (() -> Void)?; static func == (a: Told, b: Told) -> Bool { a.id == b.id } }

/** What the screens show. All of it comes from the database; what somebody does goes there first. */
@MainActor @Observable final class Model {
    static let shared = Model()
    @ObservationIgnored let store: Store
    @ObservationIgnored let phone: Phone
    @ObservationIgnored let pictures: Pictures
    @ObservationIgnored lazy var backup = Backup(self)
    let settings = Settings()

    /** The oldest first. */
    private(set) var wall: [Photo] = []
    private(set) var albums: [AlbumRow] = []
    private(set) var counts = Counts()
    /** Goes up with every change, for pages that read something else. */
    private(set) var version = 0
    private(set) var loaded = false
    private(set) var access = Phone.access
    private(set) var account: Account?
    private(set) var signedOut = false
    private(set) var people: [Member] = []
    var told: Told?

    @ObservationIgnored private(set) var api: Api?
    @ObservationIgnored private var sync: Sync?
    @ObservationIgnored private let reading = DispatchQueue(label: "model", qos: .userInitiated)
    @ObservationIgnored private var due = false
    /** Pictures of edited photos are on their way (Editor.swift). */
    @ObservationIgnored var keeping = false

    private init() {
        do { store = try Shared.store() } catch {
            // A database that cannot be opened is made anew: all of it can be found again.
            for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(at: Shared.folder.appending(path: "photos.db" + end)) }
            store = try! Shared.store()
        }
        phone = Phone(store)
        pictures = Pictures(store)
        account = Account.current
        connect()
        store.changed = { DispatchQueue.main.async { MainActor.assumeIsolated { Model.shared.soon(); Siri.shared.changed() } } }
        phone.stale = { ids in DispatchQueue.main.async { MainActor.assumeIsolated { Model.shared.pictures.forget(ids); NotificationCenter.default.post(name: .pictureChanged, object: ids) } } }
        phone.looked = { DispatchQueue.main.async { MainActor.assumeIsolated { Model.shared.loaded = true; Model.shared.backup.start(); Locked.shared.tidy() } } }
    }
    func start() {
        // The first wall is read before the first frame: it is the first thing on the screen.
        wall = store.wall()
        loaded = !wall.isEmpty
        soon()
        phone.start()
        catchUp()
        Siri.shared.changed()
    }
    func came() {
        let now = Phone.access
        if now != access { access = now; phone.start() }
        catchUp()
        backup.start()
    }
    func askAccess() async { access = await Phone.ask(); phone.start() }

    /** Reads again, once for many changes. */
    private func soon() {
        if due { return }
        due = true
        reading.async { [store] in
            usleep(16_000)
            Calm.wait(4)
            DispatchQueue.main.async { MainActor.assumeIsolated { self.due = false } }
            let w = store.wall(), a = store.albums(), c = store.counts()
            DispatchQueue.main.async { MainActor.assumeIsolated {
                if w != self.wall {
                    // Edited on another phone or on the web, or taken back there: what is in memory of it is another picture.
                    let was = Dictionary(self.wall.map { ($0.id, $0.there) }, uniquingKeysWith: { a, _ in a }), new = Set(w.filter { p in was[p.id].map { $0 != p.there } ?? false }.map(\.id))
                    if !new.isEmpty { self.store.looksNew(new); self.pictures.looksNew(new) }
                    self.wall = w
                    if !new.isEmpty { NotificationCenter.default.post(name: .pictureChanged, object: new) }
                }
                if a != self.albums { self.albums = a }
                if c != self.counts { self.counts = c }
                self.version += 1
            } }
        }
    }

    // What somebody does

    /** What was done to a photo, to be done to others, until the app ends. */
    var copied: PhotoEdit?
    func say(_ t: String, undo: (() -> Void)? = nil) { withAnimation(Animation(.menus)) { told = Told(text: t, undo: undo) } }

    func favourite(_ photos: [Photo], _ on: Bool) {
        let ids = photos.map(\.id)
        for i in wall.indices where ids.contains(wall[i].id) { wall[i].favourite = on }
        store.favourite(ids, on)
        let here = photos.compactMap(\.localId)
        if !here.isEmpty { Task { try? await Phone.favourite(here, on) } }
        catchUp()
    }
    func move(_ photos: [Photo], to place: Shown) {
        let ids = photos.map(\.id)
        if place != .wall { wall.removeAll { p in ids.contains(p.id) } }
        store.show(ids, place)
        catchUp()
        guard place != .wall else { return }
        Haptic.done.play()
        say("\(Said.photos(ids.count)) archived") { [self] in
            store.show(ids, .wall)
            Haptic.undo.play()
            catchUp()
            say("Back in place")
        }
    }
    /** Here at once, and in Apple's Photos when a copy that PixelRoll can show is made. */
    func lock(_ photos: [Photo], hide: Bool) {
        let ids = photos.map(\.id)
        wall.removeAll { p in ids.contains(p.id) }
        store.show(ids, .locked)
        catchUp()
        Haptic.done.play()
        say("\(ids.count.formatted()) moved to Locked") { [self] in Haptic.undo.play(); unlock(photos) }
        if hide { Task { let n = await Locked.shared.hide(photos); if n > 0 { say("The Photos app still shows \(n.formatted()) of them") } } }
    }
    func unlock(_ photos: [Photo]) {
        store.show(photos.map(\.id), .wall)
        catchUp()
        Task {
            let n = await Locked.shared.bringBack(photos)
            say(n == 0 ? "\(photos.count.formatted()) taken out of Locked" : "Unhide \(n == 1 ? "it" : "them") in the Photos app to see \(n == 1 ? "it" : "them") there too")
        }
    }
    /** What is on the phone goes after Apple's own question; a copy on storage goes to the library's trash, for 30 days too. */
    func delete(_ photos: [Photo]) async -> Bool {
        let hid = Set(store.hidden().map(\.id))
        if photos.contains(where: { hid.contains($0.id) }) { say("The original is in the Photos app, under Hidden. Delete it there, or take it out of Locked first."); return false }
        // A photo of the library stays while the phone keeps its file once more.
        let here = photos.compactMap(\.localId), there = store.goWith(here) + photos.filter { $0.localId == nil }.compactMap(\.assetId)
        if !here.isEmpty { do { try await Phone.delete(here) } catch { return false } }
        Haptic.delete.play()
        let ids = Set(photos.map(\.id))
        wall.removeAll { ids.contains($0.id) }
        if !there.isEmpty { store.trash(there) }
        if !here.isEmpty { store.gone(here) }
        catchUp()
        if here.isEmpty {
            say("\(Said.photos(photos.count)) deleted") { [self] in store.restore(there); Haptic.undo.play(); catchUp(); say("Back in place") }
        } else { say("\(Said.photos(photos.count)) in Recently deleted") }
        return true
    }
    func add(_ photos: [Photo], to album: AlbumRow) async {
        do {
            if album.source == .phone { try await Phone.add(photos.compactMap(\.localId), to: album.id); phone.look() } else {
                guard let api, let account else { return }
                _ = try await api.addToAlbum(account.org, album.id, photos.compactMap(\.assetId))
                store.word("albums", nil)
                catchUp()
            }
            Haptic.done.play()
            say("Added to \(album.title)")
        } catch { say(Model.words(error)) }
    }
    @discardableResult func makeAlbum(_ name: String, _ photos: [Photo]) async -> Bool {
        do { try await Phone.makeAlbum(name, photos.compactMap(\.localId)); phone.look(); Haptic.done.play(); say("Added to \(name)"); return true } catch { say(Model.words(error)); return false }
    }
    func delete(album a: AlbumRow) async {
        do {
            if a.source == .phone { try await Phone.deleteAlbum(a.id); phone.look() } else if let api, let account { try await api.deleteAlbum(account.org, a.id); store.word("albums", nil); catchUp() }
            say("Album deleted. Its photos are still here.")
        } catch { if a.source == .library { say(Model.words(error)) } }
    }
    static func words(_ e: Error) -> String { e is NoNetwork ? "This needs a connection" : "That did not work. Try again." }

    // The account, when there is one

    private static var net: Net {
        #if DEBUG
        if Trial.nowhere { return Flight() }
        #endif
        return WebNet()
    }
    private func connect() {
        let net = Model.net
        guard let a = account, let s = Session(a.server, net: net, keep: Keychain.shared), let api = Api(a.server, net: net, tokens: s) else { api = nil; sync = nil; pictures.server = nil; return }
        self.api = api
        sync = Sync(api, org: a.org, store: store)
        pictures.server = (api, a.org)
    }
    func signedIn(_ a: Account, _ h: Held) {
        store.belong(to: "\(a.server) \(a.user) \(a.org)")
        Keychain.shared.write(h)
        Account.current = a
        account = a
        signedOut = false
        connect()
        catchUp()
    }
    func signOut() async {
        try? await api?.logout()
        settings.backup = false
        backup.stop()
        Keychain.shared.write(nil)
        Account.current = nil
        account = nil
        connect()
        store.belong(to: nil)
    }
    private func keep(_ change: (inout Account) -> Void) { guard var a = account else { return }; change(&a); if a != account { Account.current = a; account = a } }
    func slug(_ s: String) { keep { $0.slug = s } }
    func rename(_ to: String) async throws { guard let api else { return }; let n = try await api.rename(to).displayName; keep { $0.name = n } }
    func storageConnected() { guard var a = account else { return }; a.hasStorage = true; Account.current = a; account = a }

    /** Changes go out and come in, when there is a way. When there is none, nothing is said and nothing is lost. */
    func catchUp() {
        guard let sync, let api, let account else { return }
        Task {
            do {
                try await sync.run()
                phone.match()
                keepEdits()
                pictures.fill()
                Locked.shared.tidy()
                if people.isEmpty { people = (try? await api.members(account.org))?.filter { $0.subjectId != account.user && $0.subjectType != "service_principal" } ?? [] }
            } catch let e as ApiError where e.signedOut { signedOut = true } catch {}
        }
    }
    func name(of user: String) -> String { user == account?.user ? "You" : people.first { $0.subjectId == user }?.displayName ?? "Somebody" }
}
