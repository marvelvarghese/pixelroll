import Engine
import SwiftUI

/** What is shared, with the last thing that happened in it. */
struct SharingPage: View {
    @Binding var inside: Bool
    @State private var way = [Shelf]()
    private let m = Model.shared
    @Namespace private var space
    @State private var last = [String: Activity]()
    @State private var links = [SharedLink]()
    @State private var naming = false
    @State private var name = ""

    var body: some View {
        NavigationStack(path: $way) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Title(text: "Sharing") { if m.account != nil { RoundButton(sign: .plus, label: "Share an album") { name = ""; naming = true } } }
                    if m.account == nil {
                        Nothing(icon: .people, line: "Share albums with your family", more: "Photos you pick can go to any app without an account. Shared albums and links need one, and storage of your own.", button: "Sign in") { Root.shared?.sheet(SettingsPage(start: .signIn), large: true) }.padding(.top, 60)
                    } else { signedIn }
                }
                .padding(.horizontal, 18).padding(.bottom, 30)
            }
            .safeAreaPadding(.bottom, MainBar.height)
            .background(Color.page).toolbarVisibility(.hidden, for: .navigationBar)
            .navigationDestination(for: Shelf.self) { s in ShelfPage(shelf: s).navigationTransition(.zoom(sourceID: s, in: space)) }
        }
        .onChange(of: way.isEmpty) { inside = !way.isEmpty }
        .task(id: "\(m.account?.org ?? "") \(shared.count)") { await read() }
        .alert("New shared album", isPresented: $naming) { TextField("Name", text: $name); Button("Cancel", role: .cancel) {}; Button("Make") { make() } }
    }
    private var shared: [AlbumRow] { m.albums.filter { $0.source == .library && $0.shared } }

    @ViewBuilder private var signedIn: some View {
        if shared.isEmpty { Text("No shared albums yet").mona(16).foregroundStyle(Color.soft).padding(.bottom, 22) } else {
            Rows {
                ForEach(shared) { a in
                    NavigationLink(value: Shelf.album(a)) {
                        HStack(spacing: 13) {
                            Cut(id: a.cover).frame(width: 54, height: 54).clipShape(.rect(cornerRadius: 12)).matchedTransitionSource(id: Shelf.album(a), in: space)
                            VStack(alignment: .leading, spacing: 1) { Text(a.title).mona(16, 600); Text(said(a)).mona(14).foregroundStyle(Color.soft) }
                            Spacer(minLength: 0)
                        }
                        .foregroundStyle(Color.ink).padding(.horizontal, 16).padding(.vertical, 8).contentShape(.rect)
                    }
                }
            }
        }
        if !m.people.isEmpty {
            Heading("Family")
            ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 18) { ForEach(m.people) { Face(name: m.name(of: $0.subjectId)) } } }.padding(.bottom, 24)
        }
        if !links.isEmpty {
            Heading("Links")
            Rows {
                ForEach(links) { l in
                    Row(icon: .link, title: l.description ?? m.albums.first { $0.id == l.albumId }?.title ?? "Some photos", more: LinkWords.of(l)) {
                        Button { end(l) } label: { Text("End").mona(15, 660).foregroundStyle(Color.bad).frame(minWidth: 44, minHeight: 44) }
                    }
                }
            }
        }
    }
    private func said(_ a: AlbumRow) -> String {
        guard let l = last[a.id] else { return Said.photos(a.count) }
        return l.kind == "like" ? "\(m.name(of: l.userId)) liked \(l.assetId == nil ? "it" : "a photo")" : "\(m.name(of: l.userId)): \(l.text ?? "")"
    }
    private func read() async {
        guard let api = m.api, let org = m.account?.org else { links = []; return }
        links = ((try? await api.links(org)) ?? links).filter { !$0.expired }
        for a in shared { if let l = (try? await api.activities(org, a.id))?.max(by: { $0.createdAt < $1.createdAt }) { last[a.id] = l } }
    }
    private func make() {
        let n = name.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty, let api = m.api, let org = m.account?.org else { return }
        Task {
            do {
                let a = try await api.makeAlbum(org, n)
                for p in m.people { try? await api.share(org, a.id, with: p.subjectId, role: "editor") }
                m.store.word("albums", nil); m.catchUp(); Haptic.done.play(); m.say(m.people.isEmpty ? "\(n) is made" : "\(n) is shared")
            } catch { m.say(Model.words(error)) }
        }
    }
    private func end(_ l: SharedLink) {
        guard let api = m.api, let org = m.account?.org else { return }
        Task { do { try await api.endLink(org, l.id); links.removeAll { $0.id == l.id }; m.say("The link has ended") } catch { m.say(Model.words(error)) } }
    }
}
enum LinkWords {
    static func of(_ l: SharedLink) -> String {
        [l.expiresAt.flatMap(Iso.date).map { "Ends \($0.formatted(.dateTime.day().month(.wide)))" } ?? "Never ends", l.hasPassword ? "with a password" : nil].compactMap { $0 }.joined(separator: ", ")
    }
}
struct Face: View {
    let name: String
    var sign: Sign?
    var body: some View {
        VStack(spacing: 6) {
            ZStack { Circle().fill(Color.pressed); if let sign { Icon(sign, line: 3) } else { Text(name.prefix(1).uppercased()).mona(21, 700, most: 30) } }.foregroundStyle(Color.petrol).frame(width: 58, height: 58)
            Text(name).mona(14, 580, most: 22).lineLimit(1)
        }
        .foregroundStyle(Color.ink).accessibilityElement(children: .combine)
    }
}

/** What is said in a shared album. */
struct TalkPage: View {
    let album: AlbumRow
    @State private var all = [Activity]()
    @State private var text = ""
    @State private var wrong: String?
    private let m = Model.shared
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(album.title).mona(20, 720, 112).padding(.top, 26).padding(.bottom, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if all.isEmpty { Text("Nobody has said anything yet").mona(16).foregroundStyle(Color.soft) }
                    ForEach(all) { a in VStack(alignment: .leading, spacing: 1) { Text(m.name(of: a.userId)).mona(14, 660).foregroundStyle(Color.soft); Text(a.kind == "like" ? "Likes this" : a.text ?? "").mona(16) }.accessibilityElement(children: .combine) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let wrong { Text(wrong).mona(14).foregroundStyle(Color.bad).padding(.vertical, 6) }
            HStack(spacing: 8) {
                TextField("Say something", text: $text, axis: .vertical).mona(16).padding(.horizontal, 16).padding(.vertical, 12).background(Color.group, in: .rect(cornerRadius: 24))
                Button { send() } label: { Icon(.up).foregroundStyle(Color.onPetrol).frame(width: 46, height: 46).background(Color.petrol, in: .circle) }.disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty).accessibilityLabel("Send")
            }
        }
        .foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.bottom, 12).presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        .task { await read() }
    }
    private func read() async { if let api = m.api, let org = m.account?.org, let a = try? await api.activities(org, album.id) { all = a.sorted { $0.createdAt < $1.createdAt } } }
    /** What was typed stays where it cannot be sent. */
    private func send() {
        guard let api = m.api, let org = m.account?.org else { return }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { do { try await api.comment(org, album.id, t); text = ""; wrong = nil; await read() } catch { wrong = Model.words(error) } }
    }
}

struct AddPage: View {
    let photos: [Photo]
    /** Only the shared ones, from the row in the phone's drawer. */
    var shared = false
    let after: () -> Void
    @State private var naming = false
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(shared ? "Add to a shared album" : "Add to album").mona(20, 720, 112).padding(.top, 28).padding(.bottom, 14)
                Rows {
                    if shared { if all.isEmpty { Row(.people, "No shared albums yet", "You make one under Sharing") } } else if naming {
                        HStack(spacing: 10) {
                            TextField("Name", text: $name).mona(16).submitLabel(.done).onSubmit { make() }.accessibilityIdentifier("add.name")
                            Button { make() } label: { Text("Make").mona(16, 660).foregroundStyle(Color.petrol).frame(minHeight: 44) }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 6)
                    } else { Button { naming = true } label: { Row(.plus, "New album") }.accessibilityIdentifier("add.new") }
                    ForEach(all) { a in
                        Button { Task { await m.add(photos, to: a) }; leave() } label: {
                            HStack(spacing: 13) {
                                Cut(id: a.cover).frame(width: 54, height: 54).clipShape(.rect(cornerRadius: 12))
                                VStack(alignment: .leading, spacing: 1) { Text(a.title).mona(16, 600); if a.shared { Text("Shared").mona(14).foregroundStyle(Color.soft) } }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 16).padding(.vertical, 8).contentShape(.rect)
                        }
                    }
                }
            }
            .foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.bottom, 20)
        }
    }
    private var all: [AlbumRow] {
        m.albums.filter { $0.role != "viewer" && ($0.source == .phone ? !shared && photos.contains { $0.localId != nil } : (!shared || $0.shared) && photos.contains { $0.assetId != nil }) }
    }
    private func make() { let n = name.trimmingCharacters(in: .whitespaces); if n.isEmpty { return }; Task { await m.makeAlbum(n, photos) }; leave() }
    private func leave() { dismiss(); after() }
}
