import Engine
import SwiftUI

/** A set of photos with a page of its own. */
enum Shelf: Hashable {
    case album(AlbumRow), favourites, videos, phone, archive, locked
    var title: String { switch self { case let .album(a): a.title; case .favourites: "Favourites"; case .videos: "Videos"; case .phone: "On this phone"; case .archive: "Archive"; case .locked: "Locked" } }
    @MainActor var photos: [Photo] {
        let m = Model.shared
        return switch self {
        case let .album(a): m.store.photos(album: a.id)
        case .favourites: m.wall.filter(\.favourite)
        case .videos: m.wall.filter(\.video)
        case .phone: m.wall.filter { $0.localId != nil }
        case .archive: m.store.wall(.archive)
        case .locked: m.store.wall(.locked)
        }
    }
    var none: (Sign, String) { switch self { case .favourites: (.heart, "No favourites yet"); case .videos: (.video, "No videos yet"); case .archive: (.archive, "Nothing in the archive"); case .locked: (.lock, "Nothing is locked"); default: (.album, "This album is empty") } }
}

/** A photo that fills its place, wherever it comes from. */
struct Picture: View {
    let id: String?
    var side: CGFloat = 200
    var whole = false
    @State private var image: UIImage?
    @Environment(\.displayScale) private var scale
    var body: some View {
        ZStack {
            Color.pressed
            if let image { Image(uiImage: image).resizable().aspectRatio(contentMode: whole ? .fit : .fill) }
        }
        .task(id: id) {
            guard let id else { image = nil; return }
            image = Model.shared.pictures.atOnce(id)
            guard let p = Model.shared.store.photos(ids: [id]).first else { return }
            for await i in Model.shared.pictures.some(p, side: side * scale) { image = i }
        }
    }
}
/** A picture as wide as its place, cut to a shape; the words on it do not make it larger. */
struct Cut: View {
    let id: String?
    var side: CGFloat = 200
    var body: some View { Color.clear.overlay { Picture(id: id, side: side).allowsHitTesting(false).accessibilityHidden(true) }.clipped().contentShape(.rect) }
}

struct Title<End: View>: View {
    let text: String
    @ViewBuilder let end: End
    var body: some View {
        HStack(spacing: 8) { Text(text).mona(33, 760, 118, most: 48).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader); Spacer(minLength: 0); end; AccountButton() }.padding(.top, 6).padding(.bottom, 14)
    }
}
struct RoundButton: View {
    let sign: Sign, label: String, act: () -> Void
    var body: some View { Button(action: act) { Icon(sign).foregroundStyle(Color.ink).frame(width: 48, height: 48).contentShape(.circle) }.glassEffect(.regular.interactive(), in: .circle).accessibilityLabel(label) }
}

struct AlbumsPage: View {
    @Binding var inside: Bool
    private let m = Model.shared
    @Namespace private var space
    @State private var way = [Shelf]()
    @State private var naming = false
    @State private var name = ""
    @State private var memory = [(year: Int, photos: [Photo])]()
    @State private var showsMemory = false
    @State private var tidying: MonthToTidy?
    @State private var cleans = false
    @State private var trip: Trip?
    @State private var showsTrips = false
    private let cleaning = Cleaning.shared
    @Environment(\.dynamicTypeSize) private var letters

    var body: some View {
        NavigationStack(path: $way) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Title(text: "Albums") { RoundButton(sign: .plus, label: "New album") { name = ""; naming = true } }
                    if let first = memory.first?.photos.first { onThisDay(first) }
                    if let t = cleaning.trips.first { TripCard(trip: t) { trip = t }.padding(.bottom, 18) }
                    LazyVGrid(columns: letters.isAccessibilitySize ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 10), GridItem(.flexible())], spacing: 10) {
                        quick(.favourites, .heart); quick(.videos, .video); quick(.phone, .phone); quick(.archive, .archive)
                    }
                    .padding(.bottom, 20)
                    if m.albums.isEmpty { Text("Albums you make are here and in the phone's own Photos.").mona(15).foregroundStyle(Color.soft).padding(.bottom, 22) }
                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible())], spacing: 18) { ForEach(m.albums) { cover($0) } }.padding(.bottom, 22)
                    Rows {
                        if let t = MonthToTidy.next(m.wall) { Button { tidying = t } label: { Row(go: .tidy, "Tidy up \(t.name)", more: "Swipe to keep or delete") }.accessibilityIdentifier("tidy") }
                        Button { cleans = true } label: { Row(go: .bin, "Cleanup", more: cleaning.untidy.count > 0 ? "\(cleaning.untidy.count.formatted()) to look through" : "Copies, blurry photos and old screenshots") }.accessibilityIdentifier("cleanup")
                        if cleaning.trips.count > 1 { Button { showsTrips = true } label: { Row(go: .place, "Trips", more: "\((cleaning.trips.count - 1).formatted()) more") }.accessibilityIdentifier("trips") }
                        Button { Task { if await Unlock.ask("Opens your locked photos") { Locked.shared.open = true; way.append(.locked) } } } label: { Row(go: .lock, "Locked", more: "Opens with this phone's lock") }
                    }
                }
                .padding(.horizontal, 18).padding(.bottom, 30)
            }
            .safeAreaPadding(.bottom, MainBar.height)
            .background(Color.page)
            .toolbarVisibility(.hidden, for: .navigationBar)
            .navigationDestination(for: Shelf.self) { s in ShelfPage(shelf: s).navigationTransition(.zoom(sourceID: s, in: space)) }
        }
        .onChange(of: way.isEmpty) { inside = !way.isEmpty }
        .onChange(of: way) { if !way.contains(.locked) { Locked.shared.open = false } }
        .onChange(of: Locked.shared.open) { if !Locked.shared.open, way.contains(.locked) { var t = Transaction(); t.disablesAnimations = true; withTransaction(t) { way.removeAll { $0 == .locked } } } }
        .onChange(of: m.version, initial: true) { memory = m.store.onThisDay(Day(Date())); cleaning.find() }
        .alert("New album", isPresented: $naming) { TextField("Name", text: $name); Button("Cancel", role: .cancel) {}; Button("Make") { let n = name.trimmingCharacters(in: .whitespaces); if !n.isEmpty { Task { await m.makeAlbum(n, []) } } } }
        .fullScreenCover(isPresented: $showsMemory) { MemoryPage(years: memory).navigationTransition(.zoom(sourceID: "memory", in: space)) }
        .fullScreenCover(item: $tidying) { TidyPage(it: $0) }
        .fullScreenCover(isPresented: $cleans) { CleanupPage() }
        .fullScreenCover(item: $trip) { TripPage(trip: $0) }
        .fullScreenCover(isPresented: $showsTrips) { TripsPage() }
    }

    private func onThisDay(_ p: Photo) -> some View {
        Button { showsMemory = true } label: {
            Cut(id: p.id, side: 400).frame(height: 200)
                .overlay(alignment: .bottomLeading) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("On this day").mona(17, 700, 110, most: 32)
                        Text("\(Date().formatted(.dateTime.day().month(.wide))), \(memory.count == 1 ? "1 year" : "\(memory.count) years")").mona(14, most: 24).opacity(0.8)
                    }
                    .foregroundStyle(Color.ink).padding(.horizontal, 14).padding(.vertical, 9).background(Color.plate, in: .rect(cornerRadius: 16)).padding(12)
                }
                .clipShape(.rect(cornerRadius: 26))
        }
        .buttonStyle(Press()).matchedTransitionSource(id: "memory", in: space).padding(.bottom, 18).accessibilityIdentifier("memory")
    }
    private func quick(_ s: Shelf, _ i: Sign) -> some View {
        NavigationLink(value: s) {
            HStack(spacing: 10) { Icon(i).foregroundStyle(Color.petrol); Text(s.title).mona(15, 620).multilineTextAlignment(.leading); Spacer(minLength: 0) }
                .foregroundStyle(Color.ink).padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 52).background(Color.group, in: .rect(cornerRadius: 18))
        }
        .buttonStyle(Press()).matchedTransitionSource(id: s, in: space).accessibilityIdentifier("shelf.\(s.title)")
    }
    private func cover(_ a: AlbumRow) -> some View {
        NavigationLink(value: Shelf.album(a)) {
            VStack(alignment: .leading, spacing: 0) {
                Cut(id: a.cover).aspectRatio(1, contentMode: .fit).clipShape(.rect(cornerRadius: 20)).matchedTransitionSource(id: Shelf.album(a), in: space).padding(.bottom, 8)
                Text(a.title).mona(16, 650).lineLimit(2).multilineTextAlignment(.leading)
                Text(a.shared ? "\(a.count.formatted()), shared" : a.count.formatted()).mona(14).foregroundStyle(Color.soft)
            }
            .foregroundStyle(Color.ink)
        }
        .buttonStyle(Press()).accessibilityElement(children: .combine).accessibilityIdentifier("album")
    }
}

/** The top of an album: its cover, and its name on a plate. */
private final class Hero: UIView {
    let picture = UIImageView(), plate = UIView(), name = UILabel(), more = UILabel()
    init() {
        super.init(frame: .zero)
        picture.contentMode = .scaleAspectFill; picture.clipsToBounds = true; picture.backgroundColor = .pressed
        plate.backgroundColor = .plate; plate.layer.cornerRadius = 20
        name.font = Mona.scaled(23, 760, 116, most: 40); name.textColor = .ink; name.numberOfLines = 2; name.accessibilityTraits = .header
        more.font = Mona.scaled(14, most: 24); more.textColor = .soft
        addSubview(picture); addSubview(plate); plate.addSubview(name); plate.addSubview(more)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layoutSubviews() {
        super.layoutSubviews()
        picture.frame = bounds
        let w = bounds.width - 64, a = name.sizeThatFits(CGSize(width: w, height: 200)), b = more.sizeThatFits(CGSize(width: w, height: 100))
        plate.frame = CGRect(x: 14, y: bounds.height - a.height - b.height - 38, width: min(w, max(a.width, b.width)) + 36, height: a.height + b.height + 24)
        name.frame = CGRect(x: 18, y: 11, width: min(w, a.width), height: a.height)
        more.frame = CGRect(x: 18, y: 12 + a.height, width: min(w, b.width), height: b.height)
    }
}

struct ShelfPage: View {
    let shelf: Shelf
    @State private var state: WallState
    @State private var photos: [Photo]
    @State private var talking = false
    @State private var asking = false
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared

    init(shelf: Shelf) {
        self.shelf = shelf
        _state = State(initialValue: WallState(sizes: [1, 3, 5], header: Hero(), headerHeight: 390))
        _photos = State(initialValue: shelf.photos)
    }
    private var album: AlbumRow? { if case let .album(a) = shelf { m.albums.first { $0.id == a.id } ?? a } else { nil } }

    var body: some View {
        ZStack {
            if photos.isEmpty { Nothing(icon: shelf.none.0, line: shelf.none.1).frame(maxHeight: .infinity) } else { WallBox(state: state, photos: photos).ignoresSafeArea() }
        }
        .safeAreaInset(edge: .bottom) { if state.picking { PickBar(state: state).offset(y: MainBar.low) } }
        .background(Color.page)
        .toolbarVisibility(.hidden, for: .tabBar)
        .navigationTitle(photos.isEmpty ? shelf.title : "")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(state.picking)
        .toolbar {
            if state.picking {
                ToolbarItem(placement: .topBarLeading) { WhichMenu(state: state) }.sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { state.done() }.accessibilityIdentifier("done") }
            } else {
                if let a = album, a.source == .library, a.shared { ToolbarItem(placement: .topBarTrailing) { Button { talking = true } label: { Image(uiImage: .sign(.people)) }.accessibilityLabel("Comments") } }
                if !photos.isEmpty { ToolbarItem(placement: .topBarTrailing) { Button("Select") { state.wall.pick(true) }.accessibilityIdentifier("select") } }
                if let a = album, a.role == "owner" { ToolbarItem(placement: .topBarTrailing) { Menu { Button(role: .destructive) { asking = true } label: { Label { Text("Delete album") } icon: { Image(uiImage: .sign(.bin, 21)) } } } label: { Image(uiImage: .sign(.more, line: 3)) }.accessibilityLabel("More") } }
            }
        }
        .room(for: state.wall, top: 10)
        .onChange(of: m.version) { photos = shelf.photos; dress() }
        .onAppear { dress() }
        .sheet(isPresented: $talking) { if let a = album { TalkPage(album: a) } }
        .confirmationDialog("Delete this album? Its photos stay.", isPresented: $asking, titleVisibility: .visible) { Button("Delete album", role: .destructive) { if let a = album { Task { await m.delete(album: a); dismiss() } } } }
    }
    private func dress() {
        guard let hero = state.wall.header as? Hero else { return }
        hero.name.text = shelf.title
        hero.more.text = Said.photos(photos.count)
        hero.setNeedsLayout()
        let id = album?.cover ?? photos.first?.id
        guard let p = photos.first(where: { $0.id == id || $0.assetId == id }) ?? photos.first else { return }
        hero.picture.image = hero.picture.image ?? m.pictures.atOnce(p.id)
        m.pictures.ask(p, side: 1300, square: false, give: { [weak hero] i, _ in hero?.picture.image = i })
    }
}

/** Photos of this day in the years before, one after another. */
struct MemoryPage: View {
    let years: [(year: Int, photos: [Photo])]
    @State private var at = 0
    @State private var share = 0.0
    @State private var held = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var still
    private var all: [Photo] { years.flatMap { $0.photos.prefix(4) } }
    private let clock = Timer.publish(every: 1 / 30, on: .main, in: .common).autoconnect()

    var body: some View {
        let p = all[min(at, all.count - 1)], ago = Day(Date()).year - p.day.year
        GeometryReader { g in
            let high = g.size.height + g.safeAreaInsets.top + g.safeAreaInsets.bottom
            ZStack(alignment: .top) {
                Color.black
                ZStack { Picture(id: p.id, side: 1000).scaleEffect(still ? 1 : 1.02 + share * 0.1).frame(width: g.size.width, height: high).clipped().id(p.id).transition(.opacity) }
                    .contentShape(.rect)
                    .onTapGesture { step($0.x < g.size.width * 0.32 ? -1 : 1) }
                    .onLongPressGesture(minimumDuration: 0.3, perform: {}, onPressingChanged: { held = $0 })
                    .accessibilityElement().accessibilityLabel(Said.aloud(p)).accessibilityAction(named: "Next") { step(1) }.accessibilityAction(named: "Back") { step(-1) }
                VStack(spacing: 10) {
                    HStack(spacing: 4) { ForEach(all.indices, id: \.self) { n in Capsule().fill(.white.opacity(0.35)).overlay(alignment: .leading) { GeometryReader { b in Capsule().fill(.white).frame(width: b.size.width * (n < at ? 1 : n == at ? share : 0)) } }.frame(height: 3) } }
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 0) { Text(p.taken.formatted(.dateTime.day().month(.wide).year())).mona(17, 700, 110); Text(ago == 1 ? "1 year ago" : "\(ago) years ago").mona(14).opacity(0.8) }
                            .foregroundStyle(Color.ink).padding(.horizontal, 14).padding(.vertical, 9).background(Color.plate, in: .rect(cornerRadius: 16)).accessibilityElement(children: .combine).accessibilityIdentifier("memory.date")
                        Spacer()
                        RoundButton(sign: .close, label: "Close") { dismiss() }
                    }
                }
                .padding(.horizontal, 14).padding(.top, g.safeAreaInsets.top + 8)
            }
            .ignoresSafeArea()
        }
        .background(Color.black)
        .statusBarHidden()
        .onReceive(clock) { _ in if held || UIAccessibility.isVoiceOverRunning { return }; share += 1 / 30 / 4.2; if share >= 1 { step(1) } }
    }
    private func step(_ d: Int) {
        let n = at + d
        if n >= all.count { dismiss(); return }
        share = 0
        withAnimation(.easeInOut(duration: 0.45)) { at = max(0, n) }
    }
}

/** What there is to tidy: a month with enough in it, the newest first. */
struct MonthToTidy: Identifiable {
    let month: Day, photos: [Photo]
    var id: Int32 { month.n }
    var name: String { month.year == Day(Date()).year ? month.middle.formatted(.dateTime.month(.wide)) : Said.month(month) }
    static func next(_ wall: [Photo]) -> MonthToTidy? {
        let done = Set(UserDefaults.standard.stringArray(forKey: "tidied") ?? [])
        guard let p = wall.last(where: { !done.contains($0.id) && !$0.favourite }) else { return nil }
        let some = wall.filter { $0.day.year == p.day.year && $0.day.month == p.day.month && !done.contains($0.id) && !$0.favourite }
        return MonthToTidy(month: Day(p.day.year, p.day.month, 0), photos: Array(some.reversed().prefix(30)))
    }
}
private extension Day { var middle: Date { Day(year, max(1, month), 15).date } }

/** One card at a time: right keeps, left deletes. One question at the end, which is Apple's. */
struct TidyPage: View {
    let it: MonthToTidy
    @State private var left: [Photo]
    @State private var out = [Photo]()
    @State private var kept = 0
    @State private var by = CGSize.zero
    @State private var side = 0
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared
    init(it: MonthToTidy) { self.it = it; _left = State(initialValue: it.photos) }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                RoundButton(sign: .chev, label: "Back") { dismiss() }
                Text(it.name).mona(24, 740, 116, most: 36).accessibilityAddTraits(.isHeader)
                Spacer()
                if !left.isEmpty { Text("\(left.count) left").mona(15, 600).foregroundStyle(Color.soft).contentTransition(.numericText()).accessibilityIdentifier("tidy.left") }
            }
            .padding(.top, 6)
            if left.isEmpty { end } else { cards; buttons }
        }
        .foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.bottom, 10).background(Color.page)
    }
    private var cards: some View {
        GeometryReader { g in
            ZStack {
                ForEach(Array(left.prefix(3).enumerated()).reversed(), id: \.element.id) { n, p in
                    let near = n == 1 ? min(1, abs(by.width) / 160) : 0.0
                    let d = max(0, Double(n) - near)
                    Cut(id: p.id, side: 800).frame(width: g.size.width, height: g.size.height)
                        .overlay { if n == 0 { mark(.bin, .bad, .onBad, -by.width).padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing); mark(.check, .petrol, .onPetrol, by.width).padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading) } }
                        .clipShape(.rect(cornerRadius: 30))
                        .scaleEffect(1 - d * 0.05).offset(y: d * 14)
                        .rotationEffect(n == 0 ? .degrees(by.width / 22) : .zero).offset(n == 0 ? CGSize(width: by.width, height: by.height * 0.6) : .zero)
                        .accessibilityElement().accessibilityLabel(Said.aloud(p)).accessibilityHidden(n > 0).accessibilityIdentifier(n == 0 ? "tidy.card" : "")
                }
            }
            .gesture(DragGesture(minimumDistance: 6).onChanged { d in
                by = d.translation
                let s = by.width > 90 ? 1 : by.width < -90 ? -1 : 0
                if s != side { side = s; if s != 0 { Haptic.sort.play() } }
            }.onEnded { d in
                let s = d.velocity.width > 600 ? 1 : d.velocity.width < -600 ? -1 : side
                if s == 0 { withAnimation(Animation(.menus)) { by = .zero } } else { away(s) }
            })
        }
        .padding(.top, 18).padding(.bottom, 40)
    }
    private func mark(_ s: Sign, _ c: Color, _ on: Color, _ d: CGFloat) -> some View { Icon(s, 30, line: 2.4).foregroundStyle(on).frame(width: 64, height: 64).background(c, in: .circle).opacity(clamp(Double(d) / 90, 0, 1)) }
    private var buttons: some View {
        HStack(spacing: 28) {
            round(.bin, "Delete", "tidy.delete", .bad) { away(-1) }
            round(.heart, "Favourite", "tidy.heart", .petrol) { if let p = left.first { m.favourite([p], true) }; Haptic.heart.play(); away(1, felt: true) }
            round(.check, "Keep", "tidy.keep", .petrol) { away(1) }
        }
        .padding(.bottom, 8)
    }
    private func round(_ s: Sign, _ t: String, _ id: String, _ c: Color, _ f: @escaping () -> Void) -> some View {
        Button(action: f) { Icon(s, 28).foregroundStyle(c).frame(width: 68, height: 68).background(Color.group, in: .circle) }.buttonStyle(Press()).accessibilityLabel(t).accessibilityIdentifier(id)
    }
    private func away(_ s: Int, felt: Bool = false) {
        guard let p = left.first else { return }
        if !felt && side == 0 { Haptic.sort.play() }
        withAnimation(.easeIn(duration: 0.2)) { by.width = CGFloat(s) * 560 } completion: {
            left.removeFirst(); by = .zero; side = 0
            if s < 0 { out.append(p) } else { kept += 1; remember([p]) }
        }
    }
    private func remember(_ p: [Photo]) { let had = UserDefaults.standard.stringArray(forKey: "tidied") ?? []; UserDefaults.standard.set(Array((had + p.map(\.id)).suffix(5000)), forKey: "tidied") }
    private var end: some View {
        VStack(spacing: 10) {
            Spacer()
            ZStack { ForEach(Array(out.prefix(5).enumerated()), id: \.element.id) { n, p in Cut(id: p.id).frame(width: 110, height: 140).clipShape(.rect(cornerRadius: 14)).rotationEffect(.degrees((Double(n) - Double(min(out.count, 5) - 1) / 2) * 9), anchor: .bottom) } }.frame(height: 170)
            Text(out.isEmpty ? "All kept" : "\(out.count) to delete").mona(26, 740, 116)
            Text("\(kept) kept").mona(16).foregroundStyle(Color.soft).padding(.bottom, 16)
            if out.isEmpty { Button("Done") { Haptic.done.play(); dismiss() }.buttonStyle(Big()) } else {
                Button("Delete \(out.count)") { Task { if await m.delete(out) { dismiss() } } }.buttonStyle(Big(kind: .red)).accessibilityIdentifier("tidy.deleteAll")
                Button("Keep them") { remember(out); dismiss() }.buttonStyle(Big(kind: .plain))
            }
            Spacer()
        }
        .transition(.scale(0.8).combined(with: .opacity))
    }
}
