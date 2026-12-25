import Engine
import SwiftUI

/** Places, years and kinds to begin with; then what is found, as it is typed. It asks nobody. */
struct SearchPage: View {
    @State private var text = ""
    @State private var found = [Photo]()
    @State private var wall = WallState(sizes: [2, 3, 5])
    @State private var places = [Found]()
    @State private var years = [Int]()
    @State private var cameras = [Found]()
    @Environment(\.dynamicTypeSize) private var letters
    private let m = Model.shared

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                Color.page.ignoresSafeArea()
                if words.isEmpty { suggestions } else if found.isEmpty { Nothing(icon: .find, line: "No photos found").frame(maxHeight: .infinity) } else {
                    WallBox(state: wall, photos: found.reversed()).ignoresSafeArea()
                    HStack {
                        if wall.picking { WhichMenu(state: wall) } else { Text(Said.photos(found.count)).mona(17, 700, 112, most: 24).padding(.horizontal, 16).frame(minHeight: 44).glassEffect(.words, in: .capsule).accessibilityIdentifier("found") }
                        Spacer()
                        if wall.picking { Button { wall.done() } label: { Text("Done").mona(16, 640, most: 22).padding(.horizontal, 16).frame(minHeight: 48) }.glassEffect(.words.interactive(), in: .capsule) }
                    }
                    .foregroundStyle(Color.ink).padding(.horizontal, 12)
                }
            }
            .safeAreaInset(edge: .bottom) { if wall.picking { PickBar(state: wall) } }
            .room(for: wall.wall, keyboard: true)
            .toolbarVisibility(.hidden, for: .navigationBar)
        }
        .searchable(text: $text, prompt: "Name, place or date")
        .autocorrectionDisabled()
        .onChange(of: text) { look() }
        .onChange(of: m.version, initial: true) { places = m.store.places(); years = m.store.years(); cameras = m.store.cameras(); look() }
    }
    private var words: String { text.trimmingCharacters(in: .whitespaces) }
    private func look() { found = words.isEmpty ? [] : m.store.find(words) }

    private var suggestions: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Search").mona(33, 760, 118, most: 48).padding(.top, 6).padding(.bottom, 18).accessibilityAddTraits(.isHeader)
                if !places.isEmpty {
                    Heading("Places")
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(places) { p in
                                Button { text = p.name } label: {
                                    Cut(id: p.cover).frame(width: letters.isAccessibilitySize ? 176 : 112, height: letters.isAccessibilitySize ? 200 : 148).overlay(alignment: .bottom) { Text(p.name).mona(13, 650, most: 28).lineLimit(2).minimumScaleFactor(0.7).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8).padding(.vertical, 6).background(Color.plate, in: .rect(cornerRadius: 11)).padding(7) }.clipShape(.rect(cornerRadius: 18))
                                }
                                .buttonStyle(Press()).accessibilityIdentifier("place")
                            }
                        }
                        .padding(.horizontal, 18)
                    }
                    .padding(.horizontal, -18).padding(.bottom, 22)
                }
                if !years.isEmpty { Heading("Years"); chips(years.map(String.init)) }
                Heading("Kinds")
                chips(["Videos", "Favourites"] + cameras.map(\.name))
            }
            .foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.bottom, 30)
        }
        .scrollDismissesKeyboard(.interactively)
    }
    private func chips(_ all: [String]) -> some View {
        Flow { ForEach(all, id: \.self) { t in Button { text = t } label: { Text(t).mona(15, 620).padding(.horizontal, 18).frame(minHeight: 44).background(Color.group, in: .capsule) }.buttonStyle(Press()).accessibilityIdentifier("chip") } }.padding(.bottom, 22)
    }
}

/** One after another, and on the next line where there is no more room. */
struct Flow: Layout {
    var gap: CGFloat = 8
    func sizeThatFits(proposal p: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { let r = lay(p.width ?? 320, subviews); return CGSize(width: p.width ?? 320, height: r.height) }
    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) { for (s, p) in zip(subviews, lay(b.width, subviews).at) { s.place(at: CGPoint(x: b.minX + p.x, y: b.minY + p.y), proposal: .init(width: min(b.width, s.sizeThatFits(.unspecified).width), height: nil)) } }
    private func lay(_ w: CGFloat, _ all: Subviews) -> (at: [CGPoint], height: CGFloat) {
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, out = [CGPoint]()
        for s in all { let n = s.sizeThatFits(.unspecified); if x > 0, x + n.width > w { x = 0; y += row + gap; row = 0 }; out.append(CGPoint(x: x, y: y)); x += n.width + gap; row = max(row, n.height) }
        return (out, y + row)
    }
}
