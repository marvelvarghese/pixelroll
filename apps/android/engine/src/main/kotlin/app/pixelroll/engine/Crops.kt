package app.pixelroll.engine

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

// Where a photo lies when it is turned, and which part of it stays when a finger draws.

/** From a point of the photo to a point of the picture that comes out, both in points: x to a·x + b·y + c, y to d·x + e·y + f. */
class Way(val a: Double, val b: Double, val c: Double, val d: Double, val e: Double, val f: Double) {
    fun x(x: Double, y: Double) = a * x + b * y + c
    fun y(x: Double, y: Double) = d * x + e * y + f
    /** First this, then `next`. */
    fun then(n: Way) = Way(n.a * a + n.b * d, n.a * b + n.b * e, n.a * c + n.b * f + n.c, n.d * a + n.e * d, n.d * b + n.e * e, n.d * c + n.e * f + n.f)
}

/** How the photo lies when it is turned, mirrored and straightened: its middle stays at the middle of the turned picture. */
fun PhotoEdit.Companion.lie(size: PhotoEdit.Size, c: PhotoEdit.Crop): Way {
    val t = turned(size, c.quarters)
    val (w, h) = size
    val quarter = when (c.quarters) { 1 -> Way(0.0, -1.0, h, 1.0, 0.0, 0.0); 2 -> Way(-1.0, 0.0, w, 0.0, -1.0, h); 3 -> Way(0.0, 1.0, 0.0, -1.0, 0.0, w); else -> Way(1.0, 0.0, 0.0, 0.0, 1.0, 0.0) }
    val flip = if (c.mirror) Way(-1.0, 0.0, t.width, 0.0, 1.0, 0.0) else Way(1.0, 0.0, 0.0, 0.0, 1.0, 0.0)
    val a = c.degrees * PI / 180
    val mx = t.width / 2
    val my = t.height / 2
    return quarter.then(flip).then(Way(cos(a), -sin(a), mx - mx * cos(a) + my * sin(a), sin(a), cos(a), my - mx * sin(a) - my * cos(a)))
}
/** The same, with the part that stays at the top left. */
fun PhotoEdit.Companion.way(size: PhotoEdit.Size, crop: PhotoEdit.Crop?): Way {
    val c = crop ?: PhotoEdit.Crop()
    val t = turned(size, c.quarters)
    return lie(size, c).then(Way(1.0, 0.0, -c.x * t.width, 0.0, 1.0, -c.y * t.height))
}

/** Whether nothing of this part lies outside the photo. */
fun PhotoEdit.Companion.inside(size: PhotoEdit.Size, c: PhotoEdit.Crop): Boolean = listOf(0.0 to 0.0, 1.0 to 0.0, 0.0 to 1.0, 1.0 to 1.0).all { (u, v) -> source(size, c, u, v).let { (x, y) -> x > -1e-6 && x < 1 + 1e-6 && y > -1e-6 && y < 1 + 1e-6 } }

/** As far from one part to another as the photo goes. Both lie the same way. */
fun PhotoEdit.Companion.toward(size: PhotoEdit.Size, from: PhotoEdit.Crop, to: PhotoEdit.Crop): PhotoEdit.Crop {
    fun at(k: Double) = to.copy(x = from.x + (to.x - from.x) * k, y = from.y + (to.y - from.y) * k, width = from.width + (to.width - from.width) * k, height = from.height + (to.height - from.height) * k)
    if (inside(size, to)) return to
    var a = 0.0
    var b = 1.0
    repeat(12) { val m = (a + b) / 2; if (inside(size, at(m))) a = m else b = m }
    return at(a)
}

/** No part that is chosen by hand is narrower than this. */
private const val NARROW = 0.06

/**
 * The part that stays when a finger has drawn it by dx and dy, in shares of the turned picture.
 * @param sx -1 for its left side, 1 for its right side, 0 for neither, and `sy` the same from the top; both 0 for all of it
 * @param ratio width for height that is to stay as it is, or null
 */
fun PhotoEdit.Companion.drawn(size: PhotoEdit.Size, from: PhotoEdit.Crop, sx: Int, sy: Int, dx: Double, dy: Double, ratio: Double?): PhotoEdit.Crop {
    val c = from
    if (sx == 0 && sy == 0) return toward(size, c, c.copy(x = (c.x + dx).coerceIn(0.0, 1 - c.width), y = (c.y + dy).coerceIn(0.0, 1 - c.height)))
    var (l, t) = c.x to c.y
    var (r, b) = c.x + c.width to c.y + c.height
    if (ratio == null) {
        if (sx < 0) l = (l + dx).coerceIn(0.0, r - NARROW) else if (sx > 0) r = (r + dx).coerceIn(l + NARROW, 1.0)
        if (sy < 0) t = (t + dy).coerceIn(0.0, b - NARROW) else if (sy > 0) b = (b + dy).coerceIn(t + NARROW, 1.0)
    } else {
        // How much higher a part is for one share of its width.
        val by = turned(size, c.quarters).let { it.width / it.height } / ratio
        // The side across from the finger stays; where it draws one side only, the middle of the other does.
        val roomX = when { sx < 0 -> r; sx > 0 -> 1 - l; else -> 2 * min(l + c.width / 2, 1 - l - c.width / 2) }
        val roomY = when { sy < 0 -> b; sy > 0 -> 1 - t; else -> 2 * min(t + c.height / 2, 1 - t - c.height / 2) }
        val most = min(roomX, roomY / by)
        val w = (if (sx != 0) c.width + sx * dx else c.width + sy * dy / by).coerceIn(min(NARROW, most), most)
        val h = w * by
        when { sx < 0 -> l = r - w; sx > 0 -> r = l + w; else -> { l += (c.width - w) / 2; r = l + w } }
        when { sy < 0 -> t = b - h; sy > 0 -> b = t + h; else -> { t += (c.height - h) / 2; b = t + h } }
    }
    return toward(size, c, c.copy(x = l.coerceAtLeast(0.0), y = t.coerceAtLeast(0.0), width = min(1.0, r - l), height = min(1.0, b - t)))
}
