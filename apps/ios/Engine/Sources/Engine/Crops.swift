import CoreGraphics
import Foundation

// Where a photo lies when it is turned, and which part of it stays when a finger draws.
extension PhotoEdit.Crop {
    /** What is seen, a quarter further to the right. */
    public var right: PhotoEdit.Crop { PhotoEdit.Crop(x: 1 - y - height, y: x, width: height, height: width, quarters: (quarters + (mirror ? 3 : 1)) % 4, mirror: mirror, degrees: degrees) }
    /** What is seen, as in a mirror. */
    public var flipped: PhotoEdit.Crop { PhotoEdit.Crop(x: 1 - x - width, y: y, width: width, height: height, quarters: quarters, mirror: !mirror, degrees: degrees == 0 ? 0 : -degrees) }
}
extension PhotoEdit {
    /** From a point of the photo to a point of the picture that comes out, both in points and from the top left. */
    public static func way(_ s: Size, _ crop: Crop?) -> CGAffineTransform {
        let c = crop ?? Crop(), t = turned(s, c.quarters), a = c.degrees * .pi / 180, mx = t.width / 2, my = t.height / 2
        let quarter: CGAffineTransform = switch c.quarters {
        case 1: CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: s.height, ty: 0)
        case 2: CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: s.width, ty: s.height)
        case 3: CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: s.width)
        default: .identity
        }
        let flip = c.mirror ? CGAffineTransform(a: -1, b: 0, c: 0, d: 1, tx: t.width, ty: 0) : .identity
        let co: Double = cos(a), si: Double = sin(a), tx: Double = mx - mx * co + my * si, ty: Double = my - mx * si - my * co
        let turn = CGAffineTransform(a: co, b: si, c: -si, d: co, tx: tx, ty: ty)
        return quarter.concatenating(flip).concatenating(turn).concatenating(CGAffineTransform(translationX: -c.x * t.width, y: -c.y * t.height))
    }
    /** Whether nothing of this part lies outside the photo. */
    public static func inside(_ s: Size, _ c: Crop) -> Bool {
        [(0.0, 0.0), (1, 0), (0, 1), (1, 1)].allSatisfy { let p = source(s, c, u: $0.0, v: $0.1); return p.x > -1e-6 && p.x < 1 + 1e-6 && p.y > -1e-6 && p.y < 1 + 1e-6 }
    }
    /** As far from one part to another as the photo goes. Both lie the same way. */
    public static func toward(_ s: Size, _ from: Crop, _ to: Crop) -> Crop {
        func at(_ k: Double) -> Crop { var c = to; c.x = from.x + (to.x - from.x) * k; c.y = from.y + (to.y - from.y) * k; c.width = from.width + (to.width - from.width) * k; c.height = from.height + (to.height - from.height) * k; return c }
        if inside(s, to) { return to }
        var a = 0.0, b = 1.0
        for _ in 0 ..< 12 { let m = (a + b) / 2; if inside(s, at(m)) { a = m } else { b = m } }
        return at(a)
    }
    /** No part that is chosen by hand is narrower than this. */
    private static let narrow = 0.06

    /**
     The part that stays when a finger has drawn it by dx and dy, in shares of the turned picture.
     - Parameters:
       - sx: -1 for its left side, 1 for its right side, 0 for neither, and `sy` the same from the top; both 0 for all of it
       - ratio: width for height that is to stay as it is, or nil
     */
    public static func drawn(_ s: Size, _ c: Crop, _ sx: Int, _ sy: Int, _ dx: Double, _ dy: Double, ratio: Double?) -> Crop {
        func held(_ v: Double, _ a: Double, _ b: Double) -> Double { min(b, max(a, v)) }
        var to = c
        if sx == 0, sy == 0 { to.x = held(c.x + dx, 0, 1 - c.width); to.y = held(c.y + dy, 0, 1 - c.height); return toward(s, c, to) }
        var l = c.x, t = c.y, r = c.x + c.width, b = c.y + c.height
        if let ratio {
            // How much higher a part is for one share of its width.
            let all = turned(s, c.quarters), by = all.width / all.height / ratio
            // The side across from the finger stays; where it draws one side only, the middle of the other does.
            let roomX = sx < 0 ? r : sx > 0 ? 1 - l : 2 * min(l + c.width / 2, 1 - l - c.width / 2)
            let roomY = sy < 0 ? b : sy > 0 ? 1 - t : 2 * min(t + c.height / 2, 1 - t - c.height / 2)
            let most = min(roomX, roomY / by)
            let w = held(sx != 0 ? c.width + Double(sx) * dx : c.width + Double(sy) * dy / by, min(narrow, most), most), h = w * by
            if sx < 0 { l = r - w } else if sx > 0 { r = l + w } else { l += (c.width - w) / 2; r = l + w }
            if sy < 0 { t = b - h } else if sy > 0 { b = t + h } else { t += (c.height - h) / 2; b = t + h }
        } else {
            if sx < 0 { l = held(l + dx, 0, r - narrow) } else if sx > 0 { r = held(r + dx, l + narrow, 1) }
            if sy < 0 { t = held(t + dy, 0, b - narrow) } else if sy > 0 { b = held(b + dy, t + narrow, 1) }
        }
        to.x = max(0, l); to.y = max(0, t); to.width = min(1, r - l); to.height = min(1, b - t)
        return toward(s, c, to)
    }
}
