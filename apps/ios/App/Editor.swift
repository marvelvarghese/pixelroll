import CoreImage
import Engine
import Photos
import SwiftUI
import UniformTypeIdentifiers

/** Does to a picture what somebody chose (Engine/Develop.swift says how). The first photo is never touched. */
enum Darkroom {
    static let format = "app.pixelroll.edit"
    static let context = CIContext(options: [.cacheIntermediates: false])

    static func draw(_ i: CIImage) -> UIImage? { context.createCGImage(i, from: i.extent, format: .RGBA8, colorSpace: Develop.space(i)).map { UIImage(cgImage: $0) } }

    static func options() -> PHContentEditingInputRequestOptions {
        let o = PHContentEditingInputRequestOptions()
        o.isNetworkAccessAllowed = true
        // With this answer the phone gives the first photo, not the edited one. What PixelRoll kept in earlier versions is read as well.
        o.canHandleAdjustmentData = { $0.formatIdentifier == format }
        return o
    }
    static func input(_ a: PHAsset) async -> PHContentEditingInput? { await withCheckedContinuation { c in _ = a.requestContentEditingInput(with: options()) { i, _ in c.resume(returning: i) } } }
    static func had(_ i: PHContentEditingInput, _ size: CGSize) -> PhotoEdit { i.adjustmentData.flatMap { $0.formatIdentifier == format ? PhotoEdit.read($0.data, size: PhotoEdit.Size(size.width, size.height)) : nil } ?? PhotoEdit() }

    /** - Returns: whether all of it came along; without it, what makes the photo brighter on a bright screen did not. */
    static func save(_ e: PhotoEdit, _ input: PHContentEditingInput, _ a: PHAsset) async throws -> Bool {
        let (out, whole) = try await made(e, input)
        try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest(for: a).contentEditingOutput = out }
        return whole
    }
    /** What the phone is given: the picture, and what was done to make it. */
    private static func made(_ e: PhotoEdit, _ input: PHContentEditingInput) async throws -> (PHContentEditingOutput, Bool) {
        let out = PHContentEditingOutput(contentEditingInput: input)
        out.adjustmentData = PHAdjustmentData(formatIdentifier: format, formatVersion: "2", data: e.data)
        var whole = true
        if input.livePhoto != nil, let live = PHLivePhotoEditingContext(livePhotoEditingInput: input) {
            // Each picture of it, so that it still moves.
            live.frameProcessor = { f, _ in Develop.all(f.image, e, in: Develop.space(f.image)) }
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, any Error>) in
                live.saveLivePhoto(to: out, options: nil) { well, error in if well { c.resume() } else { c.resume(throwing: error ?? NoNetwork()) } }
            }
        } else { whole = try still(e, input, out) }
        return (out, whole)
    }

    /** How large the first photo is. */
    private static func large(_ i: PHContentEditingInput, _ a: PHAsset) -> CGSize { i.fullSizeImageURL.flatMap { CIImage(contentsOf: $0, options: [.applyOrientationProperty: true]) }?.extent.size ?? CGSize(width: a.pixelWidth, height: a.pixelHeight) }
    static func read(_ edit: Data, _ a: PHAsset) async -> PhotoEdit? {
        guard let i = await input(a) else { return nil }
        let s = large(i, a)
        return PhotoEdit.read(edit, size: PhotoEdit.Size(s.width, s.height)).flatMap { $0.none ? nil : $0 }
    }
    /** What PixelRoll did to it, or nil. */
    static func of(_ a: PHAsset) async -> PhotoEdit? { guard a.hasAdjustments, let i = await input(a) else { return nil }; let e = had(i, CGSize(width: a.pixelWidth, height: a.pixelHeight)); return e.none ? nil : e }
    /**
     Gives each of them another edit, and the phone asks once for all of them.
     - Parameters:
       - theirs: what was done to some of them on another phone or on the web, as JSON; it goes on from there
       - edit: from what was done to a photo before, and how large the photo is, to what is to be done to it now
     - Returns: those that were changed, with what was done to them before and is now
     */
    static func change(_ some: [PHAsset], theirs: [String: Data] = [:], _ edit: @escaping @Sendable (PHAsset, PhotoEdit, CGSize) -> PhotoEdit) async throws -> [(PHAsset, PhotoEdit, PhotoEdit)] {
        var all = [(PHAsset, PhotoEdit, PhotoEdit, PHContentEditingOutput?)]()
        for a in some {
            guard let i = await input(a) else { continue }
            let size = large(i, a)
            let was = theirs[a.localIdentifier].flatMap { PhotoEdit.read($0, size: PhotoEdit.Size(size.width, size.height)) } ?? had(i, size), now = edit(a, was, size)
            if now == was { continue }
            // One that cannot be done stays as it is, and the others go on.
            if now.none { all.append((a, was, now, nil)) } else if let (out, _) = try? await made(now, i) { all.append((a, was, now, out)) }
        }
        guard !all.isEmpty else { return [] }
        let these = all
        try await PHPhotoLibrary.shared().performChanges { for (a, _, _, out) in these { let r = PHAssetChangeRequest(for: a); if let out { r.contentEditingOutput = out } else { r.revertAssetContentToOriginal() } } }
        return all.map { ($0.0, $0.1, $0.2) }
    }
    private static func still(_ e: PhotoEdit, _ input: PHContentEditingInput, _ out: PHContentEditingOutput) throws -> Bool {
        guard let url = input.fullSizeImageURL, let i = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else { throw NoNetwork() }
        let space = Develop.space(i), done = Develop.all(i, e, in: space)
        let quality = [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.93 as Any]
        func write(_ i: CIImage, _ o: [CIImageRepresentationOption: Any]) throws { try context.writeJPEGRepresentation(of: i, to: out.renderedContentURL, colorSpace: space, options: o) }
        guard let more = CIImage(contentsOf: url, options: [.auxiliaryHDRGainMap: true, .applyOrientationProperty: true]) else { try write(done, quality); return true }
        // How bright it may get is said in what the camera wrote down.
        var said = i.properties
        said[kCGImagePropertyOrientation as String] = 1
        said[kCGImagePropertyTIFFDictionary as String] = (said[kCGImagePropertyTIFFDictionary as String] as? [String: Any])?.filter { $0.key != kCGImagePropertyTIFFOrientation as String }
        do { try write(done.settingProperties(said), quality.merging([.hdrGainMapImage: Develop.cut(more, e)]) { a, _ in a }); return true } catch { try write(done, quality); return false }
    }
    static func undo(_ a: PHAsset) async throws { try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest(for: a).revertAssetContentToOriginal() } }
}

extension Model {
    /** For the next photos: what PixelRoll did to this one. */
    func copyEdit(_ p: Photo) {
        Task {
            guard let here = p.localId.flatMap(pictures.asset) else { return }
            let theirs = await edits(of: [p])[p.id]
            var e: PhotoEdit?
            if let theirs { e = await Darkroom.read(theirs, here) } else if p.there == nil { e = await Darkroom.of(here) } else { return say("This needs a connection") }
            if let e { copied = e; Haptic.done.play(); say("Edits copied. Pick other photos and paste them") } else { say("PixelRoll did not edit this one") }
        }
    }
    /** Light, colour and the look of the copied edit; the part that stays only when that was asked for. */
    func pasteEdit(_ photos: [Photo], crop: Bool) {
        guard let e = copied else { return }
        let these = photos.filter { !$0.video && $0.localId != nil }, some = these.compactMap { $0.localId.flatMap(pictures.asset) }
        guard !some.isEmpty else { return say("Only photos that are on this iPhone can be edited") }
        say("Saving")
        Task {
            // What was done to it on another phone or on the web goes on from there.
            let theirs = await edits(of: these)
            do {
                let did = try await Task.detached {
                    try await Darkroom.change(some, theirs: theirs) { _, was, size in
                        var to = was
                        to.version = e.version; to.adjust = e.adjust; to.look = e.look
                        if crop { to.part = PhotoEdit.fit(PhotoEdit.Size(size.width, size.height), e.part) }
                        return to
                    }
                }.value
                Haptic.done.play()
                for (a, _, now) in did { store.edited(a.localIdentifier, now.none ? nil : now.data) }
                phone.look()
                keepEdits()
                guard !did.isEmpty else { return say("Nothing had to be changed") }
                let before = Dictionary(uniqueKeysWithValues: did.map { ($0.0.localIdentifier, $0.1) })
                say("\(did.count.formatted()) edited") { [self] in
                    Task {
                        // As they are now, and not as they were found.
                        let now = before.keys.compactMap(pictures.asset)
                        do {
                            let back = try await Task.detached { try await Darkroom.change(now) { a, _, _ in before[a.localIdentifier] ?? PhotoEdit() } }.value
                            for (a, _, now) in back { store.edited(a.localIdentifier, now.none ? nil : now.data) }
                            Haptic.undo.play(); phone.look(); keepEdits()
                        } catch { say(Model.words(error)) }
                    }
                }
            } catch { if (error as? PHPhotosError)?.code != .userCancelled { say(Model.words(error)) } }
        }
    }
}

extension Model {
    /** What was done to these on another phone or on the web, by the photo, as JSON. */
    func edits(of some: [Photo]) async -> [String: Data] {
        guard let api, let account else { return [:] }
        var all = [String: Data]()
        for p in some { if p.there != nil, let id = p.assetId, let s = try? await api.savedEdit(account.org, id) { all[p.id] = s.edit } }
        return all
    }
    /**
     The pictures that PixelRoll made of photos that the library has go there, each beside its original
     (PXE-2): it is one photo everywhere, and can be edited further on another phone and on the web.
     */
    func keepEdits() {
        // Nothing leaves the phone on the test server.
        guard !Servers.trial, !keeping, let api, let account else { return }
        keeping = true
        Task {
            defer { keeping = false }
            var tried = Set<String>()
            while let k = store.toKeep().first(where: { !tried.contains($0.id) }), backup.hold(false) == nil {
                tried.insert(k.id)
                do {
                    if let edit = k.edit {
                        guard let (d, type) = await Darkroom.picture(k.id) else { continue }
                        store.kept(k, try await api.keepEdit(account.org, k.asset, edit, revision: k.revision, picture: d, type: type))
                    } else if k.revision > 0 { store.kept(k, try await api.dropEdit(account.org, k.asset, revision: k.revision)) } else { store.notKept(k) }
                    // Edited further meanwhile: once more.
                    if store.toKeep().contains(where: { $0.id == k.id && $0.edit != k.edit }) { tried.remove(k.id) }
                } catch let e as ApiError where !e.passing && !e.signedOut {
                    store.notKept(k)
                    if e.code == "conflict" { say("This photo was edited somewhere else too. That one is shown here; yours is in the Photos app") }
                } catch { return }
            }
        }
    }
}
extension Darkroom {
    /** The picture of an edited photo as the phone keeps it, and its kind; nil where the phone has not made it yet. */
    static func picture(_ id: String) async -> (Data, String)? {
        guard let a = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject, let r = PHAssetResource.assetResources(for: a).first(where: { $0.type == .fullSizePhoto }) else { return nil }
        let o = PHAssetResourceRequestOptions()
        o.isNetworkAccessAllowed = true
        let to = FileManager.default.temporaryDirectory.appending(path: "edit-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: to) }
        guard (try? await PHAssetResourceManager.default().writeData(for: r, toFile: to, options: o)) != nil, let d = try? Data(contentsOf: to) else { return nil }
        return (d, UTType(r.uniformTypeIdentifier)?.preferredMIMEType ?? "image/jpeg")
    }
}

/** What each slider is called, and its sign. The other apps call them the same. */
private let sliders: [String: (String, Sign)] = [
    "brightness": ("Brightness", .sun), "contrast": ("Contrast", .half), "highlights": ("Highlights", .high), "shadows": ("Shadows", .low), "blackPoint": ("Black point", .black), "saturation": ("Saturation", .drop),
    "vibrance": ("Vibrance", .vivid), "warmth": ("Warmth", .warm), "tint": ("Tint", .tint), "sharpness": ("Sharpness", .sharp), "noise": ("Noise reduction", .grain), "vignette": ("Vignette", .vignette),
]
/** Those that are used every day; the others come with More. */
private let everyDay = ["brightness", "contrast", "saturation", "warmth"]
private let looks: [(String?, String)] = [(nil, "Original"), ("clear", "Clear"), ("petrol", "Petrol"), ("lateSun", "Late sun"), ("soft", "Soft"), ("blackAndWhite", "Black and white")]
/** Width by height; 0 as it was taken, nil for any. */
private let shapes: [(Double?, String)] = [(nil, "Free"), (0, "As taken"), (1, "Square"), (4.0 / 3, "4:3"), (16.0 / 9, "16:9")]

/** Light, looks and crop. The photo comes from where it was in the viewer, and goes back there. */
struct Editor: View {
    let photo: Photo
    /** The screen the photo was fitted to. */
    let box: CGRect
    let saved: () -> Void
    enum Tool: CaseIterable { case adjust, looks, crop }
    @State private var there = false
    @State private var tool = Tool.adjust
    @State private var dial = everyDay[0]
    @State private var all = false
    @State private var e = PhotoEdit()
    @State private var first = PhotoEdit()
    /** The part that was chosen, before the horizon made it smaller, and its shape. */
    @State private var base = PhotoEdit.Crop()
    @State private var shape: Double?
    /** Quarters to the right as they were pressed, so that the fourth goes on and not back. */
    @State private var turns = 0
    /** Of the photo that is worked on. */
    @State private var size: CGSize
    @State private var source: CIImage?
    @State private var lit: UIImage?
    @State private var plain: UIImage?
    @State private var tiny = [String: UIImage]()
    @State private var input: PHContentEditingInput?
    @State private var comparing = false
    @State private var busy = false
    @State private var wrong: String?
    @State private var drawing: Task<Void, Never>?
    @State private var grip: (Int, Int, PhotoEdit.Crop)?
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared

    init(photo: Photo, box: CGRect, saved: @escaping () -> Void) {
        self.photo = photo; self.box = box; self.saved = saved
        _size = State(initialValue: CGSize(width: max(1, photo.width), height: max(1, photo.height)))
    }

    private var whole: PhotoEdit.Size { PhotoEdit.Size(size.width, size.height) }
    /** Where everything lies: how large the photo is drawn, the middle of all of it, and the part that stays. */
    private func lay(_ g: GeometryProxy) -> Lay {
        let c = e.part, t = PhotoEdit.turned(whole, c.quarters), turned = CGSize(width: t.width, height: t.height)
        let v = tool == .crop && there ? PhotoEdit.Crop() : c
        let room = CGRect(x: 20, y: 62, width: g.size.width - 40, height: max(120, g.size.height - 382))
        let stays = CGSize(width: turned.width * c.width, height: turned.height * c.height), fit = Zoom(photo: stays, screen: box.size, scale: 1).fit
        let place = there ? room : CGRect(x: (g.size.width - fit.width) / 2, y: box.height / 2 - g.safeAreaInsets.top - fit.height / 2, width: fit.width, height: fit.height)
        let k = min(place.width / (v.width * turned.width), place.height / (v.height * turned.height))
        let left = place.midX - (v.x + v.width / 2) * turned.width * k, up = place.midY - (v.y + v.height / 2) * turned.height * k
        return (k, turned, CGPoint(x: left + turned.width * k / 2, y: up + turned.height * k / 2), CGRect(x: left + c.x * turned.width * k, y: up + c.y * turned.height * k, width: stays.width * k, height: stays.height * k))
    }

    var body: some View {
        GeometryReader { g in
            let l = lay(g), cropping = tool == .crop && there
            ZStack {
                Color.black.ignoresSafeArea().opacity(there ? 1 : 0)
                picture(l, cropping)
                if cropping { part(l) } else {
                    Color.clear.contentShape(.rect).onLongPressGesture(minimumDuration: 0.25, perform: {}, onPressingChanged: { comparing = $0 && !e.none }).accessibilityHidden(true)
                }
                VStack(spacing: 0) { top; Spacer(); tools; tabs }.opacity(there ? 1 : 0)
            }
        }
        .foregroundStyle(.white).environment(\.colorScheme, .dark).preferredColorScheme(nil).statusBarHidden()
        .task { await load() }
        .onChange(of: e) { was, now in if was.adjust != now.adjust || was.look != now.look { render() } }
        .onAppear { plain = m.pictures.atOnce(photo.id); withAnimation(Animation(.zoom)) { there = true } }
    }
    private typealias Lay = (k: CGFloat, turned: CGSize, middle: CGPoint, stays: CGRect)
    private func picture(_ l: Lay, _ cropping: Bool) -> some View {
        let mirror: CGFloat = e.part.mirror ? -1 : 1
        return ZStack {
            if let i = comparing ? plain : lit ?? plain {
                Image(uiImage: i).resizable().frame(width: size.width * l.k, height: size.height * l.k)
                    .rotationEffect(.degrees(Double(turns) * 90)).scaleEffect(x: mirror, y: 1).rotationEffect(.degrees(e.part.degrees))
                    .position(l.middle)
            }
            if e["vignette"] > 0, !comparing {
                RadialGradient(stops: shades(l.stays.size), center: .center, startRadius: 0, endRadius: hypot(l.stays.width, l.stays.height) / 2)
                    .frame(width: l.stays.width, height: l.stays.height).position(x: l.stays.midX, y: l.stays.midY)
            }
        }
        .mask {
            // What does not stay is darker while it is chosen, and otherwise not there. It reaches beyond the bars.
            ZStack {
                Rectangle().padding(-200).opacity(cropping ? 0.38 : 0)
                Rectangle().frame(width: l.stays.width, height: l.stays.height).position(x: l.stays.midX, y: l.stays.midY)
            }
        }
        .allowsHitTesting(false)
        .accessibilityElement().accessibilityLabel(Said.aloud(photo)).accessibilityIdentifier("editor.photo")
    }
    @ViewBuilder private func part(_ l: Lay) -> some View {
        ZStack {
            Handles().stroke(.white.opacity(0.45), lineWidth: 0.7)
            Rectangle().stroke(.white.opacity(0.9), lineWidth: 1)
            Corners().stroke(.white, style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round)).padding(-2)
        }
        .frame(width: l.stays.width, height: l.stays.height).position(x: l.stays.midX, y: l.stays.midY).allowsHitTesting(false).accessibilityHidden(true)
        Color.clear.contentShape(.rect).gesture(draws(l)).accessibilityElement().accessibilityLabel("The part that stays").accessibilityIdentifier("editor.part")
    }
    private func shades(_ s: CGSize) -> [Gradient.Stop] {
        (0 ... 16).map { i in let t = Double(i) / 16; return Gradient.Stop(color: .black.opacity(1 - PhotoEdit.vignette(PhotoEdit.Size(s.width, s.height), e["vignette"], u: 0.5 + t / 2, v: 0.5 + t / 2)), location: t) }
    }
    /** A corner, a side or all of it, whichever is under the finger. */
    private func draws(_ l: Lay) -> some Gesture {
        DragGesture(minimumDistance: 1).onChanged { d in
            if grip == nil {
                let p = d.startLocation, s = l.stays, near: CGFloat = 30
                guard s.insetBy(dx: -near, dy: -near).contains(p) else { return }
                grip = (abs(p.x - s.minX) < near ? -1 : abs(p.x - s.maxX) < near ? 1 : 0, abs(p.y - s.minY) < near ? -1 : abs(p.y - s.maxY) < near ? 1 : 0, e.part)
                Haptic.pick.play()
            }
            guard let (sx, sy, c) = grip else { return }
            let ratio = shape == nil ? nil : c.width * l.turned.width / (c.height * l.turned.height)
            choose(PhotoEdit.drawn(whole, c, sx, sy, d.translation.width / (l.turned.width * l.k), d.translation.height / (l.turned.height * l.k), ratio: ratio))
        }
        .onEnded { _ in grip = nil }
    }
    /** The largest part of what was chosen that the horizon leaves whole. */
    private func choose(_ c: PhotoEdit.Crop) { base = c; e.part = PhotoEdit.fit(whole, c) }

    private var top: some View {
        HStack {
            Button { leave() } label: { Text("Cancel").mona(16, 620, most: 24).frame(minHeight: 48).padding(.horizontal, 6) }.accessibilityIdentifier("editor.cancel")
            Spacer()
            if !first.none, !busy { Button { Task { await undo() } } label: { Text("Undo all").mona(16, 620, most: 24).frame(minHeight: 48).padding(.horizontal, 6) } }
            Spacer()
            if busy { ProgressView().tint(.white).frame(width: 48, height: 48) } else {
                Button { Task { await save() } } label: { Text("Done").mona(16, 700, most: 24).foregroundStyle(Color.onPetrol).padding(.horizontal, 18).frame(minHeight: 40).background(Color.petrol, in: .capsule) }.disabled(input == nil || e == first).opacity(input == nil || e == first ? 0.45 : 1).accessibilityIdentifier("editor.done")
            }
        }
        .padding(.horizontal, 14).padding(.top, 2)
    }
    private var tools: some View {
        VStack(spacing: 10) {
            if let wrong { Text(wrong).mona(15).multilineTextAlignment(.center) } else if first.newer { Text("This was edited with a newer PixelRoll. Some of it is not shown here, and it stays.").mona(14).multilineTextAlignment(.center).padding(.horizontal, 24) }
            switch tool {
            case .adjust:
                ScrollViewReader { row in ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        knob("Auto", .auto, on: false, 0, id: "editor.auto") { auto() }
                        ForEach(all ? PhotoEdit.sliders : everyDay, id: \.self) { d in
                            let (name, sign) = sliders[d]!
                            knob(name, sign, on: dial == d, e[d] / 100, id: "dial.\(name)") { if dial != d { Haptic.choose.play(); dial = d } }
                            // Twice on the same one sets it back. By when the fingers came, not by when a busy phone got to it.
                            .simultaneousGesture(TapGesture(count: 2).onEnded { if e[d] != 0 { e[d] = 0; Haptic.zero.play() } })
                            .id(d)
                        }
                        if !all { knob("More", .more, on: false, 0, id: "editor.more") { Haptic.choose.play(); withAnimation(Animation(.menus)) { all = true } } }
                    }
                    .padding(.horizontal, 18).padding(.vertical, 2)
                }
                // More of them come in between: the one that is being turned stays in sight. Its new place is known only once they are laid out.
                .onChange(of: all) { Task { try? await Task.sleep(for: .milliseconds(60)); withAnimation(Animation(.menus)) { row.scrollTo(dial, anchor: .center) } } } }
                let name = sliders[dial]!.0
                Text("\(name) \(signed(e[dial]))").mona(15, 620, most: 24).monospacedDigit()
                Ruler(value: Binding(get: { e[dial] }, set: { e[dial] = $0 }), most: 100, step: 5, least: PhotoEdit.limits[dial]?.lowerBound, spread: 5, label: name).id(dial)
            case .looks:
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(looks, id: \.1) { l, name in
                            let on = e.look?.name == l
                            Button { Haptic.choose.play(); e.look = l.map { PhotoEdit.Look($0) } } label: {
                                VStack(spacing: 5) {
                                    ZStack { Color.white.opacity(0.1); if let i = tiny[l ?? ""] { Image(uiImage: i).resizable().scaledToFill().allowsHitTesting(false).accessibilityHidden(true) } }.frame(width: 70, height: 78).clipShape(.rect(cornerRadius: 14)).contentShape(.rect).overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(on ? Color.petrol : .clear, lineWidth: 3))
                                    Text(name).mona(13, 600, most: 18).foregroundStyle(on ? Color.petrol : .white)
                                }
                            }
                            .buttonStyle(Press()).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("look.\(name)")
                        }
                    }
                    .padding(.horizontal, 18)
                }
                if let l = e.look, PhotoEdit.looks[l.name] != nil {
                    Text("Strength \(Int(l.strength.rounded()))").mona(15, 620, most: 24).monospacedDigit()
                    Ruler(value: Binding(get: { e.look?.strength ?? 0 }, set: { e.look?.strength = $0 }), most: 100, step: 5, least: 0, spread: 5, label: "Strength").id(l.name)
                } else { Color.clear.frame(height: 76) }
            case .crop:
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        knob("Rotate", .turn, on: false, 0, id: "crop.Rotate") { Haptic.choose.play(); withAnimation(Animation(.pages)) { turns += e.part.mirror ? -1 : 1; base = base.right; e.part = e.part.right } }
                        knob("Flip", .flip, on: false, 0, id: "crop.Flip") { Haptic.choose.play(); withAnimation(Animation(.pages)) { base = base.flipped; e.part = e.part.flipped } }
                        ForEach(shapes, id: \.1) { r, name in
                            Button {
                                Haptic.choose.play()
                                withAnimation(Animation(.pages)) { shape = r; if let r { let c = e.part; var to = PhotoEdit.shape(of: whole, ratio: r, degrees: 0, quarters: c.quarters, mirror: c.mirror); to.degrees = c.degrees; choose(to) } }
                            } label: { Text(name).mona(15, 620, most: 20).padding(.horizontal, 14).frame(minHeight: 44).foregroundStyle(shape == r ? Color.onPetrol : .white).background(shape == r ? Color.petrol : .white.opacity(0.12), in: .capsule) }
                                .accessibilityAddTraits(shape == r ? .isSelected : []).accessibilityIdentifier("crop.\(name)")
                        }
                    }
                    .padding(.horizontal, 18).padding(.vertical, 2)
                }
                Text("\(Int(e.part.degrees.rounded()))°").mona(15, 620, most: 24).monospacedDigit()
                Ruler(value: Binding(get: { e.part.degrees }, set: { var c = base; c.degrees = $0; choose(c) }), most: PhotoEdit.mostDegrees, step: 1, spread: 14, label: "Straighten")
            }
        }
        .frame(height: 226)
    }
    private func knob(_ name: String, _ sign: Sign, on: Bool, _ much: Double, id: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            ZStack { Circle().stroke(.white.opacity(0.22), lineWidth: 2.5); Circle().trim(from: 0, to: abs(much)).stroke(Color.petrol, style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90)).scaleEffect(x: much < 0 ? -1 : 1); Icon(sign, 22) }
                .foregroundStyle(on ? Color.petrol : .white).frame(width: 50, height: 50).contentShape(.circle)
        }
        .accessibilityLabel(name).accessibilityValue(much == 0 ? "" : signed(much * 100)).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier(id)
    }
    private var tabs: some View {
        HStack {
            ForEach([(Tool.adjust, "Adjust", Sign.edit), (.looks, "Looks", .looks), (.crop, "Crop", .crop)], id: \.1) { t, name, s in
                Button { withAnimation(Animation(.zoom)) { tool = t } } label: { VStack(spacing: 3) { Icon(s, 22); Text(name).mona(13, 620, most: 18) }.foregroundStyle(tool == t ? Color.petrol : .white).frame(maxWidth: .infinity, minHeight: 52) }.accessibilityAddTraits(tool == t ? .isSelected : []).accessibilityIdentifier("tool.\(name)")
            }
        }
        .padding(.bottom, 4)
    }
    private func signed(_ v: Double) -> String { let n = Int(v.rounded()); return n > 0 ? "+\(n)" : "\(n)" }

    private func auto() {
        guard let i = tiny[""]?.cgImage else { return }
        for (s, v) in PhotoEdit.auto(Develop.lights(i)) { e[s] = v; if !everyDay.contains(s) { all = true } }
        Haptic.done.play()
    }

    private func load() async {
        guard let id = photo.localId, let a = m.pictures.asset(id), let i = await Darkroom.input(a) else { wrong = "Full size comes when you're connected"; return }
        guard let url = i.fullSizeImageURL else { return }
        // A smaller one to work on; the full size is made when it is done.
        let small = await Task.detached { () -> CIImage? in
            let o: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1400]
            return CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, o as CFDictionary) }.map { CIImage(cgImage: $0) }
        }.value
        guard let small else { return }
        var theirs: PhotoEdit?
        if photo.there != nil {
            // Done on another phone or on the web: it goes on from there.
            theirs = await m.edits(of: [photo])[photo.id].flatMap { PhotoEdit.read($0, size: PhotoEdit.Size(small.extent.width, small.extent.height)) }
            if theirs == nil { wrong = "This needs a connection"; return }
        }
        // The first photo in the place of the edited one, and with the same edit: it looks as it did.
        let was = theirs ?? Darkroom.had(i, small.extent.size), now = Darkroom.draw(Develop.tones(small, was, in: Develop.space(small)))
        plain = Darkroom.draw(small)
        lit = now ?? plain
        size = small.extent.size
        first = was; e = was
        base = was.part
        turns = was.part.quarters
        shape = was.crop == nil ? 0 : nil
        all = was.adjust.keys.contains { !everyDay.contains($0) }
        source = small
        input = i
        let k = 240 / max(small.extent.width, small.extent.height), less = small.transformed(by: CGAffineTransform(scaleX: k, y: k))
        for (l, _) in looks { var x = PhotoEdit(); x.look = l.map { PhotoEdit.Look($0) }; tiny[l ?? ""] = Darkroom.draw(Develop.tones(less, x, in: Develop.space(small))) }
    }
    /** One at a time, and always the newest. */
    private func render() {
        guard let s = source else { return }
        drawing?.cancel()
        let now = e
        drawing = Task {
            let i = await Task.detached(priority: .userInitiated) { Darkroom.draw(Develop.tones(s, now, in: Develop.space(s))) }.value
            if !Task.isCancelled, let i { lit = i }
        }
    }
    private func leave() { withAnimation(Animation(.zoom)) { there = false; if e != first { e = first; turns = first.part.quarters } } completion: { var t = Transaction(); t.disablesAnimations = true; withTransaction(t) { dismiss() } } }
    private func save() async {
        guard let i = input, let id = photo.localId, let a = m.pictures.asset(id) else { return }
        busy = true; wrong = nil
        defer { busy = false }
        do {
            let e = e
            var whole = true
            if e.none { if a.hasAdjustments { try await Darkroom.undo(a) } } else { whole = try await Task.detached { try await Darkroom.save(e, i, a) }.value }
            first = e
            m.store.edited(id, e.none ? nil : e.data)
            Haptic.done.play()
            saved()
            m.keepEdits()
            leave()
            m.say(whole ? "Saved. The first photo stays" : "Saved, without its extra brightness on a bright screen. The first photo stays")
        } catch { wrong = (error as? PHPhotosError)?.code == .userCancelled ? nil : Model.words(error) }
    }
    private func undo() async {
        guard let id = photo.localId, let a = m.pictures.asset(id) else { return }
        busy = true
        defer { busy = false }
        do { if a.hasAdjustments { try await Darkroom.undo(a) }; m.store.edited(id, nil); m.keepEdits(); first = PhotoEdit(); withAnimation(Animation(.pages)) { e = PhotoEdit(); base = PhotoEdit.Crop(); turns = 0 }; Haptic.undo.play(); saved(); leave(); m.say("The first photo is back") } catch { if (error as? PHPhotosError)?.code != .userCancelled { wrong = Model.words(error) } }
    }
}
/** In thirds. */
private struct Handles: Shape {
    func path(in r: CGRect) -> Path { Path { p in for n in 1 ... 2 { let x = r.width * CGFloat(n) / 3, y = r.height * CGFloat(n) / 3; p.move(to: CGPoint(x: x, y: 0)); p.addLine(to: CGPoint(x: x, y: r.height)); p.move(to: CGPoint(x: 0, y: y)); p.addLine(to: CGPoint(x: r.width, y: y)) } } }
}
/** Something to take hold of at each corner. */
private struct Corners: Shape {
    func path(in r: CGRect) -> Path {
        let l = min(22, r.width / 3, r.height / 3)
        return Path { p in
            for (x, y, sx, sy) in [(r.minX, r.minY, 1.0, 1.0), (r.maxX, r.minY, -1, 1), (r.minX, r.maxY, 1, -1), (r.maxX, r.maxY, -1, -1)] {
                p.move(to: CGPoint(x: x + sx * l, y: y)); p.addLine(to: CGPoint(x: x, y: y)); p.addLine(to: CGPoint(x: x, y: y + sy * l))
            }
        }
    }
}

/** A ruler that runs under a pointer, and rests at zero. */
struct Ruler: View {
    @Binding var value: Double
    let most: Double, step: Double
    /** Where it begins; as far below zero as it goes above when nothing is said. */
    var least: Double?
    /** Points for one. */
    let spread: CGFloat
    let label: String
    @State private var from: Double?
    private var low: Double { least ?? -most }
    var body: some View {
        Canvas { c, s in
            for i in Int(low / step) ... Int(most / step) {
                let v = Double(i) * step, x = s.width / 2 + CGFloat(v - value) * spread
                if x < 0 || x > s.width { continue }
                let h: CGFloat = i == 0 ? 26 : i % 5 == 0 ? 20 : 12
                c.fill(Path(roundedRect: CGRect(x: x - 1, y: s.height / 2 - h / 2, width: 2, height: h), cornerRadius: 1), with: .color(.white.opacity((i == 0 ? 1 : i % 5 == 0 ? 0.7 : 0.38) * (1 - 0.8 * abs(x - s.width / 2) / (s.width / 2)))))
            }
            c.fill(Path(roundedRect: CGRect(x: s.width / 2 - 1.5, y: s.height / 2 - 19, width: 3, height: 38), cornerRadius: 1.5), with: .color(.petrol))
        }
        .frame(height: 48).contentShape(.rect)
        .gesture(DragGesture(minimumDistance: 2).onChanged { d in
            let f = from ?? value
            if from == nil { from = value; Haptic.ready() }
            var v = f - Double(d.translation.width / spread)
            if abs(v) < step * 0.5 { v = 0 }
            v = clamp(v, low, most)
            let a = Int((value / step).rounded()), b = Int((v / step).rounded())
            if a != b { (b == 0 ? Haptic.zero : .dial).play() }
            value = v
        }.onEnded { _ in from = nil; value = value.rounded() })
        .accessibilityElement().accessibilityLabel(label).accessibilityValue("\(Int(value.rounded()))")
        .accessibilityAdjustableAction { value = clamp(value + ($0 == .increment ? step : -step), low, most) }
        .accessibilityIdentifier("ruler")
    }
}
