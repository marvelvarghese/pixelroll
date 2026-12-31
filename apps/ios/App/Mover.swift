import Engine
import UIKit

/** Numbers that move on springs, drawn on every frame. They can be caught in mid-air. */
@MainActor final class Mover {
    let m: Moving
    private let draw: ([Double]) -> Void
    init(_ v: [Double], near: [Double], _ draw: @escaping ([Double]) -> Void) { m = Moving(v, near: near); self.draw = draw }

    var v: [Double] { m.v }
    var busy: Bool { m.busy }
    func set(_ to: [Int: Double]) { m.set(to); draw(m.v) }
    func hold(_ keys: [Int]) { m.hold(keys) }
    func to(_ to: [Int: Double], _ s: Engine.Spring, speed: [Int: Double] = [:], ended: ((Bool) -> Void)? = nil) {
        m.to(to, UIAccessibility.isReduceMotionEnabled ? .still : s, speed: speed, at: CACurrentMediaTime(), ended: ended)
        Ticker.shared.add(self)
    }
    fileprivate func step(_ now: Double) { m.step(now); draw(m.v) }
}

/** One clock for all of them. It stands still while nothing moves. */
@MainActor private final class Ticker: NSObject {
    static let shared = Ticker()
    private var live = [ObjectIdentifier: Mover]()
    private var link: CADisplayLink?
    func add(_ b: Mover) {
        live[ObjectIdentifier(b)] = b
        start()
    }
    private func start() {
        guard link == nil else { return }
        let l = CADisplayLink(target: self, selector: #selector(tick))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
    }
    @objc private func tick(_ l: CADisplayLink) {
        for (k, b) in live { b.step(l.targetTimestamp); if !b.busy { live[k] = nil } }
        if live.isEmpty, !fingers { link?.invalidate(); link = nil }
    }
    /** While a finger drags something the screen goes on at its full pace, also between two of its movements. */
    var fingers = false { didSet { if fingers { start() } } }
}

/**
 * One finger is a tap, a hold or a drag; two are a pinch. Whoever listens gets
 * each movement as it comes, and the speed at the end.
 */
@MainActor final class Fingers: UIGestureRecognizer, UIGestureRecognizerDelegate {
    struct Drag { var move: (CGFloat, CGFloat, CGPoint) -> Void; var end: (CGFloat, CGFloat, Bool) -> Void }
    struct Pinch { var move: (Double, CGPoint) -> Void; var end: () -> Void }
    enum Axis { case x, y }

    var down: (CGPoint) -> Void = { _ in }
    var tap: (CGPoint) -> Void = { _ in }
    var hold: (CGPoint) -> Drag? = { _ in nil }
    var drag: (_ from: CGPoint, _ by: CGPoint, _ axis: Axis) -> Drag? = { _, _, _ in nil }
    var pinch: (CGPoint) -> Pinch? = { _ in nil }
    var takes: (UITouch) -> Bool = { _ in true }

    private var touches = [UITouch]()
    /** How far it went before it was known for a drag: what it drags does not jump by that. */
    private var slack = CGPoint.zero
    private var start = CGPoint.zero, moved = false, after = false, spread = 1.0
    private var one: Drag?, two: Pinch?, timer: Timer?
    private var trail = [(CGPoint, Double)]()

    init() { super.init(target: nil, action: nil); delegate = self; delaysTouchesEnded = false }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive t: UITouch) -> Bool { takes(t) }

    private func mid() -> (CGPoint, Double) {
        let a = touches[0].location(in: view), b = touches[1].location(in: view)
        return (CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2), max(24, hypot(a.x - b.x, a.y - b.y)))
    }
    override func touchesBegan(_ new: Set<UITouch>, with e: UIEvent) {
        for t in new {
            touches.append(t)
            if touches.count == 1 {
                start = t.location(in: view); slack = .zero; moved = false; after = false; one = nil
                trail = [(start, t.timestamp)]
                Haptic.ready()
                down(start)
                timer?.invalidate()
                timer = Timer.scheduledTimer(withTimeInterval: 0.43, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.held() } }
            } else if touches.count == 2 {
                timer?.invalidate()
                let was = one
                one = nil; moved = true
                was?.end(0, 0, true)
                let (c, d) = mid()
                spread = d
                two = pinch(c)
                Ticker.shared.fingers = two != nil
                if two != nil, state == .possible { state = .began }
            }
        }
    }
    private func held() {
        guard touches.count == 1, !moved, let g = hold(start) else { return }
        moved = true
        one = g
        if state == .possible { state = .began }
    }
    override func touchesMoved(_ t: Set<UITouch>, with e: UIEvent) {
        Calm.stir()
        if touches.count > 1 { let (c, d) = mid(); two?.move(d / spread, c); return }
        guard !after, let f = touches.first else { return }
        let p = f.location(in: view), d = CGPoint(x: p.x - start.x, y: p.y - start.y)
        trail.append((p, f.timestamp))
        if trail.count > 12 { trail.removeFirst() }
        if !moved {
            if hypot(d.x, d.y) < 7 { return }
            moved = true
            timer?.invalidate()
            slack = d
            one = drag(start, d, abs(d.x) > abs(d.y) ? .x : .y)
            Ticker.shared.fingers = one != nil
            if one != nil, state == .possible { state = .began }
        }
        one?.move(d.x - slack.x, d.y - slack.y, p)
    }
    override func touchesEnded(_ t: Set<UITouch>, with e: UIEvent) { up(t, false) }
    override func touchesCancelled(_ t: Set<UITouch>, with e: UIEvent) { up(t, true) }
    private func up(_ gone: Set<UITouch>, _ cancelled: Bool) {
        for t in gone {
            guard let n = touches.firstIndex(of: t) else { continue }
            let had = touches.count
            touches.remove(at: n)
            timer?.invalidate()
            if had == 2 { let z = two; two = nil; after = true; z?.end(); continue }
            if had > 2 { continue }
            if after { continue }
            let recent = trail.filter { t.timestamp - $0.1 < 0.09 }
            var v = CGPoint.zero
            if let a = recent.first, let b = recent.last, recent.count > 1 { let dt = max(0.012, b.1 - a.1); v = CGPoint(x: (b.0.x - a.0.x) / dt, y: (b.0.y - a.0.y) / dt) }
            if moved { let g = one; one = nil; g?.end(v.x, v.y, cancelled) } else if !cancelled { tap(start) }
        }
        if touches.isEmpty { Ticker.shared.fingers = false; state = state == .possible ? .failed : cancelled ? .cancelled : .ended }
    }
    override func reset() { Ticker.shared.fingers = false; touches = []; timer?.invalidate(); one = nil; two = nil }
}
