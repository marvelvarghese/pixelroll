package app.pixelroll.engine

import kotlin.math.abs
import kotlin.math.max

// What an edit does to a picture's points, for a processor that has no graphics chip to do
// it: older phones, small pictures, and the picture that is kept.

/** Colours, noise and sharpness of an edit, on red, green, blue and one byte more for each point. */
class Toner(e: PhotoEdit) {
    private val cube = if (e.colours) e.cube(N) else null
    private val sharp = (e["sharpness"] / 100 * SHARP).toFloat()
    private val noise = (e["noise"] / 100).toFloat()
    /** Points around are looked at, so rows above and below have to be there. */
    val around get() = sharp > 0 || noise > 0
    val nothing get() = cube == null && !around

    /**
     * One row. @param from `w` points a row, `h` rows @param step how far away the points around are, larger for a larger picture
     * @param to the row's place begins at `at`
     */
    fun row(from: ByteArray, w: Int, h: Int, y: Int, step: Int, to: ByteArray, at: Int) {
        fun v(x: Int, yy: Int, i: Int) = (from[(yy * w + x) * 4 + i].toInt() and 255) / 255f
        val up = max(0, y - step)
        val down = minOf(h - 1, y + step)
        val rows = intArrayOf(up, y, down)
        for (x in 0 until w) {
            var r = v(x, y, 0)
            var g = v(x, y, 1)
            var b = v(x, y, 2)
            if (around) {
                val light = R * r + G * g + B * b
                var sr = 0f; var sg = 0f; var sb = 0f; var nr = 0f; var ng = 0f; var nb = 0f; var n = 0f
                for (yy in rows) for (i in -1..1) {
                    val xx = (x + i * step).coerceIn(0, w - 1)
                    val qr = v(xx, yy, 0); val qg = v(xx, yy, 1); val qb = v(xx, yy, 2)
                    sr += qr; sg += qg; sb += qb
                    // What is much lighter or darker is an edge, and stays one.
                    val k = max(0f, 1 - 8 * abs(R * qr + G * qg + B * qb - light))
                    nr += qr * k; ng += qg * k; nb += qb * k; n += k
                }
                val (or, og, ob) = Triple(r, g, b)
                r += (nr / n - r) * noise + (or - sr / 9) * sharp
                g += (ng / n - g) * noise + (og - sg / 9) * sharp
                b += (nb / n - b) * noise + (ob - sb / 9) * sharp
            }
            val o = at + x * 4
            if (cube == null) { to[o] = byte(r); to[o + 1] = byte(g); to[o + 2] = byte(b) } else into(cube, r, g, b, to, o)
            to[o + 3] = from[(y * w + x) * 4 + 3]
        }
    }

    private fun into(c: FloatArray, r: Float, g: Float, b: Float, to: ByteArray, o: Int) {
        val m = N - 1
        val x = r.coerceIn(0f, 1f) * m; val y = g.coerceIn(0f, 1f) * m; val z = b.coerceIn(0f, 1f) * m
        val x0 = minOf(x.toInt(), m - 1); val y0 = minOf(y.toInt(), m - 1); val z0 = minOf(z.toInt(), m - 1)
        val fx = x - x0; val fy = y - y0; val fz = z - z0
        val p = ((z0 * N + y0) * N + x0) * 3
        for (i in 0..2) {
            val q = p + i
            val a = c[q] + (c[q + 3] - c[q]) * fx
            val d = c[q + UP] + (c[q + UP + 3] - c[q + UP]) * fx
            val e = c[q + IN] + (c[q + IN + 3] - c[q + IN]) * fx
            val f = c[q + IN + UP] + (c[q + IN + UP + 3] - c[q + IN + UP]) * fx
            val near = a + (d - a) * fy
            to[o + i] = byte(near + (e + (f - e) * fy - near) * fz)
        }
    }

    companion object {
        const val N = 33
        private const val UP = N * 3
        private const val IN = N * N * 3
        const val SHARP = 1.6
        private const val R = 0.2126f
        private const val G = 0.7152f
        private const val B = 0.0722f
        private fun byte(v: Float) = (v.coerceIn(0f, 1f) * 255 + 0.5f).toInt().toByte()

        /** How far apart the points are that sharpness and noise look at: what is one point on a screen is more of a large photo. */
        fun step(w: Int, h: Int) = max(1, Math.round(max(w, h) / 2000f))

        /** How many points there are of each lightness: what Auto goes by. */
        fun lights(from: ByteArray, points: Int): IntArray = IntArray(256).also { n ->
            for (i in 0 until points) { val p = i * 4; n[(R * (from[p].toInt() and 255) + G * (from[p + 1].toInt() and 255) + B * (from[p + 2].toInt() and 255) + 0.5f).toInt().coerceAtMost(255)]++ }
        }
    }
}
