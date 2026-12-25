import CoreGraphics
import Foundation

/** What was done to a photo. It is kept beside the first photo, so that all of it can be taken back or changed later. */
public struct Edit: Codable, Equatable, Sendable {
    public enum Look: String, Codable, CaseIterable, Sendable { case original = "Original", clear = "Clear", petrol = "Petrol", late = "Late sun", soft = "Soft", grey = "Black and white" }
    /** From -100 to 100. */
    public var light = 0.0, contrast = 0.0, colour = 0.0, warmth = 0.0
    public var look = Look.original
    /** Degrees, from -30 to 30. */
    public var turn = 0.0
    /** Width by height; 0 is the photo's own. */
    public var ratio = 0.0
    public init() {}
    public var none: Bool { self == Edit() }
    public static let format = "app.pixelroll.edit"

    /** What is cut out of a photo of this size: the frame, and how much larger the turned photo has to be to fill it. */
    public func frame(_ photo: CGSize) -> (size: CGSize, scale: CGFloat) { Edit.frame(photo, ratio: ratio, turn: turn) }
    public static func frame(_ p: CGSize, ratio: Double, turn: Double) -> (size: CGSize, scale: CGFloat) {
        var w = p.width, h = p.height
        // A shape follows the photo: 4:3 of an upright photo is upright.
        let r = ratio == 0 ? 0 : p.width >= p.height ? CGFloat(ratio) : 1 / CGFloat(ratio)
        if r > 0 { if w / h > r { w = h * r } else { h = w / r } }
        let a = abs(turn) * .pi / 180, c = CGFloat(cos(a)), s = CGFloat(sin(a))
        return (CGSize(width: w, height: h), max((w * c + h * s) / p.width, (w * s + h * c) / p.height))
    }
}
