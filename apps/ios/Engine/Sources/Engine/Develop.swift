import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation

/**
 Does to a picture what an edit says, on the graphics chip. The sums are those of the
 Android app and the website (PhotoEdit), and they are done in the picture's own colours,
 as they are written in its file.
 */
public enum Develop {
    /** How strong sharpness is at its most, as in the other apps. */
    static let sharp = 1.6
    static let cube = 33
    private static let lock = NSLock()
    private nonisolated(unsafe) static var last: (PhotoEdit, Data)?
    /** The table of the edit that is worked on: a finger that draws a crop does not need another one. */
    private static func table(_ e: PhotoEdit) -> Data {
        var only = PhotoEdit()
        only.adjust = e.adjust.filter { !PhotoEdit.points.contains($0.key) }
        only.look = e.look
        lock.lock()
        let had = last
        lock.unlock()
        if let had, had.0 == only { return had.1 }
        let d = only.cube(cube).withUnsafeBufferPointer { Data(buffer: $0) }
        lock.lock()
        last = (only, d)
        lock.unlock()
        return d
    }

    /** How far apart the points are that sharpness and noise look at: what is one point on a screen is more of a large photo. */
    public static func step(_ s: CGSize) -> Int { max(1, Int((max(s.width, s.height) / 2000).rounded())) }

    /** The colours that a picture is worked on in: its own, where they are those of a page and not of a brighter light. */
    public static func space(_ i: CIImage) -> CGColorSpace {
        guard let own = i.colorSpace, own.model == .rgb, !CGColorSpaceUsesITUR_2100TF(own), !CGColorSpaceUsesExtendedRange(own) else { return CGColorSpace(name: CGColorSpace.displayP3)! }
        return own
    }

    /** Light and colour, sharpness and noise, and with `vignette` the darker corners: those are of what stays, so they come after `cut`. */
    public static func tones(_ i: CIImage, _ e: PhotoEdit, in space: CGColorSpace, vignette: Bool = false) -> CIImage {
        let dark = vignette ? e["vignette"] : 0, around = e["sharpness"] > 0 || e["noise"] > 0
        guard e.colours || around || dark > 0, let own = i.matchedFromWorkingSpace(to: space) else { return i }
        var o = own
        if around {
            let n = step(i.extent.size)
            o = (try? Around.apply(withExtent: i.extent, inputs: [o.clampedToExtent()], arguments: ["step": n, "sharp": e["sharpness"] / 100 * sharp, "noise": e["noise"] / 100])) ?? o
        }
        if e.colours {
            let f = CIFilter.colorCube()
            f.inputImage = o; f.cubeDimension = Float(cube); f.cubeData = table(e)
            o = f.outputImage ?? o
        }
        if dark > 0 { o = darker(o, dark) }
        return (o.matchedToWorkingSpace(from: space) ?? i).cropped(to: i.extent)
    }
    /** What PhotoEdit.vignette says: 1 - 0.7 · much · (3t² - 2t³), with t from 0 at 0.35 of the way to a corner to 1 at the corner. */
    private static func darker(_ i: CIImage, _ much: Double) -> CIImage {
        let r = hypot(i.extent.width, i.extent.height) / 2, m = CGFloat(0.7 * min(100, max(0, much)) / 100)
        let g = CIFilter.radialGradient()
        g.center = CGPoint(x: i.extent.midX, y: i.extent.midY)
        g.radius0 = Float(r * 0.35); g.radius1 = Float(r)
        g.color0 = CIColor(red: 0, green: 0, blue: 0); g.color1 = CIColor(red: 1, green: 1, blue: 1)
        let p = CIFilter.colorPolynomial(), k = CIVector(x: 1, y: 0, z: -3 * m, w: 2 * m)
        p.inputImage = g.outputImage; p.redCoefficients = k; p.greenCoefficients = k; p.blueCoefficients = k; p.alphaCoefficients = CIVector(x: 0, y: 1, z: 0, w: 0)
        let all = CIFilter.multiplyCompositing()
        all.inputImage = p.outputImage?.cropped(to: i.extent); all.backgroundImage = i
        return all.outputImage ?? i
    }

    /** Turned, mirrored and straightened, and of that the part that stays, with its lower left corner at 0. */
    public static func cut(_ i: CIImage, _ e: PhotoEdit) -> CIImage {
        guard let c = e.crop else { return i.transformed(by: CGAffineTransform(translationX: -i.extent.minX, y: -i.extent.minY)) }
        let s = PhotoEdit.Size(i.extent.width, i.extent.height), w = PhotoEdit.way(s, c), out = PhotoEdit.out(s, c)
        // Core Image counts upwards, the edit downwards.
        let tx: CGFloat = w.c * s.height + w.tx, ty: CGFloat = out.height - w.d * s.height - w.ty
        let up = CGAffineTransform(a: w.a, b: -w.b, c: -w.c, d: w.d, tx: tx, ty: ty)
        let at = CGAffineTransform(translationX: -i.extent.minX, y: -i.extent.minY).concatenating(up)
        return i.clampedToExtent().transformed(by: at, highQualityDownsample: false).cropped(to: CGRect(x: 0, y: 0, width: out.width, height: out.height))
    }
    /** All of it, in the order the format says. */
    public static func all(_ i: CIImage, _ e: PhotoEdit, in space: CGColorSpace) -> CIImage { tones(cut(i, e), e, in: space, vignette: true) }

    /** How many points there are of each lightness: what Auto goes by. */
    public static func lights(_ i: CGImage) -> [Int] {
        let k: Double = min(1, 256 / Double(max(i.width, i.height))), w: Int = max(1, Int(Double(i.width) * k)), h: Int = max(1, Int(Double(i.height) * k))
        var p = [UInt8](repeating: 0, count: w * h * 4), n = [Int](repeating: 0, count: 256)
        let own = i.colorSpace?.model == .rgb ? i.colorSpace! : CGColorSpace(name: CGColorSpace.sRGB)!
        p.withUnsafeMutableBytes { b in CGContext(data: b.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: own, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?.draw(i, in: CGRect(x: 0, y: 0, width: w, height: h)) }
        for q in stride(from: 0, to: p.count, by: 4) {
            let r: Double = 0.2126 * Double(p[q]), g: Double = 0.7152 * Double(p[q + 1]), b: Double = 0.0722 * Double(p[q + 2])
            n[min(255, Int(r + g + b + 0.5))] += 1
        }
        return n
    }
}

/** What looks at the points around each point: less noise that leaves the edges, and sharpness. Apple's own filters for these do something else, and the other apps could not do the same. */
final class Around: CIImageProcessorKernel {
    override class var outputFormat: CIFormat { .RGBAf }
    override class func formatForInput(at input: Int32) -> CIFormat { .RGBAf }
    override class func roi(forInput input: Int32, arguments: [String: Any]?, outputRect: CGRect) -> CGRect { let n = CGFloat(arguments?["step"] as? Int ?? 1); return outputRect.insetBy(dx: -n, dy: -n) }
    override class func process(with inputs: [any CIImageProcessorInput]?, arguments: [String: Any]?, output: any CIImageProcessorOutput) throws {
        guard let i = inputs?.first else { return }
        let n = arguments?["step"] as? Int ?? 1, w = Int(output.region.width), h = Int(output.region.height)
        // There is as much of it to see on each side, so it is the same whether rows count upwards or downwards.
        let dx = Int(output.region.minX - i.region.minX), dy = Int(output.region.minY - i.region.minY)
        let from = i.baseAddress, fromRow = i.bytesPerRow, to = output.baseAddress, toRow = output.bytesPerRow
        let sharp = Float(arguments?["sharp"] as? Double ?? 0), noise = Float(arguments?["noise"] as? Double ?? 0)
        guard dx >= n, dy >= n, Int(i.region.width) >= w + dx + n, Int(i.region.height) >= h + dy + n else { throw CocoaError(.coderInvalidValue) }
        DispatchQueue.concurrentPerform(iterations: h) { y in
            let rows = [-n, 0, n].map { from.advanced(by: (y + dy + $0) * fromRow).assumingMemoryBound(to: SIMD4<Float>.self) }
            let o = to.advanced(by: y * toRow).assumingMemoryBound(to: SIMD4<Float>.self)
            for x in 0 ..< w { o[x] = around(rows, x + dx, n, sharp: sharp, noise: noise) }
        }
    }
    static let light = SIMD4<Float>(0.2126, 0.7152, 0.0722, 0)
    @inline(__always) static func around(_ rows: [UnsafePointer<SIMD4<Float>>], _ x: Int, _ n: Int, sharp: Float, noise: Float) -> SIMD4<Float> {
        let c = rows[1][x], l = (c * light).sum()
        var all = SIMD4<Float>.zero, like = SIMD4<Float>.zero, much: Float = 0
        for r in rows { for i in -1 ... 1 {
            let q = r[x + i * n]
            all += q
            // What is much lighter or darker is an edge, and stays one.
            let away: Float = abs((q * light).sum() - l), k: Float = max(0, 1 - 8 * away)
            like += q * k
            much += k
        } }
        let calm: SIMD4<Float> = (like / much - c) * noise, crisp: SIMD4<Float> = (c - all / 9) * sharp
        var o: SIMD4<Float> = c + calm + crisp
        o.w = c.w
        return o
    }
}
