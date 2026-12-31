import Engine
import SwiftUI
import UIKit

/** The card at the left of Photos. How far it is in follows the finger, and can be caught at any time. */
@MainActor @Observable final class SideState {
    static let shared = SideState()
    /** From 0, where nothing of it is seen, to 1. */
    private(set) var share: CGFloat = 0
    private(set) var open = false
    /** Only over the photos, and while nobody picks. */
    @ObservationIgnored var may = false { didSet { if !may { hide() } } }
    @ObservationIgnored private lazy var mover = Mover([0], near: [0.0005]) { [weak self] v in self?.share = CGFloat(v[0]) }
    @ObservationIgnored private var from: CGFloat = 0
    @ObservationIgnored private var past = false

    /** How far a finger goes for all of it. */
    static let width: CGFloat = 206
    var there: Bool { share > 0.002 || open }

    func show() { settle(true) }
    func hide() { if there { settle(false) } }
    private func settle(_ on: Bool, speed: CGFloat = 0) {
        open = on
        mover.to([0: on ? 1 : 0], .menus, speed: [0: Double(clamp(speed, -8, 8))])
    }

    func caught() { mover.hold([0]); from = share; past = share > 0.5 }
    func moved(_ by: CGFloat) {
        let to = from + by / SideState.width
        mover.set([0: Double(to > 1 ? 1 + (to - 1) * 0.12 : max(0, to))])
        if (share > 0.5) != past { past.toggle(); Haptic.letGo.play() }
    }
    func letGo(_ speed: CGFloat) { settle(speed > 320 ? true : speed < -320 ? false : share > 0.5, speed: speed / SideState.width) }

    /** It looks out once, so that somebody knows that it is there. */
    func glance() {
        guard may, !there else { return }
        mover.to([0: 24 / Double(SideState.width)], .menus) { [weak self] arrived in
            guard arrived else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { if let s = self, !s.open, s.share < 0.2 { s.settle(false) } }
        }
    }
}

/** The finger that draws it in. It listens beside the wall and the months, whichever is there, and lets go of what turns out to be a scroll. */
@MainActor final class SideFinger: NSObject, UIGestureRecognizerDelegate {
    private let pan = UIPanGestureRecognizer()
    private let side = SideState.shared
    init(on v: UIView) {
        super.init()
        pan.addTarget(self, action: #selector(moved))
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        v.addGestureRecognizer(pan)
    }
    @objc private func moved(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began: side.caught(); g.setTranslation(.zero, in: g.view)
        case .changed: side.moved(g.translation(in: g.view).x)
        case .ended: side.letGo(g.velocity(in: g.view).x)
        case .cancelled, .failed: side.letGo(0)
        default: break
        }
    }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive t: UITouch) -> Bool {
        guard side.may, let v = g.view else { return false }
        if side.there { return true }
        // Not from the bar at the bottom, whose names a finger is drawn along.
        let p = t.location(in: v)
        return p.x < 150 && p.y < v.bounds.height - v.safeAreaInsets.bottom - MainBar.height - 16
    }
    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        let v = pan.velocity(in: pan.view)
        return abs(v.x) > abs(v.y) && (v.x > 0 || side.there)
    }
    /** What scrolls waits until it is known that this does not want the finger: that is after the first few points. */
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy o: UIGestureRecognizer) -> Bool { o is UIPanGestureRecognizer && o.view is UIScrollView }
}

/** Smaller around its middle, as `scaleEffect` does it, and nothing is laid out anew for it: what lies under the bars would otherwise move while they stand still, and stay off its place by some points. */
struct Farther: GeometryEffect {
    var scale: CGFloat, across: CGFloat = 0
    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(scale, across) }
        set { scale = newValue.first; across = newValue.second }
    }
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: size.width / 2 + across, y: size.height / 2).scaledBy(x: scale, y: scale).translatedBy(x: -size.width / 2, y: -size.height / 2))
    }
}
/** What the card lies over goes back a little and gets darker. With less movement asked for it only gets darker. */
struct Sinks: ViewModifier {
    let wall: WallView
    private let side = SideState.shared
    @Environment(\.accessibilityReduceMotion) private var still
    func body(content: Content) -> some View {
        let p = min(1, side.share), k = still ? 0 : p
        content
            .modifier(Farther(scale: 1 - 0.085 * k, across: 22 * k).ignoredByLayout())
            .overlay { Color.black.opacity(0.2 * p).ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true) }
            .onChange(of: k) { _, k in wall.layer.cornerRadius = 36 * k; wall.clipsToBounds = k > 0 }
    }
}
/** What floats over the photos gives way to it. */
struct Yields: ViewModifier {
    private let side = SideState.shared
    func body(content: Content) -> some View { content.opacity(1 - 0.55 * min(1, side.share)) }
}

/** The two ends that the newest photo can be at. */
struct Ends: View {
    @Bindable private var s = Model.shared.settings
    var body: some View {
        Picker("Newest at the", selection: Binding(get: { s.newestLast }, set: { to in if to != s.newestLast { Haptic.sort.play(); s.newestLast = to } })) {
            Text("Top").tag(false)
            Text("Bottom").tag(true)
        }
        .pickerStyle(.segmented).accessibilityIdentifier("sort")
    }
}

/** How far back one sees, which photos, and in which order. */
struct SideCard: View {
    let state: WallState
    private let side = SideState.shared
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var letters

    var body: some View {
        let wide: CGFloat = letters.isAccessibilitySize ? 290 : 196
        ZStack(alignment: .bottomLeading) {
            if side.open { Color.clear.contentShape(.rect).onTapGesture { side.hide() }.ignoresSafeArea().accessibilityHidden(true) }
            if side.there {
                ViewThatFits(in: .vertical) { groups; ScrollView { groups }.scrollIndicators(.hidden) }
                    .frame(width: wide)
                    .clipShape(.rect(cornerRadius: 26))
                    .glassEffect(.words, in: .rect(cornerRadius: 26))
                    .opacity(still ? Double(side.share) : 1)
                    .offset(x: still ? 0 : -(1 - side.share) * (wide + 24))
                    .padding(.leading, 10).padding(.top, 60).padding(.bottom, 26)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Years, months and filters")
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { side.hide() }
                    .accessibilityIdentifier("side")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
    }

    private var groups: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Reach.allCases, id: \.self) { r in
                one(WallState.name(r), r == .all ? .photo : .calendar, on: state.reach == r, id: "reach.\(WallState.name(r).lowercased())") {
                    side.hide()
                    if state.reach != r { Haptic.choose.play(); state.see(r) }
                }
            }
            line
            one("Favourites", .heart, on: state.favourites, id: "side.favourites") { Haptic.choose.play(); state.favourites.toggle() }
            one("Videos", .video, on: state.videos, id: "side.videos") { Haptic.choose.play(); state.videos.toggle() }
            line
            VStack(alignment: .leading, spacing: 8) {
                Text("Newest at the").mona(14, 560, most: 24).foregroundStyle(Color.soft).accessibilityHidden(true)
                Ends()
            }
            .padding(.horizontal, 10).padding(.top, 4).padding(.bottom, 8)
        }
        .foregroundStyle(Color.ink).padding(8)
    }
    private var line: some View { Rectangle().fill(Color.ink.opacity(0.12)).frame(height: 1).padding(.horizontal, 10).padding(.vertical, 6) }
    private func one(_ words: String, _ sign: Sign, on: Bool, id: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: 11) {
                Icon(sign, 21)
                Text(words).mona(16, on ? 700 : 560, most: 28)
                Spacer(minLength: 0)
                if on { Icon(.check, 18) }
            }
            .foregroundStyle(on ? Color.petrol : .ink)
            .padding(.horizontal, 10).frame(minHeight: 44)
            .background(on ? Color.ink.opacity(0.09) : .clear, in: .rect(cornerRadius: 18))
            .contentShape(.rect)
        }
        .buttonStyle(Press()).accessibilityLabel(words).accessibilityIdentifier(id).accessibilityAddTraits(on ? .isSelected : [])
    }
}
