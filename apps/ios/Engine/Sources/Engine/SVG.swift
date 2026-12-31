import CoreGraphics
import Foundation

/** The app's drawings are written as SVG paths, the same words as in Look.kt. This reads as much of that as they use. */
public func path(_ d: String) -> CGPath {
    let out = CGMutablePath()
    var it = Array(d.utf8)[...]
    var at = CGPoint.zero, start = CGPoint.zero
    func skip() { while let c = it.first, c == 32 || c == 44 || c == 10 { it = it.dropFirst() } }
    func more() -> Bool { skip(); guard let c = it.first else { return false }; return c == 45 || c == 46 || c == 43 || (48 ... 57).contains(c) }
    func number() -> CGFloat {
        skip()
        var s = "", dot = false
        while let c = it.first {
            if (48 ... 57).contains(c) || ((c == 45 || c == 43) && s.isEmpty) || (c == 46 && !dot) { if c == 46 { dot = true }; s.append(Character(UnicodeScalar(c))); it = it.dropFirst() } else { break }
        }
        return CGFloat(Double(s) ?? 0)
    }
    /** An arc's flags may stand without a space after them. */
    func flag() -> Bool { skip(); let c = it.first; it = it.dropFirst(); return c == 49 }
    while true {
        skip()
        guard let c = it.popFirst() else { break }
        let small = c >= 97, base = { small ? at : .zero }
        switch c & 0xDF {
        case 77: // M
            var first = true
            while more() {
                let b = base(); at = CGPoint(x: b.x + number(), y: b.y + number())
                if first { out.move(to: at); start = at; first = false } else { out.addLine(to: at) }
            }
        case 76: while more() { let b = base(); at = CGPoint(x: b.x + number(), y: b.y + number()); out.addLine(to: at) }
        case 72: while more() { at.x = (small ? at.x : 0) + number(); out.addLine(to: at) }
        case 86: while more() { at.y = (small ? at.y : 0) + number(); out.addLine(to: at) }
        case 67:
            while more() {
                let b = base()
                let p = (0 ..< 3).map { _ in CGPoint(x: b.x + number(), y: b.y + number()) }
                out.addCurve(to: p[2], control1: p[0], control2: p[1]); at = p[2]
            }
        case 83:
            while more() {
                let b = base()
                let p = (0 ..< 2).map { _ in CGPoint(x: b.x + number(), y: b.y + number()) }
                // None of the drawings has two of these after each other, so the first handle is where the pen is.
                out.addCurve(to: p[1], control1: at, control2: p[0]); at = p[1]
            }
        case 65:
            while more() {
                let rx = number(), ry = number(); _ = number()
                let large = flag(), sweep = flag()
                let b = base(), to = CGPoint(x: b.x + number(), y: b.y + number())
                arc(out, at, to, rx, ry, large, sweep); at = to
            }
        case 90: out.closeSubpath(); at = start
        default: break
        }
    }
    return out
}

/** SVG's own sums for an arc between two points, for ellipses that are not turned. */
private func arc(_ out: CGMutablePath, _ a: CGPoint, _ b: CGPoint, _ rx0: CGFloat, _ ry0: CGFloat, _ large: Bool, _ sweep: Bool) {
    guard rx0 > 0, ry0 > 0, a != b else { out.addLine(to: b); return }
    let x = (a.x - b.x) / 2, y = (a.y - b.y) / 2
    let over = (x * x) / (rx0 * rx0) + (y * y) / (ry0 * ry0)
    let k = over > 1 ? over.squareRoot() : 1, rx = rx0 * k, ry = ry0 * k
    let n = rx * rx * ry * ry - rx * rx * y * y - ry * ry * x * x, m = rx * rx * y * y + ry * ry * x * x
    let q = (large == sweep ? -1 : 1) * max(0, n / m).squareRoot()
    let cx = q * rx * y / ry, cy = -q * ry * x / rx
    let mid = CGPoint(x: cx + (a.x + b.x) / 2, y: cy + (a.y + b.y) / 2)
    let from = atan2((y - cy) / ry, (x - cx) / rx), to = atan2((-y - cy) / ry, (-x - cx) / rx)
    var by = to - from
    if sweep && by < 0 { by += 2 * .pi }
    if !sweep && by > 0 { by -= 2 * .pi }
    let steps = max(1, Int((abs(by) / (.pi / 2)).rounded(.up)))
    let d = by / CGFloat(steps), t = 4 / 3 * tan(d / 4)
    func p(_ u: CGFloat, _ v: CGFloat) -> CGPoint { CGPoint(x: mid.x + rx * u, y: mid.y + ry * v) }
    for i in 0 ..< steps {
        let f = from + d * CGFloat(i), g = f + d
        out.addCurve(to: p(cos(g), sin(g)), control1: p(cos(f) - t * sin(f), sin(f) + t * cos(f)), control2: p(cos(g) + t * sin(g), sin(g) - t * cos(g)))
    }
}
