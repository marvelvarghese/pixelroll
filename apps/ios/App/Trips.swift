import Engine
import SwiftUI

extension Trip: @retroactive Identifiable {
    public var id: String { "\(firstDay) \(lastDay)" }
    /** "Munnar", or the countries, or nothing where nobody knows. */
    var where_: String? { town ?? (countries.isEmpty ? nil : countries.map { Locale.current.localizedString(forRegionCode: $0) ?? $0 }.joined(separator: ", ")) }
    var length: String { let n = lastDay - firstDay + 1; return where_.map { "\(n) days in \($0)" } ?? "\(n) days away" }
    /** Noon of its first day. */
    var from: Date { Day(Date(timeIntervalSince1970: Double(firstDay) * 86_400 + 43_200), TimeZone(secondsFromGMT: 0)!).date }
}

/** What was found, over one of its photos, and a question. */
struct TripCard: View {
    let trip: Trip, open: () -> Void
    var body: some View {
        Button(action: open) {
            Cut(id: trip.photos[trip.photos.count / 2], side: 400).frame(height: 200)
                .overlay(alignment: .bottomLeading) {
                    VStack(alignment: .leading, spacing: 0) { Text(trip.length).mona(17, 700, 110, most: 32); Text("\(Said.photos(trip.photos.count)). Make an album?").mona(14, most: 24).opacity(0.8) }
                        .foregroundStyle(Color.ink).padding(.horizontal, 14).padding(.vertical, 9).background(Color.plate, in: .rect(cornerRadius: 16)).padding(12)
                }
                .clipShape(.rect(cornerRadius: 26))
        }
        .buttonStyle(Press()).accessibilityElement(children: .combine).accessibilityIdentifier("trip")
    }
}

/** All that wait for an answer. */
struct TripsPage: View {
    private let c = Cleaning.shared
    @State private var trip: Trip?
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) { RoundButton(sign: .chev, label: "Back") { dismiss() }; Text("Trips").mona(24, 740, 116, most: 36).accessibilityAddTraits(.isHeader) }.padding(.top, 6)
                if c.trips.isEmpty { Nothing(icon: .place, line: "No trips to look at", more: "After a journey of a night or more, PixelRoll offers an album of it here.") }
                ForEach(c.trips) { t in TripCard(trip: t) { trip = t } }
            }
            .padding(.horizontal, 18).padding(.bottom, 30)
        }
        .foregroundStyle(Color.ink).background(Color.page)
        .fullScreenCover(item: $trip) { TripPage(trip: $0) }
    }
}

/** One journey: what of it goes into the album, and what the album is called. It is made in the phone's own Photos, as every album that is made here. */
struct TripPage: View {
    let trip: Trip
    private let m = Model.shared
    @State private var name: String
    @State private var photos = [Photo]()
    @State private var maybe = [Photo]()
    /** Of the journey all are in it at first, and of those that may be of it none. */
    @State private var turned = [String: Bool]()
    @State private var near: Photo?
    @State private var busy = false
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var dismiss
    init(trip: Trip) {
        self.trip = trip
        _name = State(initialValue: "\(trip.where_ ?? "Trip"), \(Said.month(Day(trip.from)))")
    }
    private var goes: [Photo] { photos.filter { turned[$0.id] ?? true } + maybe.filter { turned[$0.id] ?? false } }

    var body: some View {
        let all = goes, here = all.filter { $0.localId != nil }.count
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 12) { RoundButton(sign: .chev, label: "Back") { dismiss() }; Text(trip.length).mona(24, 740, 116, most: 36).accessibilityAddTraits(.isHeader) }.padding(.top, 6).padding(.bottom, 14)
                TextField("Name", text: $name).mona(17, 600).focused($typing).submitLabel(.done).padding(.horizontal, 18).frame(minHeight: 54).background(Color.field, in: .capsule).padding(.bottom, 12).accessibilityIdentifier("trip.name")
                Button("Make album with \(Said.photos(here))") { Task { await make() } }.buttonStyle(Big()).disabled(busy || here == 0 || name.trimmingCharacters(in: .whitespaces).isEmpty).padding(.bottom, 8).accessibilityIdentifier("trip.make")
                Button("No album of this trip") { answer(); dismiss(); m.say("No album, and you won't be asked again") { answer(false) } }.buttonStyle(Big(kind: .plain)).padding(.bottom, 10).accessibilityIdentifier("trip.no")
                if all.count > here { Text("\((all.count - here).formatted()) of them \(all.count - here == 1 ? "is" : "are") only in your library, and can't be in an album of this phone.").mona(14).foregroundStyle(Color.soft).padding(.bottom, 8) }
                grid(photos, true).padding(.top, 6)
                if !maybe.isEmpty {
                    Text("Maybe").mona(19, 700, 112).padding(.top, 24).accessibilityAddTraits(.isHeader)
                    Text("Taken on those days. Where is not known.").mona(14).foregroundStyle(Color.soft).padding(.bottom, 10)
                    grid(maybe, false)
                }
            }
            .padding(.horizontal, 18).padding(.bottom, 30)
        }
        .scrollDismissesKeyboard(.interactively)
        .foregroundStyle(Color.ink).background(Color.page)
        .overlay { if let p = near { Nearer(photo: p) { near = nil } } }
        .onAppear { photos = sorted(trip.photos); maybe = sorted(trip.maybe) }
    }
    private func sorted(_ ids: [String]) -> [Photo] { m.store.photos(ids: ids).sorted { $0.taken > $1.taken } }
    private func grid(_ all: [Photo], _ sure: Bool) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4)], spacing: 4) {
            ForEach(all) { p in let on = turned[p.id] ?? sure; Square(photo: p, picked: on, closer: { near = p }) { turned[p.id] = !on } }
        }
    }
    private func answer(_ on: Bool = true) { m.store.answer(trip.firstDay, trip.lastDay, on); Cleaning.shared.find() }
    private func make() async {
        busy = true
        defer { busy = false }
        guard await m.makeAlbum(name.trimmingCharacters(in: .whitespaces), goes) else { return }
        answer()
        dismiss()
    }
}
