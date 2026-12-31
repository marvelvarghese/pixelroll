import AppIntents
import CoreSpotlight
import Engine
import SwiftUI
import UniformTypeIdentifiers

/**
 * Photos that somebody asks Siri for. Off until it is switched on. The photos on the wall are
 * given to the phone's own list in words: the day, the place, the albums and whether it is a
 * favourite, never a picture, and the list cannot be read while the phone is locked. One that is
 * locked, archived or deleted is taken out at once; where that fails, the whole list is made again.
 */
@MainActor final class Siri {
    static let shared = Siri()
    static var on: Bool { Model.shared.settings.siri }
    private let index = CSSearchableIndex(name: "photos", protectionClass: .complete)
    private var busy = false, again = false
    /** What the phrases can be said with, when Siri was last told. */
    private var names = [String]()

    func changed() {
        guard Siri.on || Model.shared.store.word("listed") != nil else { return }
        if busy { again = true; return }
        busy = true
        Task { await run(); busy = false; if again { again = false; changed() } }
    }
    private func run() async {
        let store = Model.shared.store
        guard Siri.on else {
            do { try await index.deleteAllSearchableItems() } catch { return }
            store.unlisted(nil); store.word("listed", nil)
            tell([])
            return
        }
        store.word("listed", "1")
        guard await clear(store) else { return }
        tell(store.places().map(\.name) + store.albums().map(\.title))
        while Siri.on, !again {
            let some = await Task.detached(priority: .utility) { Calm.wait(4); return store.toList(200) }.value
            if some.isEmpty { return }
            // Noted before it is given, so that nothing is ever in the list that this app has forgotten about.
            store.listed(some, sure: false)
            do { try await index.indexAppEntities(some.map(PhotoEntity.init)) } catch { return }
            store.listed(some, sure: true)
        }
    }
    private func clear(_ store: Store) async -> Bool {
        let gone = await Task.detached(priority: .userInitiated) { store.toUnlist() }.value
        if gone.isEmpty { return true }
        do { try await index.deleteAppEntities(identifiedBy: gone, ofType: PhotoEntity.self); store.unlisted(gone); return true } catch {}
        do { try await index.deleteAllSearchableItems(); store.unlisted(nil); return true } catch { return false }
    }
    private func tell(_ now: [String]) { if now != names { names = now; PixelRollShortcuts.updateAppShortcutParameters() } }

    // Answers

    static func found(_ a: Wanted) -> [Photo] { on ? Model.shared.store.asked(a) : [] }
    /** - Parameter where_: "from Munnar", as it is said after "photos". */
    static func answer(_ a: Wanted, _ where_: String) async -> (String, Answer) {
        let m = Model.shared
        guard on else { return ("Siri can't look here yet. Switch it on in PixelRoll, under Settings, Photos.", Answer()) }
        let all = m.store.asked(a)
        guard !all.isEmpty else { return ("There are no photos \(where_) in PixelRoll.", Answer()) }
        let said = "\(Said.photos(all.count)) \(where_)."
        // Whoever locked the app does not want them seen without it.
        if m.settings.lock { return ("\(said) PixelRoll is locked, so open it to see them.", Answer()) }
        var out = Answer(more: max(0, all.count - Answer.most))
        for p in all.prefix(Answer.most) { out.photos.append((p, await picture(p))) }
        return (said, out)
    }
    /** What there is of it within two seconds: a small one is better than none. */
    private static func picture(_ p: Photo) async -> UIImage? {
        let pictures = Model.shared.pictures
        var best = pictures.atOnce(p.id)
        let look = Task { @MainActor in for await i in pictures.some(p, side: 300) { best = i } }
        let late = Task { try? await Task.sleep(for: .seconds(2)); look.cancel() }
        await look.value
        late.cancel()
        return best
    }
    /** In the app, which may have to start first. */
    static func open(_ id: String) async {
        for _ in 0 ..< 50 where Root.shared?.viewIfLoaded?.window == nil { try? await Task.sleep(for: .milliseconds(100)) }
        guard let root = Root.shared, let p = found(.these([id])).first else { return }
        root.dismiss(animated: false)
        root.viewer.show(p, of: Model.shared.store.wall(), from: nil)
    }
}

/** What is seen under Siri's words. A press on one opens it in the app. */
struct Answer: View {
    static let most = 9
    var photos = [(Photo, UIImage?)]()
    var more = 0
    var body: some View {
        if !photos.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 3), spacing: 3) {
                    ForEach(photos, id: \.0.id) { p, i in
                        Button(intent: OpenPhoto(PhotoEntity(p))) {
                            Color.pressed.aspectRatio(1, contentMode: .fit).overlay { if let i { Image(uiImage: i).resizable().scaledToFill().accessibilityHidden(true) } }.clipShape(.rect(cornerRadius: 8))
                        }
                        .buttonStyle(.plain).accessibilityLabel(Said.aloud(p))
                    }
                }
                if more > 0 { Text("And \(more.formatted()) more").font(.subheadline).foregroundStyle(.secondary) }
            }
            .padding(12)
        }
    }
}

// What there is to ask about

struct PhotoEntity: IndexedEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Photo"
    static let defaultQuery = PhotoQuery()
    let id: String
    let video: Bool
    let albums: [String]
    @Property(title: "Date") var taken: Date
    @Property(title: "Place") var place: String?
    @Property(title: "Favourite") var favourite: Bool

    init(id: String, taken: Date, place: String?, favourite: Bool, video: Bool, albums: [String] = []) {
        self.id = id; self.video = video; self.albums = albums
        self.taken = taken; self.place = place; self.favourite = favourite
    }
    init(_ p: Photo) { self.init(id: p.id, taken: p.taken, place: p.place, favourite: p.favourite, video: p.video) }
    init(_ l: Listed) { self.init(id: l.id, taken: l.taken, place: l.place, favourite: l.favourite, video: l.video, albums: l.albums) }

    var displayRepresentation: DisplayRepresentation {
        let day = taken.formatted(date: .long, time: .omitted), kind = video ? "Video" : "Photo"
        return DisplayRepresentation(title: "\(place ?? kind)", subtitle: "\(day)")
    }
    var attributeSet: CSSearchableItemAttributeSet {
        let a = defaultAttributeSet
        a.contentType = (video ? UTType.movie : UTType.image).identifier
        a.contentCreationDate = taken
        a.city = place
        a.keywords = albums + (favourite ? ["favourite", "favorite"] : [])
        return a
    }
}
struct PhotoQuery: EntityStringQuery {
    @MainActor func entities(for ids: [String]) async throws -> [PhotoEntity] { Siri.found(.these(ids)).map(PhotoEntity.init) }
    @MainActor func entities(matching words: String) async throws -> [PhotoEntity] { Siri.found(.words(words)).prefix(100).map(PhotoEntity.init) }
    @MainActor func suggestedEntities() async throws -> [PhotoEntity] { Siri.found(.favourites).prefix(10).map(PhotoEntity.init) }
}

struct PlaceEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Place"
    static let defaultQuery = PlaceQuery()
    let id: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(id)") }
}
struct PlaceQuery: EntityStringQuery {
    @MainActor private func all() -> [PlaceEntity] { Siri.on ? Model.shared.store.places(500).map { PlaceEntity(id: $0.name) } : [] }
    @MainActor func entities(for ids: [String]) async throws -> [PlaceEntity] { all().filter { ids.contains($0.id) } }
    @MainActor func entities(matching words: String) async throws -> [PlaceEntity] { all().filter { $0.id.localizedStandardContains(words) } }
    @MainActor func suggestedEntities() async throws -> [PlaceEntity] { Array(all().prefix(50)) }
}

struct AlbumEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Album"
    static let defaultQuery = AlbumQuery()
    let id: String
    let title: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}
struct AlbumQuery: EntityStringQuery {
    @MainActor private func all() -> [AlbumEntity] { Siri.on ? Model.shared.store.albums().map { AlbumEntity(id: $0.id, title: $0.title) } : [] }
    @MainActor func entities(for ids: [String]) async throws -> [AlbumEntity] { all().filter { ids.contains($0.id) } }
    @MainActor func entities(matching words: String) async throws -> [AlbumEntity] { all().filter { $0.title.localizedStandardContains(words) } }
    @MainActor func suggestedEntities() async throws -> [AlbumEntity] { Array(all().prefix(50)) }
}

enum When: String, AppEnum {
    case today, yesterday, thisWeek, lastWeek, thisMonth, lastMonth, thisYear, lastYear
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Time"
    static let caseDisplayRepresentations: [When: DisplayRepresentation] = [
        .today: "today", .yesterday: "yesterday", .thisWeek: "this week", .lastWeek: "last week",
        .thisMonth: "this month", .lastMonth: "last month", .thisYear: "this year", .lastYear: "last year",
    ]
    var span: Span { Span(rawValue: rawValue)! }
    var said: String { switch self { case .today: "from today"; case .yesterday: "from yesterday"; case .thisWeek: "from this week"; case .lastWeek: "from last week"; case .thisMonth: "from this month"; case .lastMonth: "from last month"; case .thisYear: "from this year"; case .lastYear: "from last year" } }
}

// What can be said. None of it answers while the phone is locked.

struct ShowFavourites: AppIntent {
    static let title: LocalizedStringResource = "Show Favourites"
    static let description = IntentDescription("Shows your favourite photos in PixelRoll.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
        let (words, view) = await Siri.answer(.favourites, "among your favourites")
        return .result(dialog: "\(words)", view: view)
    }
}
struct ShowPlace: AppIntent {
    static let title: LocalizedStringResource = "Show Photos of a Place"
    static let description = IntentDescription("Shows photos in PixelRoll that were taken in a town.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "Place") var place: PlaceEntity
    static var parameterSummary: some ParameterSummary { Summary("Show photos from \(\.$place)") }
    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
        let (words, view) = await Siri.answer(.place(place.id), "from \(place.id)")
        return .result(dialog: "\(words)", view: view)
    }
}
struct ShowAlbum: AppIntent {
    static let title: LocalizedStringResource = "Show an Album"
    static let description = IntentDescription("Shows the photos of an album in PixelRoll.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "Album") var album: AlbumEntity
    static var parameterSummary: some ParameterSummary { Summary("Show the album \(\.$album)") }
    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
        let (words, view) = await Siri.answer(.album(album.id), "in \(album.title)")
        return .result(dialog: "\(words)", view: view)
    }
}
struct ShowTime: AppIntent {
    static let title: LocalizedStringResource = "Show Photos of a Time"
    static let description = IntentDescription("Shows photos in PixelRoll from a day, a week, a month or a year.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "Time") var time: When
    static var parameterSummary: some ParameterSummary { Summary("Show photos from \(\.$time)") }
    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
        let (words, view) = await Siri.answer(.time(time.span.range()), time.said)
        return .result(dialog: "\(words)", view: view)
    }
}
struct OpenPhoto: OpenIntent {
    static let title: LocalizedStringResource = "Open Photo"
    static let description = IntentDescription("Opens a photo in PixelRoll.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "Photo") var target: PhotoEntity
    init() {}
    init(_ p: PhotoEntity) { target = p }
    @MainActor func perform() async throws -> some IntentResult {
        await Siri.open(target.id)
        return .result()
    }
}

struct PixelRollShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ShowFavourites(), phrases: ["Show my favourites in \(.applicationName)", "Show my \(.applicationName) favourites", "Show my favorites in \(.applicationName)"], shortTitle: "Favourites", systemImageName: "heart")
        AppShortcut(intent: ShowPlace(), phrases: ["Show photos from \(\.$place) in \(.applicationName)", "Show my \(.applicationName) photos from \(\.$place)", "Show photos of a place in \(.applicationName)"], shortTitle: "A Place", systemImageName: "mappin.and.ellipse")
        AppShortcut(intent: ShowTime(), phrases: ["Show photos from \(\.$time) in \(.applicationName)", "Show my \(.applicationName) photos from \(\.$time)", "Show photos of a time in \(.applicationName)"], shortTitle: "A Time", systemImageName: "calendar")
        AppShortcut(intent: ShowAlbum(), phrases: ["Show the album \(\.$album) in \(.applicationName)", "Show \(\.$album) in \(.applicationName)", "Show an album in \(.applicationName)"], shortTitle: "An Album", systemImageName: "rectangle.stack")
    }
}
