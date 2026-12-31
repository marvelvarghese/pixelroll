// Says in words what is on the pictures the tests took, for whoever reads a log
// and cannot open them:  look <folder>
// The words on each with their place in points, how much of it is an empty tile,
// what colour the page is, and words that came out hard to read or cut off.
import CoreGraphics
import Foundation
import ImageIO
import Vision

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
for f in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).filter({ $0.pathExtension == "png" }).sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
    guard let s = CGImageSourceCreateWithURL(f as CFURL, nil), let i = CGImageSourceCreateImageAtIndex(s, 0, nil) else { continue }
    let w = i.width / 3, h = i.height / 3
    var px = [UInt8](repeating: 0, count: w * h * 4)
    CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!.draw(i, in: CGRect(x: 0, y: 0, width: w, height: h))
    func near(_ n: Int, _ c: (Int, Int, Int), _ by: Int = 5) -> Bool { abs(Int(px[n]) - c.0) < by && abs(Int(px[n + 1]) - c.1) < by && abs(Int(px[n + 2]) - c.2) < by }
    var white = 0, black = 0, empty = 0, sum = 0, square = 0.0
    for n in stride(from: 0, to: px.count, by: 4) {
        if near(n, (255, 255, 255)) { white += 1 }; if near(n, (0, 0, 0)) { black += 1 }; if near(n, (223, 235, 233)) || near(n, (30, 49, 52)) { empty += 1 }
        let l = Int(px[n]) * 3 + Int(px[n + 1]) * 6 + Int(px[n + 2]); sum += l; square += Double(l * l)
    }
    let all = w * h, mean = Double(sum) / Double(all) / 10, spread = (square / Double(all) / 100 - mean * mean).squareRoot()
    let r = VNRecognizeTextRequest(); r.recognitionLevel = .accurate; r.usesLanguageCorrection = false
    try? VNImageRequestHandler(cgImage: i).perform([r])
    let words = (r.results ?? []).compactMap { o -> (CGRect, String, Float)? in o.topCandidates(1).first.map { (o.boundingBox, $0.string, $0.confidence) } }.sorted { $0.0.maxY > $1.0.maxY }
    print("▣ \(f.deletingPathExtension().lastPathComponent)  \(w)x\(h)  white \(white * 100 / all)%  black \(black * 100 / all)%  empty tiles \(empty * 100 / all)%  brightness \(Int(mean)) spread \(Int(spread))")
    print("   " + words.map { b, t, c in "\(t)\(c < 0.5 ? "(?)" : "")\(t.hasSuffix("…") || t.hasSuffix("...") ? "(cut)" : "")@\(Int(b.minX * Double(w))),\(Int((1 - b.maxY) * Double(h)))" }.joined(separator: " | "))
}
