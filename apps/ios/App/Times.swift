import Engine
import SwiftUI

/** What the bar at the bottom becomes while somebody goes through the wall: years, months, or every photo. */
struct ReachBar: View {
    let state: WallState
    let find: () -> Void
    @Namespace private var space
    var body: some View {
        HStack(spacing: 10) {
            side(.photo, "Show the tabs", "reach.tabs") { state.stay() }
            HStack(spacing: 0) {
                ForEach(Reach.allCases, id: \.self) { r in
                    let on = state.reach == r
                    Button { if !on { Haptic.choose.play(); state.see(r) } } label: {
                        Text(ReachBar.name(r)).mona(15, on ? 700 : 600, most: 20).minimumScaleFactor(0.7).lineLimit(1)
                            .foregroundStyle(on ? Color.onPetrol : .ink).frame(maxWidth: .infinity).frame(height: 44)
                            .background { if on { Capsule().fill(Color.petrol).matchedGeometryEffect(id: "on", in: space) } }
                            .contentShape(.capsule)
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("reach.\(ReachBar.name(r).lowercased())")
                }
            }
            .padding(4).glassEffect(.words, in: .capsule)
            side(.find, "Search", "reach.find", find)
        }
        .padding(.horizontal, 16).padding(.bottom, 2)
        .transition(.scale(0.9).combined(with: .opacity))
    }
    static func name(_ r: Reach) -> String { switch r { case .years: "Years"; case .months: "Months"; case .all: "All" } }
    private func side(_ s: Sign, _ label: String, _ id: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { Icon(s).foregroundStyle(Color.ink).frame(width: 52, height: 52).contentShape(.circle) }.glassEffect(.regular.interactive(), in: .circle).accessibilityLabel(label).accessibilityIdentifier(id)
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
        .background(Color.page.ignoresSafeArea())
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
