import AVFoundation
import Engine
import UIKit

/** A video in its page. It is made ready while its page is still beside the screen, and is seen from its first picture on: until then the photo of it stands there, so nothing flashes. */
@MainActor final class Reel {
    final class Screen: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var film: AVPlayerLayer { layer as! AVPlayerLayer }
    }
    let screen = Screen()
    private let player: AVPlayer
    private let length: Double
    private var seen: NSKeyValueObservation?, ticks: Any?, ended: NSObjectProtocol?, away: NSObjectProtocol?
    /** Told whenever it is somewhere else, plays or stops. */
    var tell: () -> Void = {}
    private(set) var plays = false
    private var over = false

    init(_ item: AVPlayerItem, length l: Double) {
        player = AVPlayer(playerItem: item)
        length = max(l, 0.1)
        player.actionAtItemEnd = .pause
        player.isMuted = true
        screen.isUserInteractionEnabled = false
        screen.film.videoGravity = .resizeAspectFill
        screen.isHidden = true
        screen.film.player = player
        seen = screen.film.observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] l, _ in
            guard l.isReadyForDisplay else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.screen.isHidden = false } }
        }
        ticks = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 60), queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.tell() } }
        ended = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.plays = false; self?.over = true; self?.tell() } }
        away = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.play(false) } }
    }
    var whole: Double { let d = player.currentItem?.duration.seconds ?? 0; return d.isFinite && d > 0 ? d : length }
    /** Where it is, or is on its way to. */
    var at: Double { goal ?? going ?? (over ? whole : clamp(player.currentTime().seconds, 0, whole)) }
    var muted: Bool { get { player.isMuted } set { player.isMuted = newValue } }

    func play(_ on: Bool) {
        if on, over { over = false; seek(0) }
        plays = on
        if on { player.play() } else { player.pause() }
        tell()
    }
    /** A finger on the line: it stands still, and follows. */
    func hold() { player.pause() }
    func go() { if plays, !over { player.play() } }

    // One jump after the other: a new one that comes while it is still on its way takes the place of those before.
    private var goal: Double?, going: Double?
    func seek(_ s: Double, exact: Bool = true) {
        over = false
        goal = clamp(s, 0, max(0, whole - 0.02))
        next(exact)
    }
    private func next(_ exact: Bool) {
        guard going == nil, let g = goal else { return }
        going = g; goal = nil
        let near = exact ? CMTime.zero : CMTime(value: 1, timescale: 30)
        player.seek(to: CMTime(seconds: g, preferredTimescale: 600), toleranceBefore: near, toleranceAfter: near) { [weak self] _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { guard let self else { return }; self.going = nil; self.next(true); self.tell() } }
        }
    }
    func end() {
        tell = {}
        player.pause()
        if let t = ticks { player.removeTimeObserver(t); ticks = nil }
        for o in [ended, away] { if let o { NotificationCenter.default.removeObserver(o) } }
        ended = nil; away = nil; seen = nil
        screen.film.player = nil
        screen.removeFromSuperview()
    }

    /** Without sound the music somebody listens to goes on; with it, it is heard also where the phone is set to silent. */
    static func sound(_ on: Bool) {
        guard on != heard else { return }
        defer { heard = on }
        let s = AVAudioSession.sharedInstance()
        if on { try? s.setCategory(.playback, mode: .moviePlayback); try? s.setActive(true) } else { if heard == true { try? s.setActive(false, options: .notifyOthersOnDeactivation) }; try? s.setCategory(.ambient) }
    }
    private static var heard: Bool?
}

/** What a video needs, in one slim line: play, where it is, and its sound. */
final class ReelBar: UIVisualEffectView {
    let play = UIButton(configuration: .plain()), sound = UIButton(configuration: .plain()), track = Track()
    private var shown: (plays: Bool, muted: Bool)?
    init() {
        let g = UIGlassEffect(style: .regular)
        g.isInteractive = true
        // Words on a photo: enough of the page behind them for any photo.
        g.tintColor = .page.withAlphaComponent(0.55)
        super.init(effect: g)
        cornerConfiguration = .capsule()
        play.accessibilityIdentifier = "viewer.play"; sound.accessibilityIdentifier = "viewer.sound"
        for v in [play, sound] { v.configuration?.baseForegroundColor = .ink; v.configuration?.contentInsets = .zero }
        for v in [play, track, sound] as [UIView] { contentView.addSubview(v) }
        accessibilityIdentifier = "viewer.reel"
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height
        play.frame = CGRect(x: 4, y: 0, width: 46, height: h)
        sound.frame = CGRect(x: bounds.width - 50, y: 0, width: 46, height: h)
        track.frame = CGRect(x: 50, y: 0, width: bounds.width - 100, height: h)
    }
    func show(_ r: Reel?, length: Double, muted: Bool) {
        let plays = r?.plays ?? false
        if shown == nil || shown! != (plays, muted) {
            shown = (plays, muted)
            play.configuration?.image = .solid(plays ? .pause : .play, 24)
            play.accessibilityLabel = plays ? "Pause" : "Play"
            sound.configuration?.image = .sign(muted ? .mute : .sound, 22)
            sound.accessibilityLabel = muted ? "Sound on" : "Sound off"
        }
        if !track.held { track.put(r?.at ?? 0, of: r?.whole ?? length) }
    }

    final class Track: UIControl {
        private let rail = UIView(), done = UIView(), now = UILabel(), all = UILabel()
        private var at = 0.0, whole = 1.0, from = (x: CGFloat(0), at: 0.0), moved = false
        private(set) var held = false
        /** Where the finger has it, and whether it has let go. */
        var drag: (Double, _ ended: Bool) -> Void = { _, _ in }
        override init(frame: CGRect) {
            super.init(frame: frame)
            rail.backgroundColor = .ink.withAlphaComponent(0.22); done.backgroundColor = .ink
            for l in [now, all] { l.font = .monospacedDigitSystemFont(ofSize: min(17, UIFontMetrics.default.scaledValue(for: 12)), weight: .semibold); l.textColor = .ink }
            all.textAlignment = .right
            for v in [rail, done, now, all] { v.isUserInteractionEnabled = false; addSubview(v) }
            isAccessibilityElement = true
            accessibilityLabel = "Where the video is"
            accessibilityTraits = .adjustable
            accessibilityIdentifier = "viewer.track"
        }
        required init?(coder: NSCoder) { fatalError() }
        func put(_ a: Double, of w: Double) {
            guard a != at || w != whole else { return }
            at = a; whole = max(w, 0.1)
            place()
        }
        override func layoutSubviews() { super.layoutSubviews(); place() }
        private func place() {
            let a = Said.length(at.rounded(.down)), b = Said.length(whole)
            if now.text != a { now.text = a }
            if all.text != b { all.text = b }
            let w = max(all.sizeThatFits(bounds.size).width, 30), h: CGFloat = held ? 9 : 5
            now.frame = CGRect(x: 2, y: 0, width: w, height: bounds.height)
            all.frame = CGRect(x: bounds.width - w - 2, y: 0, width: w, height: bounds.height)
            let r = CGRect(x: w + 12, y: (bounds.height - h) / 2, width: max(1, bounds.width - 2 * w - 24), height: h)
            rail.frame = r
            done.frame = CGRect(x: r.minX, y: r.minY, width: r.width * CGFloat(clamp(at / whole, 0, 1)), height: h)
            rail.layer.cornerRadius = h / 2; done.layer.cornerRadius = h / 2
        }
        private func grow(_ on: Bool) { held = on; UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) { self.place() } }
        override func beginTracking(_ t: UITouch, with e: UIEvent?) -> Bool {
            from = (t.location(in: self).x, at); moved = false
            Haptic.ready()
            grow(true)
            return true
        }
        /** The line goes along by as much as the finger does, wherever it was put down. */
        override func continueTracking(_ t: UITouch, with e: UIEvent?) -> Bool {
            Calm.stir()
            let d = t.location(in: self).x - from.x
            if !moved, abs(d) < 4 { return true }
            moved = true
            set(from.at + Double(d / rail.bounds.width) * whole, false)
            return true
        }
        override func endTracking(_ t: UITouch?, with e: UIEvent?) {
            // A tap goes there.
            if !moved, let t { set(Double((t.location(in: self).x - rail.frame.minX) / rail.bounds.width) * whole, false) }
            grow(false)
            drag(at, true)
        }
        override func cancelTracking(with e: UIEvent?) { grow(false); drag(at, true) }
        private func set(_ s: Double, _ ended: Bool) {
            let to = clamp(s, 0, whole)
            if (to == 0 || to == whole), to != at { Haptic.stop.play() }
            at = to
            place()
            drag(to, ended)
        }
        override var accessibilityValue: String? { get { "\(Said.length(at.rounded(.down))) of \(Said.length(whole))" } set {} }
        override func accessibilityIncrement() { set(at + whole / 20, true) }
        override func accessibilityDecrement() { set(at - whole / 20, true) }
    }
}
