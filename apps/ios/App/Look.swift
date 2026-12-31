import CoreText
import Engine
import SwiftUI
import UIKit

// The look is the console's, The wall (specs/epics/pixelroll-redesign/design.md
// §2.2): white or black, one petrol, photos that touch.

extension UIColor {
    convenience init(_ light: UInt32, _ dark: UInt32) {
        func c(_ n: UInt32) -> UIColor { UIColor(red: CGFloat(n >> 16 & 255) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1) }
        let l = c(light), d = c(dark)
        self.init { $0.userInterfaceStyle == .dark ? d : l }
    }
    static let page = UIColor(0xFFFFFF, 0x000000)
    static let ink = UIColor(0x042A2F, 0xEEF6F5)
    static let soft = UIColor(0x435F65, 0xA1B9BA)
    static let petrol = UIColor(0x00575F, 0x93E3E7)
    static let onPetrol = UIColor(0xFFFFFF, 0x002A2E)
    static let field = UIColor(0xEAF1F0, 0x121F21)
    static let pressed = UIColor(0xDFEBE9, 0x1E3134)
    static let hairline = UIColor(0xD6E0E0, 0x273C3F)
    static let group = UIColor(0xEEF4F3, 0x111B1D)
    static let good = UIColor(0x0A6140, 0x85E0B2)
    static let bad = UIColor(0xA31414, 0xFFB0A3)
    static let onBad = UIColor(0xFFFFFF, 0x240000)
    /** Behind words on a photo. */
    static let plate = UIColor(0xFFFFFF, 0x041012)
    static let dark = UIColor(0x041012, 0x041012)
}
extension Color {
    static let page = Color(uiColor: .page), ink = Color(uiColor: .ink), soft = Color(uiColor: .soft), petrol = Color(uiColor: .petrol), onPetrol = Color(uiColor: .onPetrol), field = Color(uiColor: .field)
    static let pressed = Color(uiColor: .pressed), hairline = Color(uiColor: .hairline), group = Color(uiColor: .group), good = Color(uiColor: .good), bad = Color(uiColor: .bad), onBad = Color(uiColor: .onBad), plate = Color(uiColor: .plate)
}

/** Mona Sans, one file with every weight and width. Headings are the same face, set wider. */
enum Mona {
    static func font(_ size: CGFloat, _ weight: CGFloat = 400, _ width: CGFloat = 100) -> UIFont {
        let axes: [NSNumber: NSNumber] = [0x7767_6874: weight as NSNumber, 0x7764_7468: width as NSNumber] // wght, wdth
        let d = UIFontDescriptor(fontAttributes: [.name: "MonaSans-ExtraLight", UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): axes])
        return UIFont(descriptor: d, size: size)
    }
    /** For UIKit, at the size the person set. */
    static func scaled(_ size: CGFloat, _ weight: CGFloat = 400, _ width: CGFloat = 100, most: CGFloat = 60) -> UIFont { font(min(most, UIFontMetrics.default.scaledValue(for: size)), weight, width) }
}
private struct MonaText: ViewModifier {
    @ScaledMetric var size: CGFloat
    let weight: CGFloat, width: CGFloat, most: CGFloat
    init(_ size: CGFloat, _ weight: CGFloat, _ width: CGFloat, _ most: CGFloat) { _size = ScaledMetric(wrappedValue: size); self.weight = weight; self.width = width; self.most = most }
    func body(content: Content) -> some View { content.font(Font(Mona.font(min(size, most), weight, width) as CTFont)) }
}
extension View {
    /** `most`: past this, words would be cut in two on the narrowest phone. */
    func mona(_ size: CGFloat, _ weight: CGFloat = 400, _ width: CGFloat = 100, most: CGFloat = 38) -> some View { modifier(MonaText(size, weight, width, most)) }
}

extension Glass {
    /** Glass with words on it, over photos: enough of the page in it for any photo behind. */
    static var words: Glass { .regular.tint(.page.opacity(0.55)) }
}

/** One of the app's drawings, in the colour of the words beside it. */
struct Icon: View {
    let sign: Sign
    var size: CGFloat = 24
    var line: CGFloat = 2
    init(_ sign: Sign, _ size: CGFloat = 24, line: CGFloat = 2) { self.sign = sign; self.size = size; self.line = line }
    var body: some View {
        Drawn(sign.path, 24).stroke(style: StrokeStyle(lineWidth: line * size / 24, lineCap: .round, lineJoin: .round)).frame(width: size, height: size).accessibilityHidden(true)
    }
}
struct Filled: View {
    let solid: Solid
    var size: CGFloat = 24
    init(_ solid: Solid, _ size: CGFloat = 24) { self.solid = solid; self.size = size }
    var body: some View { Drawn(Engine.path(solid.rawValue), solid == .mark ? 32 : 24).fill().frame(width: solid == .mark ? size * 23 / 32 : size, height: size).accessibilityHidden(true) }
}
private struct Drawn: Shape, @unchecked Sendable {
    let drawing: CGPath, field: CGFloat
    init(_ p: CGPath, _ field: CGFloat) { drawing = p; self.field = field }
    func path(in r: CGRect) -> Path { Path(drawing).applying(CGAffineTransform(scaleX: r.height / field, y: r.height / field)) }
}
extension UIImage {
    @MainActor static func sign(_ s: Sign, _ size: CGFloat = 24, line: CGFloat = 2) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { c in
            c.cgContext.scaleBy(x: size / 24, y: size / 24)
            c.cgContext.addPath(s.path)
            c.cgContext.setLineWidth(line); c.cgContext.setLineCap(.round); c.cgContext.setLineJoin(.round)
            c.cgContext.strokePath()
        }.withRenderingMode(.alwaysTemplate)
    }
    static func solid(_ s: Solid, _ size: CGFloat = 24) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { c in
            c.cgContext.scaleBy(x: size / 24, y: size / 24)
            c.cgContext.addPath(Engine.path(s.rawValue))
            c.cgContext.fillPath()
        }.withRenderingMode(.alwaysTemplate)
    }
}

extension Animation {
    init(_ s: Engine.Spring) { self = UIAccessibility.isReduceMotionEnabled ? .easeOut(duration: 0.15) : .spring(response: s.response, dampingFraction: s.damping) }
}
extension UISpringTimingParameters {
    convenience init(_ s: Engine.Spring) { let w = 2 * Double.pi / s.response; self.init(mass: 1, stiffness: w * w, damping: 2 * s.damping * w, initialVelocity: .zero) }
}
@MainActor func glide(_ s: Engine.Spring, _ change: @escaping () -> Void, then: (() -> Void)? = nil) {
    if UIAccessibility.isReduceMotionEnabled { UIView.animate(withDuration: 0.15, delay: 0, options: .allowUserInteraction, animations: change) { _ in then?() }; return }
    let a = UIViewPropertyAnimator(duration: 0, timingParameters: UISpringTimingParameters(s))
    a.isUserInteractionEnabled = true
    a.addAnimations(change)
    if let then { a.addCompletion { _ in then() } }
    a.startAnimation()
}

/** A choice, a limit or a result. Going somewhere is silent. Never two within 40 ms. */
@MainActor enum Haptic {
    case level, stop, letGo, strip, heart, hold, sections, day, pick, delete, undo, month, dial, zero, choose, sort, done

    static var on: Bool { !UserDefaults.standard.bool(forKey: "quiet") }
    private static var last = 0.0
    private static let select = UISelectionFeedbackGenerator(), notify = UINotificationFeedbackGenerator()
    private static let light = UIImpactFeedbackGenerator(style: .light), medium = UIImpactFeedbackGenerator(style: .medium), soft = UIImpactFeedbackGenerator(style: .soft), rigid = UIImpactFeedbackGenerator(style: .rigid)
    /** What was felt, for the tests: a simulator has no motor. */
    static var log: [Haptic] = []

    /** When a finger comes down: what may follow is then there at once. */
    static func ready() { if on { select.prepare(); medium.prepare(); soft.prepare() } }
    func play() {
        guard Haptic.on else { return }
        let now = CACurrentMediaTime()
        guard now - Haptic.last > 0.04 else { return }
        Haptic.last = now
        if Haptic.log.count < 500 { Haptic.log.append(self) }
        switch self {
        case .level, .strip, .sections, .pick, .month, .dial, .choose: Haptic.select.selectionChanged()
        // What SwiftUI calls .alignment is this on a phone.
        case .stop, .zero: Haptic.rigid.impactOccurred(intensity: 0.6)
        case .letGo: Haptic.soft.impactOccurred()
        case .heart, .hold: Haptic.medium.impactOccurred()
        case .day, .sort: Haptic.light.impactOccurred()
        case .delete: Haptic.rigid.impactOccurred()
        case .undo, .done: Haptic.notify.notificationOccurred(.success)
        }
    }
}

/** Something pressed gives way a little. */
struct Press: ButtonStyle {
    func makeBody(configuration c: Configuration) -> some View { c.label.scaleEffect(c.isPressed ? 0.96 : 1).animation(Animation(.menus), value: c.isPressed) }
}
/** The one thing a page is for. */
struct Big: ButtonStyle {
    enum Kind { case main, plain, red }
    var kind = Kind.main
    @Environment(\.isEnabled) private var on
    func makeBody(configuration c: Configuration) -> some View {
        c.label.mona(17, 660).multilineTextAlignment(.center).frame(maxWidth: .infinity, minHeight: 54).padding(.horizontal, 12)
            .foregroundStyle(!on ? Color.soft : kind == .main ? .onPetrol : kind == .red ? .onBad : .ink)
            .background(!on ? Color.pressed : kind == .main ? .petrol : kind == .red ? .bad : .field, in: .capsule)
            .scaleEffect(c.isPressed ? 0.97 : 1).animation(Animation(.menus), value: c.isPressed)
    }
}

/** Rows that belong together. */
struct Rows<C: View>: View {
    @ViewBuilder let content: C
    var body: some View {
        VStack(spacing: 0) {
            Group(subviews: content) { rows in
                ForEach(Array(rows.enumerated()), id: \.offset) { n, row in
                    if n > 0 { Rectangle().fill(Color.hairline).frame(height: 1).padding(.leading, 53).padding(.trailing, 16) }
                    row
                }
            }
        }
        .background(Color.group, in: .rect(cornerRadius: 24))
        .clipShape(.rect(cornerRadius: 24))
        .padding(.bottom, 18)
    }
}
struct Row<End: View>: View {
    let icon: Sign
    let title: String
    var more: String?
    var tint = Color.petrol
    /** What it stands at. Beside the title, or below it where the letters are large. */
    var said: String?
    @ViewBuilder let end: End
    @Environment(\.dynamicTypeSize) private var letters
    var body: some View {
        HStack(spacing: 13) {
            Icon(icon).foregroundStyle(tint)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).mona(16, 600)
                if let more { Text(more).mona(14).foregroundStyle(Color.soft) }
                if letters.isAccessibilitySize, let said { Text(said).mona(14).foregroundStyle(Color.soft) }
            }
            Spacer(minLength: 8)
            if !letters.isAccessibilitySize, let said { Text(said).mona(14).foregroundStyle(Color.soft).multilineTextAlignment(.trailing) }
            end
        }
        .foregroundStyle(Color.ink)
        .padding(.horizontal, 16).padding(.vertical, 9)
        .frame(minHeight: 56)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}
extension Row where End == EmptyView { init(_ icon: Sign, _ title: String, _ more: String? = nil, tint: Color = .petrol) { self.init(icon: icon, title: title, more: more, tint: tint) { EmptyView() } } }
extension Row where End == AnyView {
    /** One that leads to a page. */
    init(go icon: Sign, _ title: String, _ said: String? = nil, more: String? = nil) {
        self.init(icon: icon, title: title, more: more, said: said) { AnyView(Icon(.go, 18).foregroundStyle(Color.soft)) }
    }
}
struct SwitchRow: View {
    let icon: Sign, title: String
    var more: String?
    @Binding var on: Bool
    var body: some View {
        Toggle(isOn: $on) {
            HStack(spacing: 13) {
                Icon(icon).foregroundStyle(Color.petrol)
                VStack(alignment: .leading, spacing: 1) { Text(title).mona(16, 600); if let more { Text(more).mona(14).foregroundStyle(Color.soft) } }
            }
        }
        .tint(.petrol).foregroundStyle(Color.ink).padding(.horizontal, 16).padding(.vertical, 9).frame(minHeight: 56)
    }
}
struct Heading: View {
    let text: String
    init(_ t: String) { text = t }
    var body: some View { Text(text).mona(18, 700, 112).foregroundStyle(Color.ink).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4).padding(.bottom, 10).accessibilityAddTraits(.isHeader) }
}
/** One line and at most one button, where there is nothing else to show. */
struct Nothing: View {
    let icon: Sign, line: String
    var more: String?
    var button: String?
    var act: () -> Void = {}
    var body: some View {
        VStack(spacing: 14) {
            Icon(icon, 44, line: 1.6).foregroundStyle(Color.petrol)
            Text(line).mona(20, 700, 112).multilineTextAlignment(.center)
            if let more { Text(more).mona(16).foregroundStyle(Color.soft).multilineTextAlignment(.center) }
            if let button { Button(button, action: act).buttonStyle(Big()).frame(maxWidth: 300).padding(.top, 6) }
        }
        .foregroundStyle(Color.ink).padding(28).frame(maxWidth: .infinity)
    }
}
