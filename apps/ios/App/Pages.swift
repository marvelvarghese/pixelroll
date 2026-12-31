import Engine
import PhotosUI
import SwiftUI

enum Place { case photos, albums, sharing, search }

/** The pages, and the bar that is over all of them. */
struct Shell: View {
    @State private var place = Place.photos
    /** Where search was opened from. */
    @State private var before = Place.photos
    @State private var main = WallState(sizes: [1, 3, 5, 9, 15], main: true)
    @State private var found = WallState(sizes: [2, 3, 5])
    @State private var text = ""
    @State private var inAlbums = false
    @State private var inSharing = false
    private let m = Model.shared

    var body: some View {
        if m.access == .unknown && m.wall.isEmpty { FirstOpen() } else {
            TabView(selection: $place) {
                Tab(value: Place.photos) { PhotosPage(state: main).toolbarVisibility(.hidden, for: .tabBar) } label: { Text("Photos") }
                Tab(value: Place.albums) { AlbumsPage(inside: $inAlbums).toolbarVisibility(.hidden, for: .tabBar) } label: { Text("Albums") }
                Tab(value: Place.sharing) { SharingPage(inside: $inSharing).toolbarVisibility(.hidden, for: .tabBar) } label: { Text("Sharing") }
                Tab(value: Place.search) { SearchPage(wall: found, text: $text).toolbarVisibility(.hidden, for: .tabBar) } label: { Text("Search") }
            }
            .tint(.petrol)
            .overlay { MainBar(place: place, before: before, away: away, text: $text, go: go).modifier(Yields()).ignoresSafeArea(place == .search ? [] : .keyboard, edges: .bottom) }
            .onChange(of: place == .photos && !main.picking, initial: true) { _, may in SideState.shared.may = may }
        }
    }
    private var away: Bool {
        switch place {
        case .photos: main.picking
        case .albums: inAlbums
        case .sharing: inSharing
        case .search: found.picking
        }
    }
    private func go(_ p: Place) {
        SideState.shared.hide()
        if p == place { if p == .photos { main.see(.all); main.wall.toStart(animated: true) }; return }
        if p != .search { before = p } else if place != .search { before = place }
        place = p
    }
}

/** A wall and what the page around it has to know. */
@MainActor @Observable final class WallState {
    @ObservationIgnored let wall: WallView
    private(set) var picking = false
    private(set) var picked: [Photo] = []
    private(set) var title = ""
    private(set) var line: String?
    private(set) var size: Int
    /** Which photos: both on are the favourite videos, none on is everything. */
    var favourites = false
    var videos = false
    /** The same in words; nil for everything. */
    var which: String? { favourites ? videos ? "Favourite videos" : "Favourites" : videos ? "Videos" : nil }
    func has(_ p: Photo) -> Bool { (!favourites || p.favourite) && (!videos || p.video) }
    private(set) var reach = Reach.all { didSet { wall.behind = reach != .all } }
    /** Which of the other two the months come from or go to: from the years one goes closer, from all one goes away. */
    private(set) var beside = Reach.all
    private(set) var stretches: [Stretch] = []
    /** The card that is to be seen first. */
    @ObservationIgnored private(set) var target: Int32?
    /** The day that the wall is at. */
    @ObservationIgnored private var at: Day?

    init(sizes: [Int], size: Int = 1, newestLast: Bool = false, main: Bool = false, header: UIView? = nil, headerHeight: CGFloat = 0) {
        let s = Model.shared.settings
        self.size = main ? s.size : size
        wall = WallView(sizes: sizes, size: main ? s.size : size, newestLast: main ? s.newestLast : newestLast, sections: main && s.sections, bigFavourites: main && s.bigFavourites, header: header, headerHeight: headerHeight)
        wall.saysHowMany = main
        wall.showsYears = main
        wall.onOpen = { [weak wall] p in wall.map { Root.shared?.open(p, in: $0) } }
        wall.onPinchOpen = { [weak wall] p, at in wall.flatMap { Root.shared?.pinchOpen(p, at, in: $0) } }
        wall.onLook = { [weak wall] p, _ in wall.flatMap { Root.shared?.look(p, in: $0) } }
        wall.onShow = { [weak self, weak wall] in if let v = Root.shared?.viewer, v.isOpen, v.wall === wall, let wall { v.follow(wall.photos) }; self?.count() }
        wall.onPicking = { [weak self] on in withAnimation(Animation(.menus)) { self?.picking = on } }
        wall.onChoice = { [weak self] in guard let self else { return }; let c = self.wall.chosen; self.picked = self.wall.photos.filter { c.contains($0.id) } }
        wall.onSize = { [weak self] n, chosen in self?.size = n; if main, chosen { s.size = n } }
        wall.onSee = { [weak self] p, columns in
            guard let self else { return }
            self.at = p?.day
            let names = self.wall.sections
            let t = p.map { columns > 6 && names ? String($0.day.year) : columns > (names ? 4 : 5) ? Said.month($0.day) : Said.day($0.day) } ?? ""
            let l = columns > (names ? 4 : 5) ? nil : p?.place
            if t != self.title || l != self.line {
                // While the wall runs the words only change: each of them flying in costs frames.
                if self.wall.runs { self.title = t; self.line = l } else { withAnimation(Animation(.menus)) { self.title = t; self.line = l } }
            }
        }
        // The first time that somebody goes far into the photos.
        if main { wall.onAway = { on in if on, !s.looked, SideState.shared.may { s.looked = true; SideState.shared.glance() } } }
    }
    func done() { wall.pick(false) }

    private func count() { if reach != .all { stretches = Stretch.of(wall.photos, reach, covers: reach == .years ? 1 : 3) } }
    /** Years, months or everything, at the time that one is looking at. */
    func see(_ r: Reach) {
        guard r != reach else { return }
        target = at.map { (r == .years ? Day($0.year, 0, 0) : Day($0.year, $0.month, 0)).n }
        if r == .all, let at { wall.go(to: at) }
        turn(to: r) { self.reach = r; self.count() }
    }
    private func turn(to r: Reach, _ change: @escaping () -> Void) {
        let other = r == .months ? reach : r
        guard other != beside else { return withAnimation(Animation(.zoom), change) }
        // The page that goes has to be told where to before it does.
        beside = other
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.017) { withAnimation(Animation(.zoom), change) }
    }
    /** Closer: from a year to its months, from a month to its photos. */
    func open(_ s: Stretch) {
        Haptic.level.play()
        at = s.covers.first?.day
        see(reach == .years ? .months : .all)
    }
    /** The card in the middle of the screen: years, months and all are at one time. */
    func pass(_ seen: [Int32]) { if let id = seen.isEmpty ? nil : seen[seen.count / 2], let s = stretches.first(where: { $0.id == id }) { at = s.covers.first?.day } }
    static func name(_ r: Reach) -> String { switch r { case .years: "Years"; case .months: "Months"; case .all: "All" } }
}
struct WallBox: UIViewRepresentable {
    let state: WallState, photos: [Photo]
    func makeUIView(context: Context) -> WallView { state.wall.show(photos, animated: false); return state.wall }
    func updateUIView(_ v: WallView, context: Context) { v.show(photos) }
}
extension View {
    /** The wall goes under the bars, and knows how much of it they cover. */
    /** `keyboard`: the wall ends above it, where one types to find photos. Elsewhere a sheet's keyboard is not the wall's. */
    func room(for w: WallView, top: CGFloat = 60, keyboard: Bool = false) -> some View {
        background { GeometryReader { g in Color.clear.onChange(of: g.safeAreaInsets, initial: true) { _, i in
            // The bar goes away while picking; the wall stays where it is.
            w.room = UIEdgeInsets(top: i.top + top, left: 0, bottom: w.picking ? max(w.room.bottom, i.bottom + 14) : i.bottom + 14, right: 0)
        } }.ignoresSafeArea(.keyboard, edges: keyboard ? [] : .bottom) }
    }
}

struct PhotosPage: View {
    let state: WallState
    @Environment(\.dynamicTypeSize) private var large
    private let m = Model.shared
    private var photos: [Photo] { state.which == nil ? m.wall : m.wall.filter { state.has($0) } }

    var body: some View {
        ZStack(alignment: .top) {
            ZStack(alignment: .top) {
                // All, months and years are one thing seen from farther and farther away: what one leaves goes on in the way that the next one comes.
                WallBox(state: state, photos: photos).ignoresSafeArea().modifier(Farther(scale: state.reach == .all ? 1 : 0.88).ignoredByLayout())
                Color.page.ignoresSafeArea().opacity(state.reach == .all ? 0 : 1).allowsHitTesting(false)
                if state.reach != .all { TimesPage(state: state, reach: state.reach).id(state.reach).transition(.scale(state.reach == .months && state.beside == .years ? 0.88 : 1.12).combined(with: .opacity)) }
                LinearGradient(stops: [.init(color: .page, location: 0), .init(color: .page.opacity(0.78), location: 0.42), .init(color: .page.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                    .frame(height: 126).ignoresSafeArea().allowsHitTesting(false).opacity(photos.isEmpty ? 0 : 1)
                if photos.isEmpty { none.frame(maxHeight: .infinity) }
            }
            .modifier(Sinks(wall: state.wall))
            VStack(spacing: 8) {
                bar
                if m.access == .some { more }
            }
            .modifier(Yields())
        }
        .overlay { SideCard(state: state) }
        .safeAreaInset(edge: .bottom) { BarRoom(state: state) }
        .room(for: state.wall)
        .background(Color.page)
        .onChange(of: m.settings.sections) { _, on in state.wall.change(sections: on) }
        .onChange(of: m.settings.bigFavourites) { _, on in state.wall.change(bigFavourites: on) }
        .onChange(of: m.settings.newestLast) { _, on in state.wall.change(newestLast: on) }
    }

    @ViewBuilder private var none: some View {
        switch state.which {
        case let which?: Nothing(icon: state.favourites ? .heart : .video, line: "No \(which.lowercased()) yet")
        case nil:
            if m.access == .refused { Nothing(icon: .photo, line: "PixelRoll cannot see your photos", more: "You can allow it in the phone's settings.", button: "Open settings") { openSettings() } } else if m.loaded || m.access == .some { Nothing(icon: .camera, line: "No photos yet") } else { ProgressView().controlSize(.large) }
        }
    }
    private func openSettings() { URL(string: UIApplication.openSettingsURLString).map { UIApplication.shared.open($0) } }

    private var bar: some View {
        HStack(spacing: 8) {
            if state.picking { WhichMenu(state: state) } else if !m.wall.isEmpty {
                // Nothing of what was chosen is there, or the wall has not said yet where it is.
                let title = state.reach != .all ? WallState.name(state.reach) : photos.isEmpty || state.title.isEmpty ? "Photos" : state.title
                let line = state.which ?? (state.reach == .all && !photos.isEmpty ? state.line : nil)
                Button { SideState.shared.show() } label: {
                    HStack(spacing: 10) {
                        // An edge of the card that it brings.
                        Capsule().fill(Color.soft.opacity(0.7)).frame(width: 3, height: 20)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(title).mona(17, 720, 114, most: 24).minimumScaleFactor(0.7).id(title).transition(.push(from: .bottom).combined(with: .opacity))
                            if let line { Text(line).mona(13, most: 18).foregroundStyle(Color.soft).id(line).transition(.opacity) }
                        }
                    }
                    .lineLimit(1).foregroundStyle(Color.ink).padding(.leading, 12).padding(.trailing, 16).frame(minHeight: 48).contentShape(.capsule).clipShape(.capsule)
                }
                .glassEffect(.words.interactive(), in: .capsule)
                .accessibilityElement(children: .ignore).accessibilityLabel("Years, months and filters").accessibilityValue([title, line].compactMap { $0 }.joined(separator: ", ")).accessibilityAddTraits(.isButton).accessibilityAction { SideState.shared.show() }.accessibilityIdentifier("date")
            }
            Spacer(minLength: 0)
            if state.picking { Button { state.done() } label: { Text("Done").mona(16, 640, most: 22).padding(.horizontal, 16).frame(minHeight: 48) }.glassEffect(.words.interactive(), in: .capsule).accessibilityIdentifier("done") } else {
                if state.reach == .all { HStack(spacing: 0) {
                    view
                    Button { state.wall.pick(true) } label: {
                        // The largest letters leave the room to the date.
                        if large.isAccessibilitySize { Icon(.check).frame(width: 50, height: 48).contentShape(.rect) } else { Text("Select").mona(16, 640, most: 22).padding(.trailing, 16).padding(.leading, 2).frame(minHeight: 48) }
                    }.accessibilityLabel("Select").disabled(photos.isEmpty).accessibilityIdentifier("select")
                }
                .glassEffect(.words.interactive(), in: .capsule) }
                AccountButton()
            }
        }
        .foregroundStyle(Color.ink)
        .padding(.horizontal, 12)
    }
    private var view: some View {
        Menu {
            Section {
                Button { state.wall.step(-1) } label: { Label { Text("Larger") } icon: { Image(uiImage: .sign(.plus, 21)) } }.disabled(state.size == 0)
                Button { state.wall.step(1) } label: { Label { Text("Smaller") } icon: { Image(uiImage: .sign(.minus, 21)) } }.disabled(state.size >= state.wall.furthest)
                Toggle(isOn: Binding(get: { m.settings.sections }, set: { Haptic.sections.play(); m.settings.sections = $0 })) { Label { Text("Sections by date") } icon: { Image(uiImage: .sign(.calendar, 21)) } }
                Toggle(isOn: Binding(get: { m.settings.bigFavourites }, set: { m.settings.bigFavourites = $0 })) { Label { Text("Favourites larger") } icon: { Image(uiImage: .sign(.album, 21)) } }
            }
        } label: { Icon(.view).frame(width: 46, height: 48).contentShape(.rect) }
        .accessibilityLabel("View").accessibilityIdentifier("view")
    }

    /** Part access: what was shared is shown, and one row offers the rest. */
    private var more: some View {
        HStack(spacing: 10) {
            Text("You see the photos you chose.").mona(14, 560, most: 22)
            Spacer(minLength: 0)
            Button { if let r = Root.shared { PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: r) } } label: { Text("Choose more").mona(14, 700, most: 22).foregroundStyle(Color.petrol).frame(minHeight: 44) }
        }
        .foregroundStyle(Color.ink).padding(.horizontal, 16).glassEffect(.words, in: .rect(cornerRadius: 22)).padding(.horizontal, 12)
    }
}

/** What is picked, and how to pick more at once. */
struct WhichMenu: View {
    let state: WallState
    var body: some View {
        let w = state.wall, days = Set(state.picked.map(\.day)).count
        Menu {
            if days > 0 { Button { w.choose(w.wholeDays()) } label: { Label { Text(days == 1 ? "The whole day" : "These whole days") } icon: { Image(uiImage: .sign(.calendar, 21)) } } }
            Button { w.choose(Set(w.photos.map(\.id))) } label: { Label { Text("Everything") } icon: { Image(uiImage: .sign(.photo, 21)) } }
            Button { w.choose([]) } label: { Label { Text("Nothing") } icon: { Image(uiImage: .sign(.close, 21)) } }
        } label: {
            HStack(spacing: 4) {
                Text(state.picked.isEmpty ? "Select photos" : "\(state.picked.count.formatted()) selected").mona(17, 720, 114, most: 24).monospacedDigit().contentTransition(.numericText())
                Icon(.go, 18).rotationEffect(.degrees(90)).opacity(0.7)
            }
            .foregroundStyle(Color.ink).lineLimit(1).padding(.leading, 18).padding(.trailing, 12).frame(minHeight: 48)
        }
        .glassEffect(.words.interactive(), in: .capsule)
        .accessibilityIdentifier("which")
    }
}

/** Where the bar is, and what there is in its place while somebody picks. */
struct BarRoom: View {
    let state: WallState
    var body: some View {
        ZStack(alignment: .bottom) {
            Color.clear.frame(height: MainBar.height).allowsHitTesting(false)
            if state.picking { PickBar(state: state).offset(y: MainBar.low) }
        }
    }
}

/** What to do with what is picked: Share first. */
struct PickBar: View {
    let state: WallState
    private let m = Model.shared
    var body: some View {
        let p = state.picked
        HStack(spacing: 0) {
            Button { Share.open(p) { state.done() } } label: {
                HStack(spacing: 8) { Icon(.out); Text("Share").mona(16, 680, most: 22) }.foregroundStyle(Color.onPetrol).padding(.horizontal, 18).frame(minHeight: 46).background(Color.petrol, in: .capsule)
            }
            .accessibilityIdentifier("pick.share")
            Spacer(minLength: 0)
            if !Locked.shared.open {
                one(.plus, "Add to album", "pick.add") { Root.shared?.sheet(AddPage(photos: p) { state.done() }) }
                Spacer(minLength: 0)
            }
            one(.heart, "Favourite", "pick.heart") { Haptic.heart.play(); m.favourite(p, true); state.done(); m.say("\(p.count.formatted()) in Favourites") }
            Spacer(minLength: 0)
            one(.bin, "Delete", "pick.delete") { Task { if await m.delete(p) { state.done() } } }
            Spacer(minLength: 0)
            Menu {
                if Locked.shared.open { Button { m.unlock(p); state.done() } label: { Label { Text("Take out of Locked") } icon: { Image(uiImage: .sign(.lock, 21)) } } } else {
                if Share.mayLink(p) { Button { Root.shared?.sheet(LinkPage(photos: p) { state.done() }) } label: { Label { Text("Copy a link") } icon: { Image(uiImage: .sign(.link, 21)) } } }
                Button { m.move(p, to: .archive); state.done() } label: { Label { Text("Archive") } icon: { Image(uiImage: .sign(.archive, 21)) } }
                if let e = m.copied {
                    if !e.adjust.isEmpty || e.look != nil { Button { m.pasteEdit(p, crop: false); state.done() } label: { Label { Text("Paste edits") } icon: { Image(uiImage: .sign(.looks, 21)) } } }
                    if e.crop != nil { Button { m.pasteEdit(p, crop: true); state.done() } label: { Label { Text("Paste edits and crop") } icon: { Image(uiImage: .sign(.crop, 21)) } } }
                }
                Button { Root.shared?.sheet(LockPage(photos: p) { state.done() }) } label: { Label { Text("Move to Locked") } icon: { Image(uiImage: .sign(.lock, 21)) } }
                }
            } label: { Icon(.more, line: 3).frame(width: 52, height: 52).contentShape(.rect) }
            .accessibilityLabel("More").accessibilityIdentifier("pick.more")
        }
        .disabled(p.isEmpty).opacity(p.isEmpty ? 0.45 : 1)
        .foregroundStyle(Color.ink).padding(.leading, 8).padding(.trailing, 6).frame(height: 62)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 16).padding(.bottom, 2)
        .transition(.scale(0.86).combined(with: .opacity).combined(with: .offset(y: 16)))
    }
    private func one(_ s: Sign, _ t: String, _ id: String, _ f: @escaping () -> Void) -> some View {
        Button(action: f) { Icon(s).frame(width: 52, height: 52).contentShape(.rect) }.buttonStyle(Press()).accessibilityLabel(t).accessibilityIdentifier(id)
    }
}

/** The account picture, and around it how the backup stands: the one sign of it outside Settings. */
struct AccountButton: View {
    private let m = Model.shared
    var body: some View {
        let share = m.backup.share
        Button { Root.shared?.sheet(SettingsPage(), large: true) } label: {
            ZStack {
                Circle().fill(Color.page)
                Circle().stroke(Color.pressed, lineWidth: 2.5).padding(3)
                if let share { Circle().trim(from: 0, to: share).stroke(Color.petrol, style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90)).padding(3).animation(Animation(.pages), value: share) }
                Circle().fill(Color.petrol).padding(7)
                if let a = m.account { Text(a.initial).font(Font(Mona.font(16, 700) as CTFont)).foregroundStyle(Color.onPetrol) } else { Icon(.person, 20).foregroundStyle(Color.onPetrol) }
                if needs { Circle().fill(Color.bad).frame(width: 12, height: 12).overlay(Circle().stroke(Color.page, lineWidth: 2)).offset(x: 16, y: -16) }
            }
            .frame(width: 48, height: 48)
        }
        .buttonStyle(Press())
        .accessibilityLabel("Settings").accessibilityValue(m.account == nil ? "" : needs ? "Backup needs you" : m.backup.line).accessibilityIdentifier("account")
    }
    private var needs: Bool { if m.signedOut { return true }; if case .needs = m.backup.state { return true }; return false }
}

/** The very first screen: photos fall into place, one button, and then the phone's own question. */
struct FirstOpen: View {
    @State private var there = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Spacer()
            HStack(alignment: .top, spacing: 5) {
                ForEach(0 ..< 3) { c in
                    VStack(spacing: 5) {
                        ForEach(0 ..< 3) { r in
                            let n = (c * 2 + r * 3) % 5
                            RoundedRectangle(cornerRadius: 3).fill([Color.petrol, .petrol.opacity(0.55), .petrol.opacity(0.3), .pressed, .good.opacity(0.5)][n])
                                .aspectRatio(1, contentMode: .fit)
                                .offset(y: there ? 0 : -420).opacity(there ? 1 : 0)
                                .animation(Animation(.room).delay(Double(2 - r) * 0.09 + Double(c) * 0.05), value: there)
                        }
                    }
                }
            }
            .accessibilityHidden(true)
            Spacer()
            Text("Your photos").mona(34, 760, 118, most: 56)
            Text("They stay on this phone. No account is needed.").mona(17).foregroundStyle(Color.soft).padding(.top, 8).padding(.bottom, 24)
            Button("Show my photos") { Task { await Model.shared.askAccess() } }.buttonStyle(Big()).accessibilityIdentifier("first.show")
        }
        .foregroundStyle(Color.ink).padding(.horizontal, 22).padding(.bottom, 14).background(Color.page).onAppear { there = true }
    }
}

/** A photo's details, on a sheet from below. */
struct DetailsPage: View {
    let photo: Photo
    let close: () -> Void
    @State private var words = ""
    @State private var date = Date()
    @State private var changing = false
    @Environment(\.dynamicTypeSize) private var letters
    private let m = Model.shared

    var body: some View {
        let d = { _ = m.version; return m.store.details(photo.id) }()
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Capsule().fill(Color.hairline).frame(width: 38, height: 5).frame(maxWidth: .infinity).padding(.top, 8).padding(.bottom, 10)
                let line = letters.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout())
                line {
                    Text("\(Said.day(photo.day)), \(Said.time(photo.taken))").mona(19, 700, 112, most: 36).accessibilityIdentifier("details.date")
                    if !letters.isAccessibilitySize { Spacer() }
                    if photo.localId != nil { Button { date = photo.taken; changing.toggle() } label: { Text(changing ? "Save" : "Change").mona(15, 660).foregroundStyle(Color.petrol).frame(minHeight: 44) }.onChange(of: changing) { _, on in if !on { save() } } }
                }
                .padding(.horizontal, 4).padding(.bottom, 6)
                if changing { DatePicker("When", selection: $date, in: ...Date()).labelsHidden().padding(.bottom, 12) }
                TextField("Add a description", text: $words, axis: .vertical).mona(16).padding(.horizontal, 16).padding(.vertical, 14).background(Color.group, in: .rect(cornerRadius: 24)).padding(.bottom, 12)
                    .onSubmit { describe() }.submitLabel(.done).accessibilityIdentifier("details.words")
                Rows {
                    if let p = d?.place ?? photo.place { Row(.place, photo.place ?? p) }
                    if let c = d?.camera { Row(.camera, c, d?.lens) }
                    Row(photo.video ? .video : .photo, d?.name ?? (photo.video ? "Video" : "Photo"), size(d))
                    if let a = d?.albums, !a.isEmpty { Row(.album, a.joined(separator: ", ")) }
                }
                Rows { copies(d) }
            }
            .foregroundStyle(Color.ink).padding(.horizontal, 16).padding(.bottom, 30)
        }
        .scrollBounceBehavior(.basedOnSize)
        .onAppear { words = d?.words ?? "" }
        .onChange(of: photo.id) { words = m.store.details(photo.id)?.words ?? ""; changing = false }
        .onDisappear { describe() }
        .id(photo.id)
    }
    private func size(_ d: Details?) -> String {
        var s = [photo.video ? Said.length(photo.duration) : "\((Double(photo.width * photo.height) / 1e6).formatted(.number.precision(.fractionLength(0 ... 1)))) MP", "\(photo.width) × \(photo.height)"]
        if let b = d?.size, b > 0 { s.append(Said.bytes(b)) }
        return s.joined(separator: ", ")
    }
    @ViewBuilder private func copies(_ d: Details?) -> some View {
        if let c = d?.copies {
            if c.verified >= max(1, c.wanted) { Row(.safe, c.verified == 1 ? "Safe, 1 copy" : "Safe, \(c.verified) copies", d?.onPhone == true ? "Also on this phone" : "On your storage", tint: .good) } else { Row(.safe, "\(c.verified) of \(c.wanted) copies", d?.onPhone == true ? "Also on this phone" : nil) }
        } else { Row(.phone, "Only on this phone") }
    }
    private func describe() { if words != m.store.details(photo.id)?.words ?? "" { m.store.describe(photo.id, words); m.catchUp() } }
    private func save() { if abs(date.timeIntervalSince(photo.taken)) > 1, let id = photo.localId { Task { try? await Phone.taken(id, date); m.phone.look() } } }
}
