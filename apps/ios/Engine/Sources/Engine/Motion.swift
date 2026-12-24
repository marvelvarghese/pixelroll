import CoreGraphics
import Foundation

@inlinable public func clamp<T: Comparable>(_ v: T, _ a: T, _ b: T) -> T { max(a, min(b, v)) }
@inlinable public func lerp(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }

/** How far something gives way past its end: less and less, never more than its size. */
public func rubber(_ d: Double, _ size: Double) -> Double {
    guard d != 0, size > 0 else { return 0 }
    return (d < 0 ? -1 : 1) * (1 - 1 / (abs(d) * 0.55 / size + 1)) * size
}

/** The springs of the design, by response and damping. */
public struct Spring: Equatable, Sendable {
    public let response: Double
    public let damping: Double
    public init(_ response: Double, _ damping: Double) { self.response = response; self.damping = damping }
    var w: Double { 2 * .pi / response }
    /** What Android calls it. */
    public var stiffness: Double { w * w }

    public static let zoom = Spring(0.42, 0.86)
    public static let pages = Spring(0.42, 0.94)
    public static let sheets = Spring(0.42, 0.90)
    public static let wall = Spring(0.38, 0.95)
    public static let room = Spring(0.46, 0.88)
    public static let menus = Spring(0.32, 0.76)
    /** Nothing flies where motion is reduced. */
    public static let still = Spring(0.105, 1)

    /** Where it is `t` seconds after it left `d` away from its end with speed `v`. */
    public func offset(_ d: Double, _ v: Double, _ t: Double) -> Double {
        if damping < 0.999 {
            let q = w * (1 - damping * damping).squareRoot()
            return exp(-damping * w * t) * (d * cos(q * t) + (v + damping * w * d) / q * sin(q * t))
        }
        return exp(-w * t) * (d + (v + w * d) * t)
    }
}

/**
 * Numbers that move together and can be caught at any moment. It keeps no
 * clock: whoever draws calls `step` with the time.
 */
public final class Moving {
    private struct Way { var to, d, v, start, last: Double; var spring: Spring }
    public private(set) var v: [Double]
    private var u: [Double]
    private var ways: [Way?]
    private let near: [Double]
    private var ended: ((Bool) -> Void)?

    /** `near`: how close to its end each has to be to be there. */
    public init(_ v: [Double], near: [Double]) {
        self.v = v
        self.near = near
        u = Array(repeating: 0, count: v.count)
        ways = Array(repeating: nil, count: v.count)
    }

    public var busy: Bool { ways.contains { $0 != nil } }
    public func moving(_ k: Int) -> Bool { ways[k] != nil }
    public func speed(_ k: Int) -> Double { u[k] }

    public func set(_ to: [Int: Double]) {
        for (k, x) in to { ways[k] = nil; v[k] = x; u[k] = 0 }
        settle()
    }
    /** Lets go of these where they are. */
    public func hold(_ keys: [Int]) {
        for k in keys { ways[k] = nil; u[k] = 0 }
        settle()
    }
    private func settle() {
        guard !busy, let e = ended else { return }
        ended = nil
        e(false)
    }

    public func to(_ to: [Int: Double], _ spring: Spring, speed: [Int: Double] = [:], at now: Double, ended done: ((Bool) -> Void)? = nil) {
        let old = ended
        ended = nil
        old?(false)
        for (k, x) in to { ways[k] = Way(to: x, d: v[k] - x, v: speed[k] ?? u[k], start: now, last: 0, spring: spring) }
        ended = done
        if to.isEmpty { ended = nil; done?(true) }
    }

    public func step(_ now: Double) {
        for k in ways.indices {
            guard var w = ways[k] else { continue }
            let t = max(0, now - w.start)
            let x = w.spring.offset(w.d, w.v, t)
            let was = v[k], dt = t - w.last
            if dt > 0 { u[k] = (w.to + x - was) / dt }
            w.last = t
            v[k] = w.to + x
            if (t > 0.06 && abs(x) < near[k] && abs(u[k]) < near[k] * 24) || t > 3 { v[k] = w.to; u[k] = 0; ways[k] = nil } else { ways[k] = w }
        }
        guard !busy, let e = ended else { return }
        ended = nil
        e(true)
    }
}

/** How far a photo can be zoomed, and where it may be then. */
public struct Zoom {
    public static let most = 6.0
    public let screen: CGSize
    public let fit: CGSize
    /** Each point of the fitted photo is one pixel of the screen when it is this large. */
    public let trueSize: Double

    public init(photo: CGSize, screen: CGSize, scale: Double) {
        self.screen = screen
        let w = max(photo.width, 1), h = max(photo.height, 1)
        let k = min(screen.width / w, screen.height / h)
        fit = CGSize(width: w * k, height: h * k)
        trueSize = Double(w) / (Double(fit.width) * scale)
    }

    public var fill: Double { max(screen.width / fit.width, screen.height / fit.height) }
    public var stops: [Double] { [fill, trueSize, Zoom.most].filter { $0 > 1.05 && $0 <= Zoom.most } }
    public var double: Double { min(Zoom.most, max(2.4, fill)) }

    /** How far its middle may be from the screen's. */
    public func room(_ s: Double) -> CGSize {
        CGSize(width: max(0, (fit.width * s - screen.width) / 2), height: max(0, (fit.height * s - screen.height) / 2))
    }
    /** Gives way past both ends. */
    public func soft(_ s: Double) -> Double {
        if s > Zoom.most { return Zoom.most * (1 + 0.35 * (1 - Zoom.most / s)) }
        if s < 1 { return 1 - (1 - s) * 0.75 }
        return s
    }
    /** Whether a stop lies between two sizes. */
    public func passes(_ a: Double, _ b: Double) -> Bool { stops.contains { (a - $0) * (b - $0) < 0 } }
    /** Where a double tap at `p`, seen from the middle of the screen, brings the photo. */
    public func toward(_ p: CGPoint, _ s: Double) -> CGPoint {
        let r = room(s)
        return CGPoint(x: clamp(p.x * (1 - s), -r.width, r.width), y: clamp(p.y * (1 - s), -r.height, r.height))
    }
}

/** A tile's square, seen from the photo it grows into. */
public struct Crop: Equatable {
    public var x, y, s, ex, ey: Double
    public init(tile r: CGRect, fit f: CGSize, screen: CGSize) {
        let k = max(r.width / f.width, r.height / f.height)
        x = Double(r.midX - screen.width / 2)
        y = Double(r.midY - screen.height / 2)
        s = Double(k)
        ex = Double(f.width - r.width / k) / 2
        ey = Double(f.height - r.height / k) / 2
    }
}
