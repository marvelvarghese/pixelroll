#if DEBUG
import Engine
import UIKit

/** For the tests on a simulator: what a person would do in the phone's settings is given when the app starts. In no release. */
@MainActor enum Trial {
    /** No request gets anywhere, as in flight mode. */
    nonisolated(unsafe) static var nowhere = false
    static func begin() {
        let a = ProcessInfo.processInfo.arguments
        func has(_ s: String) -> Bool { a.contains(s) }
        if has("-fresh") {
            Bundle.main.bundleIdentifier.map { UserDefaults.standard.removePersistentDomain(forName: $0) }
            Shared.settings.removePersistentDomain(forName: Shared.group)
            for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(at: Shared.folder.appending(path: "photos.db" + end)) }
            Keychain.shared.write(nil)
        }
        if has("-sections") { UserDefaults.standard.set(true, forKey: "sections") }
        if has("-nowhere") { Trial.nowhere = true }
        if has("-frames") { Frames.shared.start() }
    }
}
struct Flight: Net { func send(_ r: URLRequest, _ body: Data?) async throws -> (Data, HTTPURLResponse) { throw NoNetwork() } }

/** How evenly frames came, for the measurements. A simulator is not a phone: it says what is slow, not how slow it is. */
@MainActor final class Frames: NSObject {
    static let shared = Frames()
    private var link: CADisplayLink?, last = 0.0, late = 0, all = 0, worst = 0.0
    private let label = UILabel()
    func start() { link = CADisplayLink(target: self, selector: #selector(tick)); link?.add(to: .main, forMode: .common) }
    @objc private func tick(_ l: CADisplayLink) {
        if last > 0 { let d = l.timestamp - last; all += 1; if d > l.duration * 1.5 { late += 1 }; worst = max(worst, d) }
        last = l.timestamp
        if all % 60 == 0, let w = Root.shared?.view {
            if label.superview == nil { label.frame = CGRect(x: 0, y: 0, width: 1, height: 1); label.isAccessibilityElement = true; label.accessibilityIdentifier = "frames"; w.addSubview(label) }
            label.accessibilityLabel = "\(late) late of \(all), worst \(Int(worst * 1000)) ms"
        }
    }
}
#endif
