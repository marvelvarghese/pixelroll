// Draws a library to test with, so that no picture has to be kept in the repository:
//   swift scripts/library.swift <folder> [how many] [small]
// `small`: many little ones, a day apart from ten years ago on, to fill a wall with.
// Landscapes of different places, days and cameras, some of them upright, some
// from this very day in the years before, and three short videos.
import AVFoundation
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct Rand { var s: UInt64; mutating func next() -> Double { s = s &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407; return Double(s >> 33) / Double(1 << 31) }; mutating func of(_ a: Double, _ b: Double) -> Double { a + (b - a) * next() } }
let out = URL(fileURLWithPath: CommandLine.arguments[1]), many = CommandLine.arguments.count > 2 ? Int(CommandLine.arguments[2])! : 74, small = CommandLine.arguments.count > 3
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
func hue(_ h: Double, _ s: Double, _ b: Double, _ a: Double = 1) -> CGColor {
    let i = (h - floor(h)) * 6, f = i - floor(i), p = b * (1 - s), q = b * (1 - s * f), t = b * (1 - s * (1 - f))
    let c = [(b, t, p), (q, b, p), (p, b, t), (p, q, b), (t, p, b), (b, p, q)][Int(i) % 6]
    return CGColor(colorSpace: rgb, components: [c.0, c.1, c.2, a])!
}
enum Kind: Int { case sea, hills, town, snow, night, field }

func draw(_ c: CGContext, _ w: Double, _ h: Double, _ kind: Kind, _ r0: Rand, move: Double = 0) {
    var r = r0
    let sky: (Double, Double) = [(0.56, 0.08), (0.58, 0.12), (0.09, 0.95), (0.6, 0.55), (0.72, 0.8), (0.55, 0.13)][kind.rawValue]
    let dark = kind == .night
    let g = CGGradient(colorsSpace: rgb, colors: [hue(sky.0 + r.of(-0.02, 0.02), dark ? 0.8 : 0.55, dark ? 0.16 : 0.86), hue(sky.1, dark ? 0.6 : 0.3, dark ? 0.35 : 0.98)] as CFArray, locations: [0, 1])!
    c.drawLinearGradient(g, start: CGPoint(x: 0, y: h), end: CGPoint(x: 0, y: h * 0.4), options: [.drawsAfterEndLocation])
    let sun = CGPoint(x: w * r.of(0.2, 0.8), y: h * r.of(0.62, 0.85)), sr = min(w, h) * r.of(0.04, 0.08)
    c.setShadow(offset: .zero, blur: sr * 1.6, color: hue(0.12, 0.4, 1, 0.9))
    c.setFillColor(dark ? hue(0.14, 0.1, 0.96) : hue(0.13, 0.35, 1)); c.fillEllipse(in: CGRect(x: sun.x - sr, y: sun.y - sr, width: 2 * sr, height: 2 * sr))
    c.setShadow(offset: .zero, blur: 0, color: nil)
    if !dark { for _ in 0 ..< 3 { let x = w * r.of(-0.1, 0.9) + move * w * 0.2, y = h * r.of(0.68, 0.92); c.setFillColor(hue(0, 0, 1, 0.65)); for k in 0 ..< 5 { let s = min(w, h) * r.of(0.04, 0.08); c.fillEllipse(in: CGRect(x: x + Double(k) * s * 0.9, y: y - s * 0.4, width: s * 1.8, height: s)) } } }
    func ridge(_ base: Double, _ rough: Double, _ col: CGColor) {
        let a = r.of(0, 6), b = r.of(0, 6), f = r.of(1.2, 2.6), p = CGMutablePath(); p.move(to: .zero)
        for x in stride(from: 0.0, through: w, by: 4) { let t = x / w; p.addLine(to: CGPoint(x: x, y: h * (base + rough * (sin(t * 6.28 * f + a) * 0.6 + sin(t * 6.28 * f * 2.3 + b) * 0.3)))) }
        p.addLine(to: CGPoint(x: w, y: 0)); p.closeSubpath(); c.addPath(p); c.setFillColor(col); c.fillPath()
    }
    func house(_ x: Double, _ y: Double, _ s: Double, _ col: CGColor, _ roof: CGColor) {
        c.setFillColor(col); c.fill(CGRect(x: x, y: y, width: s, height: s * 0.8)); c.setFillColor(roof); c.move(to: CGPoint(x: x - s * 0.12, y: y + s * 0.8)); c.addLine(to: CGPoint(x: x + s / 2, y: y + s * 1.35)); c.addLine(to: CGPoint(x: x + s * 1.12, y: y + s * 0.8)); c.fillPath()
        c.setFillColor(hue(0.13, 0.6, 1, 0.9)); c.fill(CGRect(x: x + s * 0.18, y: y + s * 0.3, width: s * 0.2, height: s * 0.24)); c.fill(CGRect(x: x + s * 0.6, y: y + s * 0.3, width: s * 0.2, height: s * 0.24))
    }
    func tree(_ x: Double, _ y: Double, _ s: Double, _ col: CGColor) { c.setFillColor(hue(0.07, 0.5, 0.3)); c.fill(CGRect(x: x - s * 0.05, y: y, width: s * 0.1, height: s * 0.4)); c.setFillColor(col); for k in 0 ..< 3 { let q = Double(k); c.move(to: CGPoint(x: x - s * (0.34 - q * 0.08), y: y + s * (0.28 + q * 0.26))); c.addLine(to: CGPoint(x: x, y: y + s * (0.8 + q * 0.26))); c.addLine(to: CGPoint(x: x + s * (0.34 - q * 0.08), y: y + s * (0.28 + q * 0.26))); c.fillPath() } }
    switch kind {
    case .sea:
        ridge(0.44, 0.03, hue(0.55, 0.3, 0.6))
        c.setFillColor(hue(0.52 + r.of(-0.03, 0.03), 0.6, 0.62)); c.fill(CGRect(x: 0, y: 0, width: w, height: h * 0.42))
        for _ in 0 ..< 40 { c.setFillColor(hue(0.5, 0.2, 1, 0.25)); c.fill(CGRect(x: w * r.of(0, 1) + move * 40, y: h * r.of(0.14, 0.41), width: w * r.of(0.03, 0.14), height: h * 0.004)) }
        let x = w * (r.of(0.2, 0.6) + move * 0.25), s = w * 0.16; c.setFillColor(hue(r.next(), 0.7, 0.75)); c.move(to: CGPoint(x: x, y: h * 0.3)); c.addLine(to: CGPoint(x: x + s, y: h * 0.3)); c.addLine(to: CGPoint(x: x + s * 0.8, y: h * 0.25)); c.addLine(to: CGPoint(x: x + s * 0.2, y: h * 0.25)); c.fillPath(); c.setFillColor(hue(0, 0, 0.98)); c.move(to: CGPoint(x: x + s * 0.5, y: h * 0.31)); c.addLine(to: CGPoint(x: x + s * 0.5, y: h * 0.52)); c.addLine(to: CGPoint(x: x + s * 0.95, y: h * 0.32)); c.fillPath()
        ridge(0.09, 0.03, hue(0.11, 0.35, 0.88))
    case .hills:
        ridge(0.5, 0.09, hue(0.45, 0.25, 0.62)); ridge(0.38, 0.07, hue(0.35, 0.4, 0.55)); ridge(0.24, 0.05, hue(0.28, 0.55, 0.5))
        for _ in 0 ..< 9 { tree(w * r.of(0, 1), h * r.of(0.02, 0.2), h * r.of(0.12, 0.2), hue(0.33 + r.of(-0.03, 0.05), 0.6, r.of(0.3, 0.45))) }
    case .town:
        ridge(0.4, 0.05, hue(0.03, 0.35, 0.55)); ridge(0.22, 0.02, hue(0.08, 0.4, 0.42))
        for k in 0 ..< 7 { house(w * (Double(k) * 0.15 - 0.03), h * r.of(0.1, 0.24), w * r.of(0.1, 0.15), hue(r.of(0, 0.14), 0.4, 0.86), hue(r.of(0.98, 1.05), 0.6, 0.5)) }
        c.setFillColor(hue(0.6, 0.15, 0.35)); c.fill(CGRect(x: 0, y: 0, width: w, height: h * 0.09))
    case .snow:
        ridge(0.55, 0.14, hue(0.6, 0.16, 0.78)); ridge(0.4, 0.08, hue(0.58, 0.06, 0.94)); ridge(0.22, 0.03, hue(0, 0, 1))
        house(w * r.of(0.3, 0.55), h * 0.17, w * 0.2, hue(0.01, 0.75, 0.62), hue(0.6, 0.04, 0.97)); for _ in 0 ..< 6 { tree(w * r.of(0, 1), h * r.of(0.06, 0.22), h * r.of(0.14, 0.24), hue(0.4, 0.45, 0.38)) }
    case .night:
        let m = CGPoint(x: w * 0.5, y: h * 0.42), q = min(w, h) * 0.3, turn = r.of(0, 1) + move * 0.6
        for k in 0 ..< 12 { let a = Double(k) / 12 * 6.283 + turn, e = CGPoint(x: m.x + q * cos(a), y: m.y + q * sin(a)); c.setStrokeColor(hue(0.9, 0.5, 0.9)); c.setLineWidth(q * 0.02); c.move(to: m); c.addLine(to: e); c.strokePath(); c.setFillColor(hue(Double(k) / 12, 0.65, 1)); c.fillEllipse(in: CGRect(x: e.x - q * 0.09, y: e.y - q * 0.09, width: q * 0.18, height: q * 0.18)) }
        c.setStrokeColor(hue(0.12, 0.6, 1)); c.setLineWidth(q * 0.04); c.strokeEllipse(in: CGRect(x: m.x - q, y: m.y - q, width: 2 * q, height: 2 * q)); c.move(to: CGPoint(x: m.x - q * 0.5, y: 0)); c.addLine(to: m); c.addLine(to: CGPoint(x: m.x + q * 0.5, y: 0)); c.strokePath()
        for _ in 0 ..< 60 { c.setFillColor(hue(r.next(), 0.5, 1, 0.9)); let s = w * r.of(0.003, 0.012); c.fillEllipse(in: CGRect(x: w * r.next(), y: h * r.of(0, 0.12), width: s, height: s)) }
    case .field:
        ridge(0.36, 0.03, hue(0.3, 0.45, 0.5)); let hu = r.of(0.85, 1.12); c.setFillColor(hue(0.27, 0.6, 0.45)); c.fill(CGRect(x: 0, y: 0, width: w, height: h * 0.3))
        for _ in 0 ..< 420 { let y = r.next(), s = w * (0.006 + 0.022 * (1 - y)); c.setFillColor(hue(hu + r.of(-0.03, 0.03), 0.6, r.of(0.8, 1))); c.fillEllipse(in: CGRect(x: w * r.next(), y: h * 0.32 * y, width: s, height: s)) }
        let b = CGPoint(x: w * r.of(0.3, 0.7), y: h * 0.7), q = min(w, h) * 0.13; for k in 0 ..< 5 { c.setFillColor(hue(hu + 0.4 + Double(k % 2) * 0.1, 0.6, 0.9)); c.fillEllipse(in: CGRect(x: b.x - q + Double(k) * q * 0.2, y: b.y - q, width: 2 * q - Double(k) * q * 0.4, height: 2 * q)) }; c.setFillColor(hue(0.08, 0.5, 0.5)); c.fill(CGRect(x: b.x - q * 0.16, y: b.y - q * 1.5, width: q * 0.32, height: q * 0.24))
    }
}
func context(_ w: Int, _ h: Int) -> CGContext { CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)! }

let places: [(Double, Double)?] = [(48.8566, 2.3522), (10.5276, 76.2144), (43.6596, -70.2568), (27.7172, 85.3240), (51.8985, -8.4756), nil]
let cameras = [("Apple", "iPhone 16 Pro", 1.8), ("Google", "Pixel 9", 1.7), ("FUJIFILM", "X100V", 2.0)]
let sizes = small ? [(320, 240), (240, 320), (320, 214)] : [(1600, 1200), (1200, 1600), (1600, 1067), (1600, 900), (1200, 1200)]
// The newest is of yesterday evening, so that a night is as good as a day to test in.
let cal = Calendar.current, now = cal.startOfDay(for: Date()).addingTimeInterval(-6 * 3600), today = Date()
// Days from the newest back; on some of them several photos.
var dates = [Date](), rand = Rand(s: 42)
if small { for k in 0 ..< many { dates.append(now.addingTimeInterval(-Double(3650 - k) * 86_400)) } } else { for y in [1, 2, 3, 5] { for k in 0 ..< 2 { dates.append(cal.startOfDay(for: cal.date(byAdding: .year, value: -y, to: today)!).addingTimeInterval(Double(10 + k) * 3600)) } } }
var back = 0.0
while dates.count < many { let n = 1 + Int(rand.of(0, 5)); for k in 0 ..< n { dates.append(now.addingTimeInterval(-back * 86_400 - Double(k) * 1700 - 3000)) }; back += dates.count < 34 ? 1 + rand.of(0, 3).rounded() : rand.of(9, 60).rounded() }
dates = Array(dates.prefix(many)).sorted()
let exif = DateFormatter(); exif.locale = Locale(identifier: "en_US_POSIX"); exif.dateFormat = "yyyy:MM:dd HH:mm:ss"
for (n, at) in dates.enumerated() {
    let day = Int(at.timeIntervalSince1970 / 86_400), (w, h) = sizes[(n * 7 + day) % sizes.count], kind = Kind(rawValue: (day * 5 + n / 9) % 6)!
    let c = context(w, h); draw(c, Double(w), Double(h), kind, Rand(s: UInt64(n * 977 + 13)))
    let cam = cameras[day % 3], file = out.appendingPathComponent(String(format: "IMG_%04d.jpg", (small ? 5000 : 2000) + n))
    var p: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: 0.82,
        kCGImagePropertyExifDictionary: [kCGImagePropertyExifDateTimeOriginal: exif.string(from: at), kCGImagePropertyExifDateTimeDigitized: exif.string(from: at), kCGImagePropertyExifFNumber: cam.2, kCGImagePropertyExifExposureTime: 1.0 / 250, kCGImagePropertyExifISOSpeedRatings: [64]] as [CFString: Any],
        kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFMake: cam.0, kCGImagePropertyTIFFModel: cam.1, kCGImagePropertyTIFFDateTime: exif.string(from: at)],
    ]
    if let g = places[day % places.count] { p[kCGImagePropertyGPSDictionary] = [kCGImagePropertyGPSLatitude: abs(g.0), kCGImagePropertyGPSLatitudeRef: g.0 < 0 ? "S" : "N", kCGImagePropertyGPSLongitude: abs(g.1), kCGImagePropertyGPSLongitudeRef: g.1 < 0 ? "W" : "E"] as [CFString: Any] }
    let d = CGImageDestinationCreateWithURL(file as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(d, c.makeImage()!, p as CFDictionary); CGImageDestinationFinalize(d)
}
for (n, days) in [0.0, 6, 40].enumerated() where many > 10 && !small {
    let at = now.addingTimeInterval(-days * 86_400 - 1500), w = 960, h = 720, seconds = [4, 12, 7][n], file = out.appendingPathComponent(String(format: "MOV_%04d.mp4", 3000 + n))
    try? FileManager.default.removeItem(at: file)
    let writer = try AVAssetWriter(outputURL: file, fileType: .mp4), input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h])
    let m = AVMutableMetadataItem(); m.identifier = .commonIdentifierCreationDate; m.value = ISO8601DateFormatter().string(from: at) as NSString; writer.metadata = [m]
    let q = AVMutableMetadataItem(); q.identifier = .quickTimeMetadataCreationDate; q.value = m.value; writer.metadata.append(q)
    let a = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h])
    writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
    for f in 0 ..< seconds * 10 {
        while !input.isReadyForMoreMediaData { usleep(2000) }
        var b: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, a.pixelBufferPool!, &b)
        CVPixelBufferLockBaseAddress(b!, [])
        let c = CGContext(data: CVPixelBufferGetBaseAddress(b!), width: w, height: h, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(b!), space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        draw(c, Double(w), Double(h), [.sea, .night, .hills][n], Rand(s: UInt64(n + 5)), move: Double(f) / Double(seconds * 10))
        CVPixelBufferUnlockBaseAddress(b!, []); a.append(b!, withPresentationTime: CMTime(value: Int64(f), timescale: 10))
    }
    input.markAsFinished()
    let s = DispatchSemaphore(value: 0); writer.finishWriting { s.signal() }; s.wait()
}
print("\(dates.count) photos, from \(exif.string(from: dates.first!)) to \(exif.string(from: dates.last!))")
