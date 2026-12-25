import CoreImage
import CoreImage.CIFilterBuiltins
import Engine
import Photos
import SwiftUI

/** Does to a picture what somebody chose. The first photo is never touched. */
enum Darkroom {
    static let context = CIContext(options: [.cacheIntermediates: false])

    static func light(_ i: CIImage, _ e: Edit) -> CIImage {
        var o = i
        switch e.look {
        case .original: break
        case .clear: o = controls(o, light: 0.02, contrast: 1.08, colour: 1.18)
        case .petrol: o = tint(controls(o, light: 0, contrast: 1.06, colour: 0.78), -700)
        case .late: o = tint(controls(o, light: 0.015, contrast: 1.02, colour: 1.18), 900)
        case .soft: o = controls(o, light: 0.04, contrast: 0.88, colour: 0.85)
        case .grey: o = controls(o, light: 0, contrast: 1.12, colour: 0)
        }
        if e.light != 0 { let f = CIFilter.exposureAdjust(); f.inputImage = o; f.ev = Float(e.light / 70); o = f.outputImage ?? o }
        if e.contrast != 0 || e.colour != 0 { o = controls(o, light: 0, contrast: 1 + e.contrast / 260, colour: 1 + e.colour / 100) }
        if e.warmth != 0 { o = tint(o, e.warmth * 18) }
        return o
    }
    private static func controls(_ i: CIImage, light: Double, contrast: Double, colour: Double) -> CIImage { let f = CIFilter.colorControls(); f.inputImage = i; f.brightness = Float(light); f.contrast = Float(contrast); f.saturation = Float(colour); return f.outputImage ?? i }
    /** Warmer, or cooler below zero. */
    private static func tint(_ i: CIImage, _ by: Double) -> CIImage { let f = CIFilter.temperatureAndTint(); f.inputImage = i; f.neutral = CIVector(x: 6500 + by, y: 0); f.targetNeutral = CIVector(x: 6500, y: 0); return f.outputImage ?? i }

    /** Light and colour, then the horizon and the shape. */
    static func all(_ i: CIImage, _ e: Edit) -> CIImage {
        let p = i.extent.size, f = e.frame(p), lit = light(i, e)
        if e.turn == 0 && e.ratio == 0 { return lit.cropped(to: i.extent) }
        let mid = CGPoint(x: i.extent.midX, y: i.extent.midY)
        // Core Image counts upwards, so the turn is the other way round.
        let t = CGAffineTransform(translationX: -mid.x, y: -mid.y).concatenating(CGAffineTransform(rotationAngle: -e.turn * .pi / 180)).concatenating(CGAffineTransform(scaleX: f.scale, y: f.scale)).concatenating(CGAffineTransform(translationX: f.size.width / 2, y: f.size.height / 2))
        return lit.transformed(by: t).cropped(to: CGRect(origin: .zero, size: f.size).integral)
    }
    static func draw(_ i: CIImage) -> UIImage? { context.createCGImage(i, from: i.extent).map { UIImage(cgImage: $0) } }

    static func options() -> PHContentEditingInputRequestOptions {
        let o = PHContentEditingInputRequestOptions()
        o.isNetworkAccessAllowed = true
        // With this answer the phone gives the first photo, not the edited one.
        o.canHandleAdjustmentData = { $0.formatIdentifier == Edit.format }
        return o
    }
    static func input(_ a: PHAsset) async -> PHContentEditingInput? { await withCheckedContinuation { c in _ = a.requestContentEditingInput(with: options()) { i, _ in c.resume(returning: i) } } }
    static func had(_ i: PHContentEditingInput) -> Edit { i.adjustmentData.flatMap { $0.formatIdentifier == Edit.format ? try? JSONDecoder().decode(Edit.self, from: $0.data) : nil } ?? Edit() }

    static func save(_ e: Edit, _ input: PHContentEditingInput, _ a: PHAsset) async throws {
        guard let url = input.fullSizeImageURL, let i = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else { throw NoNetwork() }
        let out = PHContentEditingOutput(contentEditingInput: input)
        out.adjustmentData = PHAdjustmentData(formatIdentifier: Edit.format, formatVersion: "1", data: try JSONEncoder().encode(e))
        let done = all(i, e)
        try context.writeJPEGRepresentation(of: done, to: out.renderedContentURL, colorSpace: done.colorSpace ?? CGColorSpace(name: CGColorSpace.displayP3)!, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.93])
        try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest(for: a).contentEditingOutput = out }
    }
    static func undo(_ a: PHAsset) async throws { try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest(for: a).revertAssetContentToOriginal() } }
}

/** Light, looks and crop. The photo comes from where it was in the viewer, and goes back there. */
struct Editor: View {
    let photo: Photo
    /** The screen the photo was fitted to. */
    let box: CGRect
    let saved: () -> Void
    enum Tool: CaseIterable { case adjust, looks, crop }
    enum Dial: CaseIterable { case light, contrast, colour, warmth
        var name: String { switch self { case .light: "Light"; case .contrast: "Contrast"; case .colour: "Colour"; case .warmth: "Warmth" } }
        var sign: Sign { switch self { case .light: .sun; case .contrast: .half; case .colour: .drop; case .warmth: .warm } }
        var key: WritableKeyPath<Edit, Double> { switch self { case .light: \.light; case .contrast: \.contrast; case .colour: \.colour; case .warmth: \.warmth } }
    }
    @State private var there = false
    @State private var tool = Tool.adjust
    @State private var dial = Dial.light
    @State private var e = Edit()
    @State private var first = Edit()
    @State private var source: CIImage?
    @State private var lit: UIImage?
    @State private var plain: UIImage?
    @State private var looks = [Edit.Look: UIImage]()
    @State private var input: PHContentEditingInput?
    @State private var comparing = false
    @State private var busy = false
    @State private var wrong: String?
    @State private var drawing: Task<Void, Never>?
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared

    var body: some View {
        GeometryReader { g in
            let room = CGSize(width: g.size.width - 40, height: max(120, g.size.height - 330)), size = CGSize(width: photo.width, height: photo.height)
            let f = e.frame(size), k = min(room.width / f.size.width, room.height / f.size.height), z = Zoom(photo: size, screen: box.size, scale: 1).fit
            ZStack {
                Color.black.ignoresSafeArea().opacity(there ? 1 : 0)
                // The frame stands still and the turned photo behind it is large enough to fill it.
                Color.clear.overlay {
                    if let i = comparing ? plain : lit ?? plain { Image(uiImage: i).resizable().frame(width: size.width * k * f.scale, height: size.height * k * f.scale).rotationEffect(.degrees(e.turn)) }
                }
                .overlay { if tool == .crop && there { Thirds().stroke(.white.opacity(0.45), lineWidth: 0.7); Rectangle().stroke(.white.opacity(0.9), lineWidth: 1) } }
                .frame(width: there ? f.size.width * k : z.width, height: there ? f.size.height * k : z.height).clipped()
                .position(x: g.size.width / 2, y: there ? 62 + room.height / 2 : box.height / 2 - g.safeAreaInsets.top)
                .onLongPressGesture(minimumDuration: 0.25, perform: {}, onPressingChanged: { comparing = $0 && e != Edit() })
                .accessibilityElement().accessibilityLabel(Said.aloud(photo)).accessibilityIdentifier("editor.photo")
                VStack(spacing: 0) { top; Spacer(); tools; tabs }.opacity(there ? 1 : 0)
            }
        }
        .foregroundStyle(.white).environment(\.colorScheme, .dark).preferredColorScheme(nil).statusBarHidden()
        .task { await load() }
        .onChange(of: e) { _, _ in render() }
        .onAppear { plain = m.pictures.atOnce(photo.id); withAnimation(Animation(.zoom)) { there = true } }
    }

    private var top: some View {
        HStack {
            Button { leave() } label: { Text("Cancel").mona(16, 620, most: 24).frame(minHeight: 48).padding(.horizontal, 6) }.accessibilityIdentifier("editor.cancel")
            Spacer()
            if first != Edit(), !busy { Button { Task { await undo() } } label: { Text("Undo all").mona(16, 620, most: 24).frame(minHeight: 48).padding(.horizontal, 6) } }
            Spacer()
            if busy { ProgressView().tint(.white).frame(width: 48, height: 48) } else {
                Button { Task { await save() } } label: { Text("Done").mona(16, 700, most: 24).foregroundStyle(Color.onPetrol).padding(.horizontal, 18).frame(minHeight: 40).background(Color.petrol, in: .capsule) }.disabled(input == nil || e == first).opacity(input == nil || e == first ? 0.45 : 1).accessibilityIdentifier("editor.done")
            }
        }
        .padding(.horizontal, 14).padding(.top, 2)
    }
    private var tools: some View {
        VStack(spacing: 12) {
            if let wrong { Text(wrong).mona(15).multilineTextAlignment(.center) }
            switch tool {
            case .adjust:
                HStack(spacing: 14) {
                    ForEach(Dial.allCases, id: \.self) { d in
                        Button { dial = d } label: {
                            ZStack { Circle().stroke(.white.opacity(0.22), lineWidth: 2.5); Circle().trim(from: 0, to: abs(e[keyPath: d.key]) / 100).stroke(Color.petrol, style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90)).scaleEffect(x: e[keyPath: d.key] < 0 ? -1 : 1); Icon(d.sign, 22) }
                                .foregroundStyle(dial == d ? Color.petrol : .white).frame(width: 52, height: 52)
                        }
                        .accessibilityLabel(d.name).accessibilityAddTraits(dial == d ? .isSelected : []).accessibilityIdentifier("dial.\(d.name)")
                    }
                }
                Text("\(dial.name) \(signed(e[keyPath: dial.key]))").mona(15, 620, most: 24).monospacedDigit()
                Ruler(value: Binding(get: { e[keyPath: dial.key] }, set: { e[keyPath: dial.key] = $0 }), most: 100, step: 5, spread: 5, label: dial.name).id(dial)
            case .looks:
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(Edit.Look.allCases, id: \.self) { l in
                            Button { Haptic.choose.play(); e.look = l } label: {
                                VStack(spacing: 6) {
                                    ZStack { Color.white.opacity(0.1); if let i = looks[l] { Image(uiImage: i).resizable().scaledToFill().allowsHitTesting(false).accessibilityHidden(true) } }.frame(width: 78, height: 96).clipShape(.rect(cornerRadius: 14)).contentShape(.rect).overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(e.look == l ? Color.petrol : .clear, lineWidth: 3))
                                    Text(l.rawValue).mona(13, 600, most: 18).foregroundStyle(e.look == l ? Color.petrol : .white)
                                }
                            }
                            .buttonStyle(Press()).accessibilityAddTraits(e.look == l ? .isSelected : []).accessibilityIdentifier("look.\(l.rawValue)")
                        }
                    }
                    .padding(.horizontal, 18)
                }
            case .crop:
                HStack(spacing: 8) {
                    ForEach([(0.0, "Original"), (1, "Square"), (4.0 / 3, "4:3"), (16.0 / 9, "16:9")], id: \.1) { r, t in
                        Button { Haptic.choose.play(); withAnimation(Animation(.pages)) { e.ratio = r } } label: { Text(t).mona(15, 620, most: 20).padding(.horizontal, 14).frame(minHeight: 44).foregroundStyle(e.ratio == r ? Color.onPetrol : .white).background(e.ratio == r ? Color.petrol : .white.opacity(0.12), in: .capsule) }
                            .accessibilityAddTraits(e.ratio == r ? .isSelected : []).accessibilityIdentifier("crop.\(t)")
                    }
                }
                Text("\(Int(e.turn.rounded()))°").mona(15, 620, most: 24).monospacedDigit()
                Ruler(value: $e.turn, most: 30, step: 1, spread: 14, label: "Horizon")
            }
        }
        .frame(height: 176)
    }
    private var tabs: some View {
        HStack {
            ForEach([(Tool.adjust, "Adjust", Sign.edit), (.looks, "Looks", .looks), (.crop, "Crop", .crop)], id: \.1) { t, name, s in
                Button { withAnimation(Animation(.menus)) { tool = t } } label: { VStack(spacing: 3) { Icon(s, 22); Text(name).mona(13, 620, most: 18) }.foregroundStyle(tool == t ? Color.petrol : .white).frame(maxWidth: .infinity, minHeight: 52) }.accessibilityAddTraits(tool == t ? .isSelected : []).accessibilityIdentifier("tool.\(name)")
            }
        }
        .padding(.bottom, 4)
    }
    private func signed(_ v: Double) -> String { let n = Int(v.rounded()); return n > 0 ? "+\(n)" : "\(n)" }

    private func load() async {
        guard let id = photo.localId, let a = m.pictures.asset(id), let i = await Darkroom.input(a) else { wrong = "Full size comes when you're connected"; return }
        input = i
        let was = Darkroom.had(i)
        guard let url = i.fullSizeImageURL else { return }
        // A smaller one to work on; the full size is made when it is done.
        let small = await Task.detached { () -> CIImage? in
            let o: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1400]
            return CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, o as CFDictionary) }.map { CIImage(cgImage: $0) }
        }.value
        source = small
        if let small {
            plain = Darkroom.draw(small)
            let k = 240 / max(small.extent.width, small.extent.height), tiny = small.transformed(by: CGAffineTransform(scaleX: k, y: k))
            for l in Edit.Look.allCases { var x = Edit(); x.look = l; looks[l] = Darkroom.draw(Darkroom.light(tiny, x).cropped(to: tiny.extent)) }
        }
        first = was
        if was != e { withAnimation(Animation(.pages)) { e = was } } else { render() }
    }
    /** One at a time, and always the newest. */
    private func render() {
        guard let s = source else { return }
        drawing?.cancel()
        let now = e
        drawing = Task {
            let i = await Task.detached(priority: .userInitiated) { Darkroom.draw(Darkroom.light(s, now).cropped(to: s.extent)) }.value
            if !Task.isCancelled, let i { lit = i }
        }
    }
    private func leave() { withAnimation(Animation(.zoom)) { there = false; if e != first { e = first } } completion: { var t = Transaction(); t.disablesAnimations = true; withTransaction(t) { dismiss() } } }
    private func save() async {
        guard let i = input, let id = photo.localId, let a = m.pictures.asset(id) else { return }
        busy = true; wrong = nil
        defer { busy = false }
        do {
            let e = e
            if e.none { try await Darkroom.undo(a) } else { try await Task.detached { try await Darkroom.save(e, i, a) }.value }
            first = e
            Haptic.done.play()
            saved()
            leave()
            m.say("Saved. The first photo stays")
        } catch { wrong = (error as? PHPhotosError)?.code == .userCancelled ? nil : Model.words(error) }
    }
    private func undo() async {
        guard let id = photo.localId, let a = m.pictures.asset(id) else { return }
        busy = true
        defer { busy = false }
        do { try await Darkroom.undo(a); first = Edit(); e = Edit(); Haptic.undo.play(); saved(); leave(); m.say("The first photo is back") } catch { if (error as? PHPhotosError)?.code != .userCancelled { wrong = Model.words(error) } }
    }
}
private struct Thirds: Shape {
    func path(in r: CGRect) -> Path { Path { p in for n in 1 ... 2 { let x = r.width * CGFloat(n) / 3, y = r.height * CGFloat(n) / 3; p.move(to: CGPoint(x: x, y: 0)); p.addLine(to: CGPoint(x: x, y: r.height)); p.move(to: CGPoint(x: 0, y: y)); p.addLine(to: CGPoint(x: r.width, y: y)) } } }
}

/** A ruler that runs under a pointer, and rests at zero. */
struct Ruler: View {
    @Binding var value: Double
    let most: Double, step: Double
    /** Points for one. */
    let spread: CGFloat
    let label: String
    @State private var from: Double?
    var body: some View {
        Canvas { c, s in
            let n = Int(most / step)
            for i in -n ... n {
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
            v = clamp(v, -most, most)
            let a = Int((value / step).rounded()), b = Int((v / step).rounded())
            if a != b { (b == 0 ? Haptic.zero : .dial).play() }
            value = v
        }.onEnded { _ in from = nil; value = value.rounded() })
        .accessibilityElement().accessibilityLabel(label).accessibilityValue("\(Int(value.rounded()))")
        .accessibilityAdjustableAction { value = clamp(value + ($0 == .increment ? step : -step), -most, most) }
        .accessibilityIdentifier("ruler")
    }
}
