import Foundation

/**
 What was done to a photo, as every PixelRoll writes it down: this app, the Android app and
 the website. What a number means is in packages/contracts/src/photo-edits.ts, and this says
 the same; packages/contracts/photo-edits/samples.json is what all are tested with.
 */
public struct PhotoEdit: Equatable, Sendable {
    public struct Look: Equatable, Sendable {
        public var name: String
        /** 0 to 100. */
        public var strength: Double
        public init(_ name: String, _ strength: Double = 100) { self.name = name; self.strength = strength }
    }
    /** First quarter turns to the right, then a mirror left to right, then the horizon in degrees, and of that the part that stays, in shares. */
    public struct Crop: Equatable, Sendable {
        public var x = 0.0, y = 0.0, width = 1.0, height = 1.0
        public var quarters = 0
        public var mirror = false
        public var degrees = 0.0
        public init() {}
        public init(x: Double, y: Double, width: Double, height: Double, quarters: Int = 0, mirror: Bool = false, degrees: Double = 0) { self.x = x; self.y = y; self.width = width; self.height = height; self.quarters = quarters; self.mirror = mirror; self.degrees = degrees }
        public var whole: Bool { self == Crop() }
    }
    public struct Size: Equatable, Sendable {
        public var width: Double, height: Double
        public init(_ width: Double, _ height: Double) { self.width = width; self.height = height }
    }

    public static let current = 1
    public static let mostDegrees = 45.0
    public var version = PhotoEdit.current
    /** Sliders by name, only those that are not 0. A name this app does not know is kept and not applied. */
    public var adjust = [String: Double]()
    public var look: Look?
    public var crop: Crop?
    public init() {}

    public var none: Bool { adjust.isEmpty && look == nil && crop == nil }
    /** Made with a version that knows more than this one. */
    public var newer: Bool { version > PhotoEdit.current || (look.map { PhotoEdit.looks[$0.name] == nil } ?? false) || adjust.keys.contains { PhotoEdit.limits[$0] == nil } }
    public subscript(_ slider: String) -> Double {
        get { adjust[slider] ?? 0 }
        set { adjust[slider] = newValue == 0 ? nil : newValue }
    }
    /** The part that stays, whole when nothing was cut. */
    public var part: Crop { get { crop ?? Crop() } set { crop = newValue.whole ? nil : newValue } }

    /** In the order in which they stand on the page. */
    public static let sliders = ["brightness", "contrast", "highlights", "shadows", "blackPoint", "saturation", "vibrance", "warmth", "tint", "sharpness", "noise", "vignette"]
    /** About more than one point of the picture: these begin at nothing. */
    static let points: Set<String> = ["sharpness", "noise", "vignette"]
    public static let limits: [String: ClosedRange<Double>] = {
        var all = [String: ClosedRange<Double>]()
        for s in sliders { all[s] = points.contains(s) ? 0.0 ... 100.0 : -100.0 ... 100.0 }
        return all
    }()
    /** Sliders with a name, applied after those that somebody moved. */
    public static let looks: [String: [String: Double]] = [
        "clear": ["brightness": 4, "contrast": 25, "saturation": 18],
        "petrol": ["contrast": 18, "saturation": -22, "warmth": -38],
        "lateSun": ["brightness": 4, "saturation": 18, "warmth": 50],
        "soft": ["brightness": 9, "contrast": -30, "blackPoint": -20, "saturation": -15],
        "blackAndWhite": ["contrast": 30, "saturation": -100],
    ]
    /** The smallest part that can stay. */
    public static let least = 0.02

    // Reading and writing

    private static func number(_ v: Any?, _ none: Double) -> Double {
        // JSON's true is a number to Foundation, and is none here.
        guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return none }
        return n.doubleValue
    }
    private static func held(_ v: Double, _ a: Double, _ b: Double) -> Double { min(b, max(a, v)) }

    /** What was written down, with every limit kept; nil where it is no edit. `size`: of the photo as it is shown before any edit. */
    public static func read(_ data: Data, size: Size) -> PhotoEdit? { (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)).flatMap { read($0, size: size) } }
    public static func read(_ value: Any, size: Size) -> PhotoEdit? {
        guard let o = value as? [String: Any] else { return nil }
        guard let said = o["version"] else { return before(o, size) }
        let version = number(said, 0)
        guard version >= 1, version < 1_000_000, version == version.rounded() else { return nil }
        var e = PhotoEdit()
        e.version = Int(version)
        for (name, v) in o["adjust"] as? [String: Any] ?? [:] { let l = limits[name] ?? -100 ... 100; e[name] = held(number(v, 0), l.lowerBound, l.upperBound) }
        if let l = o["look"] as? [String: Any], let name = l["name"] as? String, !name.isEmpty {
            let strength = held(number(l["strength"], 100), 0, 100)
            if strength > 0 { e.look = Look(String(name.prefix(64)), strength) }
        }
        if let c = o["crop"] as? [String: Any] {
            let w = held(number(c["width"], 1), least, 1), h = held(number(c["height"], 1), least, 1)
            let q = Int(held(number(c["quarters"], 0), -1e6, 1e6).rounded())
            e.part = Crop(x: held(number(c["x"], 0), 0, 1 - w), y: held(number(c["y"], 0), 0, 1 - h), width: w, height: h, quarters: ((q % 4) + 4) % 4, mirror: c["mirror"] as? Bool ?? false, degrees: held(number(c["degrees"], 0), -mostDegrees, mostDegrees))
        }
        return e
    }
    /** What this app kept before there was one format. */
    private static func before(_ o: [String: Any], _ size: Size) -> PhotoEdit? {
        guard ["light", "contrast", "colour", "warmth", "look", "turn", "ratio"].contains(where: { o[$0] != nil }) else { return nil }
        var e = PhotoEdit()
        for (to, from) in [("brightness", "light"), ("contrast", "contrast"), ("saturation", "colour"), ("warmth", "warmth")] { e[to] = held(number(o[from], 0), -100, 100) }
        let names = ["Clear": "clear", "Petrol": "petrol", "Late sun": "lateSun", "Soft": "soft", "Black and white": "blackAndWhite"]
        e.look = (o["look"] as? String).flatMap { names[$0] }.map { Look($0) }
        let ratio = max(0, number(o["ratio"], 0)), degrees = held(number(o["turn"], 0), -30, 30)
        if ratio > 0 || degrees != 0 { e.part = shape(of: size, ratio: ratio, degrees: degrees) }
        return e
    }
    /** As short as it can be: nothing that says nothing. */
    public var json: [String: Any] {
        var o: [String: Any] = ["version": version]
        if !adjust.isEmpty { o["adjust"] = adjust }
        if let look { o["look"] = ["name": look.name, "strength": look.strength] as [String: Any] }
        if let c = crop {
            var p = [String: Any]()
            for (k, v, none) in [("x", c.x, 0.0), ("y", c.y, 0.0), ("width", c.width, 1.0), ("height", c.height, 1.0), ("degrees", c.degrees, 0.0)] where v != none { p[k] = v }
            if c.quarters != 0 { p["quarters"] = c.quarters }
            if c.mirror { p["mirror"] = true }
            o["crop"] = p
        }
        return o
    }
    public var data: Data { (try? JSONSerialization.data(withJSONObject: json, options: .sortedKeys)) ?? Data() }

    // Shape

    /** The largest part of this shape about the middle that holds nothing from outside the photo. A shape follows the photo: 4:3 of an upright photo is upright. `ratio`: 0 for the photo's own. */
    public static func shape(of size: Size, ratio: Double, degrees: Double, quarters: Int = 0, mirror: Bool = false) -> Crop {
        let t = turned(size, quarters)
        var w = t.width, h = t.height
        let r = ratio == 0 ? w / h : w >= h ? ratio : 1 / ratio
        if w / h > r { w = h * r } else { h = w / r }
        let a = abs(degrees) * .pi / 180
        let k = max((w * cos(a) + h * sin(a)) / t.width, (w * sin(a) + h * cos(a)) / t.height)
        let width = min(1, w / k / t.width), height = min(1, h / k / t.height)
        return Crop(x: (1 - width) / 2, y: (1 - height) / 2, width: width, height: height, quarters: quarters, mirror: mirror, degrees: degrees)
    }
    public static func turned(_ s: Size, _ quarters: Int) -> Size { quarters % 2 == 1 ? Size(s.height, s.width) : s }
    /** How large what comes out is, in whole pixels. */
    public static func out(_ s: Size, _ c: Crop?) -> Size { let t = turned(s, c?.quarters ?? 0); return Size(max(1, (t.width * (c?.width ?? 1)).rounded()), max(1, (t.height * (c?.height ?? 1)).rounded())) }
    /** Where a point of the picture that comes out lies in the photo. Both in shares, from the top left. */
    public static func source(_ s: Size, _ crop: Crop?, u: Double, v: Double) -> (x: Double, y: Double) {
        let c = crop ?? Crop(), t = turned(s, c.quarters), a = c.degrees * .pi / 180
        let dx = (c.x + u * c.width - 0.5) * t.width, dy = (c.y + v * c.height - 0.5) * t.height
        var x = (dx * cos(a) + dy * sin(a)) / t.width + 0.5
        let y = (dy * cos(a) - dx * sin(a)) / t.height + 0.5
        if c.mirror { x = 1 - x }
        switch c.quarters { case 1: return (y, 1 - x); case 2: return (1 - x, 1 - y); case 3: return (1 - y, x); default: return (x, y) }
    }
    /** The same part, made smaller about its middle until none of it lies outside the photo. */
    public static func fit(_ s: Size, _ c: Crop) -> Crop {
        let t = turned(s, c.quarters), a = c.degrees * .pi / 180, co = cos(a), si = sin(a)
        let mx = (c.x + c.width / 2 - 0.5) * t.width, my = (c.y + c.height / 2 - 0.5) * t.height
        let px = held(mx * co + my * si, -t.width * 0.49, t.width * 0.49), py = held(my * co - mx * si, -t.height * 0.49, t.height * 0.49)
        var k = 1.0
        for way in [1.0, -1.0] {
            let hx = c.width * t.width / 2, hy = way * c.height * t.height / 2
            k = min(k, (t.width / 2 - abs(px)) / abs(hx * co + hy * si), (t.height / 2 - abs(py)) / abs(hy * co - hx * si))
        }
        var o = c
        o.width = c.width * k; o.height = c.height * k
        o.x = held((px * co - py * si) / t.width + 0.5 - o.width / 2, 0, 1 - o.width)
        o.y = held((py * co + px * si) / t.height + 0.5 - o.height / 2, 0, 1 - o.height)
        return o
    }

    // Light and colour

    private static func linear(_ v: Double) -> Double { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
    private static func coded(_ v: Double) -> Double { v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1 / 2.4) - 0.055 }
    private static func luma(_ c: SIMD3<Double>) -> Double { 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z }

    private static func slide(_ from: SIMD3<Double>, _ a: [String: Double]) -> SIMD3<Double> {
        func s(_ n: String) -> Double { (a[n] ?? 0) / 100 }
        var c = from
        let bright = s("brightness"), high = s("highlights"), low = s("shadows"), black = s("blackPoint"), hard = s("contrast"), warm = s("warmth"), tint = s("tint"), sat = s("saturation"), vib = s("vibrance")
        if bright != 0 { let gain = pow(2, bright * 1.4); for i in 0 ..< 3 { c[i] = coded(linear(c[i]) * gain) } }
        if high != 0 || low != 0 {
            let y = held(luma(c), 0, 1), d = 1 - y
            let up: Double = 0.9 * low * d * d * d, down: Double = 0.9 * high * d * y * y
            c *= 1 + up + down
        }
        if black != 0 { let p = 0.12 * black; for i in 0 ..< 3 { c[i] = (c[i] - p) / (1 - p) } }
        if hard != 0 { for i in 0 ..< 3 { let x: Double = held(c[i], 0, 1), bend: Double = x * (1 - x) * (2 * x - 1); c[i] += 0.8 * hard * bend } }
        if warm != 0 || tint != 0 {
            let both: Double = 1 + 0.06 * tint, r: Double = (1 + 0.16 * warm) * both, g: Double = 1 - 0.1 * tint, b: Double = (1 - 0.2 * warm) * both
            let k = SIMD3<Double>(r, g, b)
            // Grey gets a colour and stays as light as it was.
            c = c * k / luma(k)
        }
        if sat != 0 || vib != 0 {
            let y: Double = luma(c), much: Double = held(c.max() - c.min(), 0, 1), k: Double = (1 + sat) * (1 + 0.9 * vib * (1 - much))
            for i in 0 ..< 3 { c[i] = y + (c[i] - y) * k }
        }
        return c
    }
    private static func whole(_ c: SIMD3<Double>) -> SIMD3<Double> { SIMD3(held(c.x, 0, 1), held(c.y, 0, 1), held(c.z, 0, 1)) }

    /** One colour as the edit makes it, 0 to 1, in the colours of the picture itself. What is about more than one point is not in it: sharpness, noise and the vignette. */
    public func colour(_ from: SIMD3<Double>) -> SIMD3<Double> {
        var c = PhotoEdit.slide(from, adjust)
        if let look, let set = PhotoEdit.looks[look.name] { let l = PhotoEdit.slide(PhotoEdit.whole(c), set); c += (l - c) * (look.strength / 100) }
        return PhotoEdit.whole(c)
    }
    /** Whether any colour changes at all. */
    public var colours: Bool { (look.map { PhotoEdit.looks[$0.name] != nil } ?? false) || adjust.keys.contains { PhotoEdit.limits[$0] != nil && !PhotoEdit.points.contains($0) } }
    /** What comes out for n × n × n colours, red first, then green, then blue, each with a last number for how solid it is: as Core Image takes a cube. */
    public func cube(_ n: Int) -> [Float] {
        var out = [Float]()
        out.reserveCapacity(n * n * n * 4)
        let d = Double(n - 1)
        for b in 0 ..< n { for g in 0 ..< n { for r in 0 ..< n { let c = colour(SIMD3(Double(r) / d, Double(g) / d, Double(b) / d)); out.append(Float(c.x)); out.append(Float(c.y)); out.append(Float(c.z)); out.append(1) } } }
        return out
    }
    /** What a point of the picture that comes out is multiplied with. u, v: 0 to 1, from the top left. */
    public static func vignette(_ s: Size, _ much: Double, u: Double, v: Double) -> Double {
        let d = hypot((u - 0.5) * s.width, (v - 0.5) * s.height) / hypot(s.width / 2, s.height / 2), t = held((d - 0.35) / 0.65, 0, 1)
        let edge: Double = t * t * (3 - 2 * t), strong: Double = held(much, 0, 100) / 100
        return 1 - 0.7 * strong * edge
    }

    /** What Auto sets, from how light the photo is: how many points there are of each of 256 lightnesses, dark first. */
    public static func auto(_ lights: [Int]) -> [String: Double] {
        let all = Double(lights.reduce(0, +))
        guard lights.count == 256, all > 0 else { return [:] }
        func at(_ share: Double) -> Double { var n = 0; for i in 0 ..< 256 { n += lights[i]; if Double(n) >= share * all { return Double(i) } }; return 255 }
        func between(_ a: Int, _ b: Int) -> Double { Double(lights[a ..< b].reduce(0, +)) / all }
        // As JavaScript rounds: halves go up.
        func round(_ v: Double) -> Double { (v + 0.5).rounded(.down) }
        let low = at(0.005), mid = held(at(0.5), 8, 247), high = at(0.995)
        let stops: Double = log2(linear(0.48) / linear(mid / 255))
        let set: [String: Double] = [
            "brightness": round(held(stops / 1.4 * 45, -35, 45)),
            "contrast": round(held((215 - (high - low)) / 4, 0, 30)),
            "highlights": 0 - round(held(between(244, 256) * 400, 0, 40)),
            "shadows": round(held(between(0, 40) * 80, 0, 35)),
            "blackPoint": round(held(low / 255 / 0.12 * 60, 0, 50)),
            "vibrance": 12,
        ]
        return set.filter { $0.value != 0 }
    }
}
