import Engine
import LocalAuthentication
import SwiftUI
import UIKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ a: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        #if DEBUG
        Frames.mark("our code")
        Trial.begin()
        #endif
        Backup.register()
        Cleaning.register()
        return true
    }
    func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: s.role)
        c.delegateClass = SceneDelegate.self
        return c
    }
}
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ s: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let s = s as? UIWindowScene else { return }
        Model.shared.start()
        let w = UIWindow(windowScene: s)
        w.tintColor = .petrol
        w.overrideUserInterfaceStyle = Model.shared.settings.look.style
        w.rootViewController = Root()
        w.makeKeyAndVisible()
        window = w
    }
    func sceneWillResignActive(_ s: UIScene) { Root.shared?.shade(true) }
    func sceneDidBecomeActive(_ s: UIScene) { Root.shared?.shade(false) }
    func sceneDidEnterBackground(_ s: UIScene) { Root.shared?.shut(); Root.shared?.cover(); Backup.plan(); Cleaning.plan() }
    func sceneWillEnterForeground(_ s: UIScene) { Model.shared.came(); Root.shared?.unlock() }
}

/** The tabs, and over them the photo that is open and the line that says what was done. */
final class Root: UIViewController {
    private(set) static weak var shared: Root?
    let viewer = Viewer()
    private let toast = Toast()
    private let shell = UIHostingController(rootView: Shell())
    private var curtain: UIView?, shadow: UIView?
    private var finger: SideFinger?

    override func loadView() {
        super.loadView()
        Root.shared = self
        view.backgroundColor = .page
        addChild(shell)
        view.addSubview(shell.view)
        shell.didMove(toParent: self)
        finger = SideFinger(on: shell.view)
        for v in [viewer, toast] as [UIView] { view.addSubview(v) }
        viewer.act = { [weak self] a, p, v in self?.act(a, p, v) }
        // What is under the photo is not there for VoiceOver.
        viewer.onOpen = { [weak self] on in self?.shell.view.accessibilityElementsHidden = on }
        viewer.onClose = { [weak self] in self?.setNeedsStatusBarAppearanceUpdate() }
        if Model.shared.settings.lock { cover(); unlock() }
        NotificationCenter.default.addObserver(forName: .pictureChanged, object: nil, queue: .main) { [weak self] n in
            let ids = n.object as? Set<String> ?? []
            MainActor.assumeIsolated { if let v = self?.viewer, v.isOpen, let p = v.photo, ids.contains(p.id) { v.again() } }
        }
        watch()
    }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        for v in [shell.view!, viewer] { v.frame = view.bounds }
        curtain?.frame = view.bounds
        toast.place(in: view)
    }
    override var prefersStatusBarHidden: Bool { viewer.hidesStatus }
    override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation { .fade }

    /** A notification may have led here. */
    override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); Cleaning.shared.lead() }
    /** Follows what is said. */
    private func watch() {
        let m = Model.shared
        let told = withObservationTracking { m.told } onChange: { DispatchQueue.main.async { MainActor.assumeIsolated { self.watch() } } }
        toast.show(told)
    }

    // Opening

    func open(_ p: Photo, in w: WallView) { viewer.show(p, of: w.photos, from: w) }
    /** The largest size goes on into the photo, under the same fingers. */
    func pinchOpen(_ p: Photo, _ at: CGPoint, in w: WallView) -> Fingers.Pinch? {
        viewer.show(p, of: w.photos, from: w)
        return viewer.pinch(w.convert(at, to: viewer)).map { z in Fingers.Pinch(move: { [weak w, weak self] r, c in if let w, let self { z.move(r, w.convert(c, to: self.viewer)) } }, end: z.end) }
    }
    func look(_ p: Photo, in w: WallView) -> Peek { Peek(p, wall: w, in: view) }

    /** What is on top, to put something over it. */
    var top: UIViewController { var v: UIViewController = self; while let p = v.presentedViewController, !p.isBeingDismissed { v = p }; return v }
    func sheet(_ v: some View, large: Bool = false) {
        let h = UIHostingController(rootView: v)
        if let s = h.sheetPresentationController {
            s.detents = large ? [.large()] : [.medium(), .large()]
            s.prefersGrabberVisible = !large
        }
        put(h, animated: true)
    }
    /** One that is on its way out is let out first: UIKit would drop the new one without a word. */
    private func put(_ v: UIViewController, animated: Bool) {
        let t = top
        if t.presentedViewController?.isBeingDismissed == true || t.isBeingPresented { DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in self?.put(v, animated: animated) } } else { t.present(v, animated: animated) }
    }
    func full(_ v: some View, animated: Bool = true) {
        let h = UIHostingController(rootView: v)
        h.modalPresentationStyle = .overFullScreen
        h.modalTransitionStyle = .crossDissolve
        h.view.backgroundColor = .clear
        put(h, animated: animated)
    }

    func act(_ a: Viewer.Act, _ p: Photo, _ from: UIView) {
        let m = Model.shared
        switch a {
        case .share: Share.open([p], from: from)
        case .add: sheet(AddPage(photos: [p], after: {}))
        case .delete: Task { _ = await m.delete([p]) }
        case .archive: m.move([p], to: .archive)
        case .lock: sheet(LockPage(photos: [p], after: {}))
        case .unlock: m.unlock([p])
        case .edit: full(Editor(photo: p, box: view.bounds) { m.phone.look() }, animated: false)
        case .copyEdit: m.copyEdit(p)
        case .copy:
            m.pictures.ask(p, side: 2400, square: false, give: { i, whole in if whole { UIPasteboard.general.image = i; m.say("Copied") } }, fail: { _ in m.say("Full size comes when you're connected") })
        }
    }

    // The lock

    /** Over the locked photos, whenever something else is in front: also in the list of open apps. */
    func shade(_ on: Bool) {
        shadow?.removeFromSuperview()
        shadow = nil
        guard on, Locked.shared.open, let w = view.window else { return }
        let v = UIView(frame: w.bounds)
        v.backgroundColor = .page
        w.addSubview(v)
        shadow = v
    }
    /** The app leaves the screen: Locked is closed, and whatever was opened from it. */
    func shut() {
        guard Locked.shared.open else { return }
        Locked.shared.open = false
        viewer.leave()
        if presentedViewController != nil { dismiss(animated: false) }
    }
    /** Among the recent apps nobody sees the photos either. */
    func cover() {
        guard Model.shared.settings.lock, curtain == nil else { return }
        let c = UIHostingController(rootView: Curtain { [weak self] in self?.unlock() })
        c.view.frame = view.bounds
        view.addSubview(c.view)
        curtain = c.view
    }
    func unlock() {
        guard curtain != nil else { return }
        Task { if await Unlock.ask("Opens your photos") { UIView.animate(withDuration: 0.2, animations: { self.curtain?.alpha = 0 }) { _ in self.curtain?.removeFromSuperview(); self.curtain = nil } } }
    }
}
enum Unlock {
    static func ask(_ why: String) async -> Bool { if Unlock.given { return true }; return (try? await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: why)) ?? false }
    /** A simulator has no lock: its tests say that somebody opened it. In no release. */
    static var given: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-opened")
        #else
        false
        #endif
    }
    static var possible: Bool { given || LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }
}
private struct Curtain: View {
    let again: () -> Void
    var body: some View {
        ZStack { Color.page; VStack(spacing: 24) { Filled(.mark, 56).foregroundStyle(Color.petrol); Button("Unlock", action: again).buttonStyle(Big()).frame(maxWidth: 200) } }.ignoresSafeArea()
    }
}

/** One line of what was done, and the way back. */
private final class Toast: UIVisualEffectView {
    private let words = UILabel(), back = UIButton(configuration: .plain())
    private var told: Told?, timer: Timer?
    init() {
        super.init(effect: UIGlassEffect(style: .regular))
        cornerConfiguration = .capsule()
        words.textColor = .ink
        words.numberOfLines = 2
        back.addAction(UIAction { [weak self] _ in let u = self?.told?.undo; self?.hide(); u?() }, for: .touchUpInside)
        back.accessibilityIdentifier = "undo"
        contentView.addSubview(words); contentView.addSubview(back)
        isHidden = true
        accessibilityIdentifier = "toast"
    }
    required init?(coder: NSCoder) { fatalError() }
    func place(in v: UIView) {
        words.font = Mona.scaled(16, 600, most: 24)
        let undo = told?.undo != nil
        back.isHidden = !undo
        back.configuration?.attributedTitle = AttributedString("Undo", attributes: AttributeContainer([.font: Mona.scaled(16, 700, most: 24), .foregroundColor: UIColor.petrol]))
        let b = undo ? back.sizeThatFits(v.bounds.size) : .zero
        let w = words.sizeThatFits(CGSize(width: v.bounds.width - 80 - b.width, height: 100)), h = max(48, w.height + 24)
        bounds = CGRect(x: 0, y: 0, width: w.width + b.width + (undo ? 28 : 40), height: h)
        center = CGPoint(x: v.bounds.midX, y: v.bounds.height - v.safeAreaInsets.bottom - 70 - h / 2)
        words.frame = CGRect(x: 20, y: (h - w.height) / 2, width: w.width, height: w.height)
        back.frame = CGRect(x: words.frame.maxX + 4, y: 0, width: b.width, height: h)
    }
    func show(_ t: Told?) {
        guard t != told else { return }
        told = t
        guard let t else { return hide() }
        words.text = t.text
        if let s = superview { place(in: s); s.bringSubviewToFront(self) }
        isHidden = false
        alpha = 0
        transform = CGAffineTransform(translationX: 0, y: 30).scaledBy(x: 0.9, y: 0.9)
        glide(.menus) { self.alpha = 1; self.transform = .identity }
        UIAccessibility.post(notification: .announcement, argument: t.text)
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: t.undo == nil ? 1.9 : UIAccessibility.isVoiceOverRunning ? 12 : 4.6, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.hide() } }
    }
    private func hide() {
        timer?.invalidate()
        let was = told
        UIView.animate(withDuration: 0.25, animations: { self.alpha = 0 }) { _ in if self.told == was { self.isHidden = true; if Model.shared.told == was { Model.shared.told = nil } } }
    }
}
