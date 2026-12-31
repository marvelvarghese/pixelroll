package app.pixelroll.engine

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sin
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * What was done to a photo, as every PixelRoll writes it down: this app, the iPhone's and
 * the website. What a number means is in packages/contracts/src/photo-edits.ts, and this
 * says the same; packages/contracts/photo-edits/samples.json is what both are tested with.
 *
 * @param adjust sliders by name, only those that are not 0. A name this app does not know is kept and not applied.
 */
data class PhotoEdit(val version: Int = VERSION, val adjust: Map<String, Double> = emptyMap(), val look: Look? = null, val crop: Crop? = null) {
    /** @param strength 0 to 100 */
    data class Look(val name: String, val strength: Double)

    /** First quarter turns to the right, then a mirror left to right, then the horizon in degrees, and of that the part that stays, in shares. */
    data class Crop(val x: Double = 0.0, val y: Double = 0.0, val width: Double = 1.0, val height: Double = 1.0, val quarters: Int = 0, val mirror: Boolean = false, val degrees: Double = 0.0) {
        val whole get() = this == Crop()
        /** What is seen, a quarter further to the right. */
        fun right() = copy(x = 1 - y - height, y = x, width = height, height = width, quarters = (quarters + if (mirror) 3 else 1) % 4)
        /** What is seen, as in a mirror. */
        fun flipped() = copy(x = 1 - x - width, mirror = !mirror, degrees = if (degrees == 0.0) 0.0 else -degrees)
    }
    data class Size(val width: Double, val height: Double)

    val none get() = adjust.isEmpty() && look == null && crop == null
    /** Made with a version that knows more than this one. */
    val newer get() = version > VERSION || (look != null && look.name !in LOOKS) || adjust.keys.any { it !in SLIDERS }
    operator fun get(slider: String) = adjust[slider] ?: 0.0
    fun with(slider: String, v: Double) = copy(adjust = if (v == 0.0) adjust - slider else adjust + (slider to v))
    fun with(c: Crop) = copy(crop = c.takeUnless { it.whole })

    /** As short as it can be: nothing that says nothing. */
    fun json(): JsonObject = JsonObject(buildMap {
        put("version", JsonPrimitive(version))
        if (adjust.isNotEmpty()) put("adjust", JsonObject(adjust.mapValues { JsonPrimitive(it.value) }))
        look?.let { put("look", JsonObject(mapOf("name" to JsonPrimitive(it.name), "strength" to JsonPrimitive(it.strength)))) }
        crop?.let { c ->
            put("crop", JsonObject(buildMap {
                for ((k, v, none) in listOf(Triple("x", c.x, 0.0), Triple("y", c.y, 0.0), Triple("width", c.width, 1.0), Triple("height", c.height, 1.0), Triple("degrees", c.degrees, 0.0))) if (v != none) put(k, JsonPrimitive(v))
                if (c.quarters != 0) put("quarters", JsonPrimitive(c.quarters))
                if (c.mirror) put("mirror", JsonPrimitive(true))
            }))
        }
    })

    /**
     * One colour as the edit makes it, 0 to 1, in the colours of the picture itself. What is
     * about more than one point (sharpness, noise, the vignette) is not in it.
     */
    fun colour(c: DoubleArray) {
        slide(c, adjust)
        val set = look?.let { LOOKS[it.name] }
        if (set != null) {
            val l = DoubleArray(3) { c[it].coerceIn(0.0, 1.0) }
            slide(l, set)
            val k = look!!.strength / 100
            for (i in 0..2) c[i] += (l[i] - c[i]) * k
        }
        for (i in 0..2) c[i] = c[i].coerceIn(0.0, 1.0)
    }
    /** Whether any colour changes at all. */
    val colours get() = look?.name in LOOKS || adjust.keys.any { it in SLIDERS && it !in POINTS }

    /** What comes out for `n` × `n` × `n` colours, red first, then green, then blue: all that a graphics chip needs. */
    fun cube(n: Int): FloatArray {
        val out = FloatArray(n * n * n * 3)
        val c = DoubleArray(3)
        var at = 0
        for (b in 0 until n) for (g in 0 until n) for (r in 0 until n) {
            c[0] = r / (n - 1.0); c[1] = g / (n - 1.0); c[2] = b / (n - 1.0)
            colour(c)
            for (i in 0..2) out[at++] = c[i].toFloat()
        }
        return out
    }

    companion object {
        const val VERSION = 1
        const val MOST_DEGREES = 45.0
        private val POINTS = setOf("sharpness", "noise", "vignette")
        /** In the order in which they stand on the page. */
        val SLIDERS: Map<String, ClosedFloatingPointRange<Double>> = linkedMapOf<String, ClosedFloatingPointRange<Double>>().apply {
            for (s in listOf("brightness", "contrast", "highlights", "shadows", "blackPoint", "saturation", "vibrance", "warmth", "tint")) put(s, -100.0..100.0)
            for (s in listOf("sharpness", "noise", "vignette")) put(s, 0.0..100.0)
        }
        /** Sliders with a name, applied after those that somebody moved. */
        val LOOKS: Map<String, Map<String, Double>> = linkedMapOf(
            "clear" to mapOf("brightness" to 4.0, "contrast" to 25.0, "saturation" to 18.0),
            "petrol" to mapOf("contrast" to 18.0, "saturation" to -22.0, "warmth" to -38.0),
            "lateSun" to mapOf("brightness" to 4.0, "saturation" to 18.0, "warmth" to 50.0),
            "soft" to mapOf("brightness" to 9.0, "contrast" to -30.0, "blackPoint" to -20.0, "saturation" to -15.0),
            "blackAndWhite" to mapOf("contrast" to 30.0, "saturation" to -100.0),
        )
        /** The smallest part that can stay. */
        const val LEAST = 0.02

        private fun number(e: JsonElement?, none: Double): Double = (e as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() } ?: none

        /** What was written down, with every limit kept; null where it is no edit. @param size of the photo as it is shown before any edit */
        fun read(e: JsonElement?, size: Size): PhotoEdit? {
            val o = e as? JsonObject ?: return null
            if ("version" !in o) return before(o, size)
            val version = number(o["version"], 0.0)
            if (version < 1 || version != round(version)) return null
            val adjust = LinkedHashMap<String, Double>()
            for ((name, v) in (o["adjust"] as? JsonObject).orEmpty()) number(v, 0.0).coerceIn(SLIDERS[name] ?: -100.0..100.0).let { if (it != 0.0) adjust[name] = it }
            val look = (o["look"] as? JsonObject)?.let { l ->
                val name = (l["name"] as? JsonPrimitive)?.takeIf { it.isString && it !is JsonNull }?.contentOrNull.orEmpty().take(64)
                Look(name, number(l["strength"], 100.0).coerceIn(0.0, 100.0)).takeIf { name.isNotEmpty() && it.strength > 0 }
            }
            val crop = (o["crop"] as? JsonObject)?.let { c ->
                val w = number(c["width"], 1.0).coerceIn(LEAST, 1.0)
                val h = number(c["height"], 1.0).coerceIn(LEAST, 1.0)
                Crop(
                    number(c["x"], 0.0).coerceIn(0.0, 1 - w), number(c["y"], 0.0).coerceIn(0.0, 1 - h), w, h,
                    Math.floorMod(round(number(c["quarters"], 0.0)).toInt(), 4), (c["mirror"] as? JsonPrimitive)?.booleanOrNull == true, number(c["degrees"], 0.0).coerceIn(-MOST_DEGREES, MOST_DEGREES),
                ).takeUnless { it.whole }
            }
            return PhotoEdit(version.toInt(), adjust, look, crop)
        }

        /** What the iPhone app kept before there was one format. */
        private fun before(o: JsonObject, size: Size): PhotoEdit? {
            if (listOf("light", "contrast", "colour", "warmth", "look", "turn", "ratio").none { it in o }) return null
            val name = mapOf("Clear" to "clear", "Petrol" to "petrol", "Late sun" to "lateSun", "Soft" to "soft", "Black and white" to "blackAndWhite")[(o["look"] as? JsonPrimitive)?.contentOrNull]
            val ratio = max(0.0, number(o["ratio"], 0.0))
            val degrees = number(o["turn"], 0.0).coerceIn(-30.0, 30.0)
            val crop = if (ratio > 0 || degrees != 0.0) shape(size, ratio, degrees) else null
            val adjust = listOf("brightness" to "light", "contrast" to "contrast", "saturation" to "colour", "warmth" to "warmth").associate { (to, from) -> to to number(o[from], 0.0).coerceIn(-100.0, 100.0) }.filterValues { it != 0.0 }
            return PhotoEdit(VERSION, adjust, name?.let { Look(it, 100.0) }, crop?.takeUnless { it.whole })
        }

        /** The largest part of this shape about the middle, that holds nothing from outside the photo. A shape follows the photo: 4:3 of an upright photo is upright. @param ratio 0 for the photo's own */
        fun shape(of: Size, ratio: Double, degrees: Double, quarters: Int = 0, mirror: Boolean = false): Crop {
            val t = turned(of, quarters)
            var (w, h) = t
            val r = if (ratio == 0.0) w / h else if (w >= h) ratio else 1 / ratio
            if (w / h > r) w = h * r else h = w / r
            val a = abs(degrees) * PI / 180
            val k = max((w * cos(a) + h * sin(a)) / t.width, (w * sin(a) + h * cos(a)) / t.height)
            val width = min(1.0, w / k / t.width)
            val height = min(1.0, h / k / t.height)
            return Crop((1 - width) / 2, (1 - height) / 2, width, height, quarters, mirror, degrees)
        }

        fun turned(s: Size, quarters: Int) = if (quarters % 2 == 1) Size(s.height, s.width) else s

        /** How large what comes out is, in whole pixels. */
        fun out(s: Size, c: Crop?): Size = turned(s, c?.quarters ?: 0).let { t -> Size(max(1.0, Math.round(t.width * (c?.width ?: 1.0)).toDouble()), max(1.0, Math.round(t.height * (c?.height ?: 1.0)).toDouble())) }

        /** Where a point of the picture that comes out lies in the photo. Both in shares, from the top left. */
        fun source(s: Size, crop: Crop?, u: Double, v: Double): Pair<Double, Double> {
            val c = crop ?: Crop()
            val t = turned(s, c.quarters)
            val dx = (c.x + u * c.width - 0.5) * t.width
            val dy = (c.y + v * c.height - 0.5) * t.height
            val a = c.degrees * PI / 180
            var x = (dx * cos(a) + dy * sin(a)) / t.width + 0.5
            val y = (dy * cos(a) - dx * sin(a)) / t.height + 0.5
            if (c.mirror) x = 1 - x
            return when (c.quarters) { 1 -> y to 1 - x; 2 -> 1 - x to 1 - y; 3 -> 1 - y to x; else -> x to y }
        }

        /** The same part, made smaller about its middle until none of it lies outside the photo. */
        fun fit(s: Size, c: Crop): Crop {
            val t = turned(s, c.quarters)
            val a = c.degrees * PI / 180
            val cos = cos(a)
            val sin = sin(a)
            val mx = (c.x + c.width / 2 - 0.5) * t.width
            val my = (c.y + c.height / 2 - 0.5) * t.height
            val px = (mx * cos + my * sin).coerceIn(-t.width * 0.49, t.width * 0.49)
            val py = (my * cos - mx * sin).coerceIn(-t.height * 0.49, t.height * 0.49)
            var k = 1.0
            for (way in listOf(1, -1)) {
                val hx = c.width * t.width / 2
                val hy = way * c.height * t.height / 2
                k = min(k, min((t.width / 2 - abs(px)) / abs(hx * cos + hy * sin), (t.height / 2 - abs(py)) / abs(hy * cos - hx * sin)))
            }
            val width = c.width * k
            val height = c.height * k
            return c.copy(x = ((px * cos - py * sin) / t.width + 0.5 - width / 2).coerceIn(0.0, 1 - width), y = ((py * cos + px * sin) / t.height + 0.5 - height / 2).coerceIn(0.0, 1 - height), width = width, height = height)
        }

        /** What a point of the picture that comes out is multiplied with. */
        fun vignette(s: Size, much: Double, u: Double, v: Double): Double {
            val d = hypot((u - 0.5) * s.width, (v - 0.5) * s.height) / hypot(s.width / 2, s.height / 2)
            val t = ((d - 0.35) / 0.65).coerceIn(0.0, 1.0)
            return 1 - 0.7 * (much.coerceIn(0.0, 100.0) / 100) * t * t * (3 - 2 * t)
        }

        private fun linear(v: Double) = if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        private fun coded(v: Double) = if (v <= 0.0031308) v * 12.92 else 1.055 * v.pow(1 / 2.4) - 0.055
        private fun luma(r: Double, g: Double, b: Double) = 0.2126 * r + 0.7152 * g + 0.0722 * b

        private fun slide(c: DoubleArray, a: Map<String, Double>) {
            fun s(name: String) = (a[name] ?: 0.0) / 100
            s("brightness").let { if (it != 0.0) { val gain = 2.0.pow(it * 1.4); for (i in 0..2) c[i] = coded(linear(c[i]) * gain) } }
            val high = s("highlights")
            val low = s("shadows")
            if (high != 0.0 || low != 0.0) {
                val y = luma(c[0], c[1], c[2]).coerceIn(0.0, 1.0)
                val k = 1 + 0.9 * low * (1 - y) * (1 - y) * (1 - y) + 0.9 * high * (1 - y) * y * y
                for (i in 0..2) c[i] *= k
            }
            s("blackPoint").let { if (it != 0.0) { val p = 0.12 * it; for (i in 0..2) c[i] = (c[i] - p) / (1 - p) } }
            s("contrast").let { if (it != 0.0) for (i in 0..2) { val x = c[i].coerceIn(0.0, 1.0); c[i] += 0.8 * it * x * (1 - x) * (2 * x - 1) } }
            val warm = s("warmth")
            val tint = s("tint")
            if (warm != 0.0 || tint != 0.0) {
                val r = (1 + 0.16 * warm) * (1 + 0.06 * tint)
                val g = 1 - 0.1 * tint
                val b = (1 - 0.2 * warm) * (1 + 0.06 * tint)
                val n = luma(r, g, b)
                c[0] *= r / n; c[1] *= g / n; c[2] *= b / n
            }
            val sat = s("saturation")
            val vib = s("vibrance")
            if (sat != 0.0 || vib != 0.0) {
                val y = luma(c[0], c[1], c[2])
                val much = (max(c[0], max(c[1], c[2])) - min(c[0], min(c[1], c[2]))).coerceIn(0.0, 1.0)
                val k = (1 + sat) * (1 + 0.9 * vib * (1 - much))
                for (i in 0..2) c[i] = y + (c[i] - y) * k
            }
        }

        /** What Auto sets, from how light the photo is. @param lights how many points there are of each of 256 lightnesses, dark first */
        fun auto(lights: IntArray): Map<String, Double> {
            val all = lights.sumOf { it.toLong() }.toDouble()
            if (lights.size != 256 || all <= 0) return emptyMap()
            fun at(share: Double): Int { var n = 0L; for (i in 0..255) { n += lights[i]; if (n >= share * all) return i }; return 255 }
            fun between(a: Int, b: Int) = (a until b).sumOf { lights[it].toLong() } / all
            // As JavaScript rounds: halves go up.
            fun whole(v: Double) = kotlin.math.floor(v + 0.5)
            val low = at(0.005)
            val mid = at(0.5).coerceIn(8, 247)
            val high = at(0.995)
            return linkedMapOf(
                "brightness" to whole((log2(linear(0.48) / linear(mid / 255.0)) / 1.4 * 45).coerceIn(-35.0, 45.0)),
                "contrast" to whole(((215 - (high - low)) / 4.0).coerceIn(0.0, 30.0)),
                "highlights" to 0.0 - whole((between(244, 256) * 400).coerceIn(0.0, 40.0)),
                "shadows" to whole((between(0, 40) * 80).coerceIn(0.0, 35.0)),
                "blackPoint" to whole((low / 255.0 / 0.12 * 60).coerceIn(0.0, 50.0)),
                "vibrance" to 12.0,
            ).filterValues { it != 0.0 }
        }
    }
}
