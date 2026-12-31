import Engine
import SwiftUI

/**
 * The one bar at the bottom. It is never taken away for another: it is drawn
 * from three pieces of glass, which move, grow and flow into each other.
 *
 *   tabs     ( Photos  Albums  Sharing ) (o)
 *   search   (▢) (o  Name, place or date    )
 */
struct MainBar: View {
    let place: Place, before: Place
    /** Something else is there in its place. */
    let away: Bool
    @Binding var text: String
    let go: (Place) -> Void
    @FocusState private var types: Bool

    static let height: CGFloat = 60
    private static let gap: CGFloat = 10

    var body: some View {
        GeometryReader { g in
            let W = max(240, min(g.size.width - 32, 460)), H = MainBar.height, gap = MainBar.gap, finds = place == .search
            let wide = W - H - gap
            // The keyboard lifts it off the edge, bit by bit: there is no height at which it changes its place.
            let lift = clamp((g.safeAreaInsets.bottom - 40) / 80, 0, 1)
            // What is not seen is not there: glass shows VoiceOver all it holds, also what is said to be hidden.
            ZStack(alignment: .bottom) {
                if !away {
                    GlassEffectContainer(spacing: 6) {
                        ZStack(alignment: .leading) {
                            // Out of the left end of the tabs, and back into it.
                            Color.clear.frame(width: H, height: H)
                                .overlay {
                                    if finds {
                                        Button { types = false; go(before) } label: { Icon(MainBar.sign(before)).foregroundStyle(Color.ink).frame(width: H, height: H).contentShape(.circle) }
                                            .accessibilityLabel("Close search").accessibilityIdentifier("find.close")
                                            .transition(.opacity)
                                    }
                                }
                                .glassEffect(finds ? .regular.interactive() : .identity, in: .circle)
                                .allowsHitTesting(finds)

                            ZStack(alignment: .leading) { if !finds { tabs(wide).transition(.gives) } }
                                .frame(width: finds ? H : wide, height: H, alignment: .leading)
                                .clipShape(.capsule)
                                .glassEffect(finds ? .identity : .words, in: .capsule)

                            ZStack(alignment: .leading) {
                                if finds { field.frame(width: wide).transition(.gives) } else {
                                    Button { go(.search) } label: { Color.clear.frame(width: H, height: H).contentShape(.circle) }.accessibilityLabel("Search").accessibilityIdentifier("tab.search")
                                }
                                // One from the button to the field: it stays in the glass, whichever way that goes.
                                Icon(.find).foregroundStyle(finds ? Color.soft : .ink).padding(.leading, (H - 24) / 2).allowsHitTesting(false)
                            }
                            .frame(width: finds ? wide : H, height: H, alignment: .leading)
                            .clipShape(.capsule)
                            .glassEffect(.words.interactive(), in: .capsule)
                            .padding(.leading, finds ? H + gap : wide + gap)
                        }
                        .frame(width: W, height: H, alignment: .leading)
                    }
                    .animation(Animation(.zoom), value: finds)
                    .accessibilityElement(children: .contain)
                    .transition(.offset(y: H).combined(with: .opacity).combined(with: .scale(0.92, anchor: .bottom)))
                }
            }
            .frame(width: W, height: H)
            .animation(Animation(.menus), value: away)
            .padding(.bottom, 8 * lift)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .offset(y: MainBar.low * (1 - lift))
        }
    }
    /** How far below the safe area it stands: near the edge, as the phone's own bars. */
    static var low: CGFloat { (Root.shared?.view.window?.safeAreaInsets.bottom ?? 34) > 0 ? 8 : -8 }
    static func sign(_ p: Place) -> Sign { switch p { case .photos, .search: .photo; case .albums: .album; case .sharing: .people } }

    private func tabs(_ width: CGFloat) -> some View {
        let all: [(Place, String)] = [(.photos, "Photos"), (.albums, "Albums"), (.sharing, "Sharing")]
        return Pills(width: width, on: all.firstIndex { $0.0 == place } ?? all.firstIndex { $0.0 == before } ?? 0, names: all.map(\.1), ids: all.map { "tab.\($0.1.lowercased())" }, choose: { go(all[$0].0) }) { n, on in
            VStack(spacing: 2) { Icon(MainBar.sign(all[n].0), 25); Text(all[n].1).font(Font(Mona.font(11, on ? 700 : 600) as CTFont)) }
                .foregroundStyle(on ? Color.petrol : .ink)
                .accessibilityShowsLargeContentViewer { Label { Text(all[n].1) } icon: { Image(uiImage: .sign(MainBar.sign(all[n].0), 40)) } }
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isTabBar)
    }
    private var field: some View {
        HStack(spacing: 10) {
            TextField("", text: $text, prompt: Text("Name, place or date").foregroundStyle(Color.soft))
                .mona(17, most: 24).foregroundStyle(Color.ink).focused($types).autocorrectionDisabled().submitLabel(.search).frame(maxHeight: .infinity)
                .accessibilityLabel("Name, place or date").accessibilityIdentifier("find")
                // Whoever opens it wants to type: the keyboard comes with it, once.
                .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { types = true } }
            if !text.isEmpty {
                Button { text = ""; types = true } label: { Icon(.close, 18).foregroundStyle(Color.soft).frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel("Empty the search").transition(.opacity)
            }
        }
        .padding(.leading, 52).padding(.trailing, 8)
        .contentShape(.rect).onTapGesture { types = true }
    }
}
private struct Giving: ViewModifier {
    let there: Bool
    func body(content: Content) -> some View { content.opacity(there ? 1 : 0).blur(radius: there ? 0 : 6).scaleEffect(there ? 1 : 0.9).allowsHitTesting(there) }
}
private extension AnyTransition {
    /** What a piece of glass holds gives way to what it holds next. */
    @MainActor static var gives: AnyTransition { .modifier(active: Giving(there: false), identity: Giving(there: true)) }
}
/** Names side by side with a light under one of them. It goes where a finger goes that is drawn along them. */
private struct Pills<C: View>: View {
    let width: CGFloat, on: Int, names: [String], ids: [String]
    let choose: (Int) -> Void
    @ViewBuilder let name: (_ n: Int, _ on: Bool) -> C
    var body: some View {
        let count = names.count, one = (width - 8) / CGFloat(count), high = MainBar.height - 8
        ZStack(alignment: .leading) {
            Capsule().fill(Color.ink.opacity(0.1)).frame(width: one, height: high).offset(x: one * CGFloat(on))
            HStack(spacing: 0) {
                ForEach(0 ..< count, id: \.self) { n in
                    Button { choose(n) } label: { name(n, n == on).frame(width: one, height: high).contentShape(.capsule) }
                        .buttonStyle(Press()).accessibilityLabel(names[n]).accessibilityIdentifier(ids[n]).accessibilityAddTraits(n == on ? .isSelected : [])
                }
            }
        }
        .animation(Animation(.menus), value: on)
        .padding(4)
        .simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { v in
            let n = clamp(Int((v.location.x - 4) / one), 0, count - 1)
            if n != on { Haptic.choose.play(); choose(n) }
        })
    }
}

/** One card for each year or month. A tap goes closer: into the year's months, and from a month to its photos. */
struct TimesPage: View {
    let state: WallState, reach: Reach
    private var newestLast: Bool { state.wall.newestLast }
    var body: some View {
        ScrollViewReader { to in
            ScrollView {
                LazyVStack(spacing: 14) { ForEach(state.stretches) { s in Card(s: s, reach: reach) { state.open(s) }.id(s.id) } }
                    .scrollTargetLayout()
                    .padding(.horizontal, 14).padding(.top, 62).padding(.bottom, 12)
            }
            .scrollIndicators(.hidden)
            .defaultScrollAnchor(newestLast ? .bottom : .top)
            .onScrollTargetVisibilityChange(idType: Int32.self, threshold: 0.5) { state.pass($0) }
            // Where the wall was, or where the tap came from.
            .onAppear { if let t = state.target { DispatchQueue.main.async { to.scrollTo(t, anchor: .center) } } }
        }
    }

    private struct Card: View {
        let s: Stretch, reach: Reach, act: () -> Void
        var body: some View {
            Button(action: act) {
                pictures
                    .overlay(alignment: .top) { LinearGradient(colors: [.black.opacity(0.55), .clear], startPoint: .top, endPoint: .bottom).frame(height: 110) }
                    .overlay(alignment: .topLeading) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(name).mona(reach == .years ? 30 : 23, 760, 116, most: 40)
                            Text(Said.photos(s.count)).mona(14, 560, most: 22)
                        }
                        .foregroundStyle(.white).padding(18)
                    }
                    .clipShape(.rect(cornerRadius: 24))
            }
            .buttonStyle(Press())
            .accessibilityLabel("\(name), \(Said.photos(s.count))").accessibilityIdentifier("stretch")
        }
        private var name: String { reach == .years ? String(s.key.year) : Said.month(s.key) }
        @ViewBuilder private var pictures: some View {
            let c = s.covers.map(\.id)
            if c.count > 2 {
                HStack(spacing: WallLayout.line) {
                    Cut(id: c[0], side: 420)
                    VStack(spacing: WallLayout.line) { Cut(id: c[1]); Cut(id: c[2]) }.containerRelativeFrame(.horizontal) { w, _ in w * 0.32 }
                }
                .frame(height: 270)
            } else { Cut(id: c.first, side: 420).frame(height: reach == .years ? 290 : 270) }
        }
    }
}
