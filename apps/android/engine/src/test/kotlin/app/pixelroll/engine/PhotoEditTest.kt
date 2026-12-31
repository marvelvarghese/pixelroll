package app.pixelroll.engine

import java.io.File
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The samples that the website and the iPhone app are tested with as well. */
class PhotoEditTest {
    private val all = json.parseToJsonElement(File("../../../packages/contracts/photo-edits/samples.json").readText()).jsonObject
    private fun of(name: String) = all.getValue(name).jsonArray.map { it.jsonObject }
    private val near = 0.0005
    private fun JsonObject.n(k: String) = getValue(k).jsonPrimitive.double
    private fun size(o: JsonObject) = o.getValue("size").jsonObject.let { PhotoEdit.Size(it.n("width"), it.n("height")) }
    private fun crop(e: JsonElement?) = (e as? JsonObject)?.let { c -> PhotoEdit.Crop(c.n("x"), c.n("y"), c.n("width"), c.n("height"), c.getValue("quarters").jsonPrimitive.int, c.getValue("mirror").jsonPrimitive.boolean, c.n("degrees")) }
    private fun same(name: String, a: PhotoEdit.Crop?, b: PhotoEdit.Crop?) {
        assertEquals(name, a == null, b == null)
        if (a == null || b == null) return
        for ((x, y) in listOf(a.x to b.x, a.y to b.y, a.width to b.width, a.height to b.height, a.degrees to b.degrees)) assertEquals(name, x, y, near)
        assertEquals(name, a.quarters to a.mirror, b.quarters to b.mirror)
    }

    @Test fun `what was written down anywhere reads as the same`() {
        for (o in of("read")) {
            val name = o.getValue("name").jsonPrimitive.content
            val got = PhotoEdit.read(o["from"], size(o))
            if (o["to"] is JsonNull) { assertNull(name, got); continue }
            val to = o.getValue("to").jsonObject
            assertEquals(name, to.getValue("version").jsonPrimitive.int, got!!.version)
            assertEquals(name, to.getValue("adjust").jsonObject.mapValues { it.value.jsonPrimitive.double }, got.adjust)
            assertEquals(name, (to["look"] as? JsonObject)?.let { PhotoEdit.Look(it.getValue("name").jsonPrimitive.content, it.n("strength")) }, got.look)
            same(name, crop(to["crop"]), got.crop)
            // Written down here, it is the same once more.
            assertEquals(name, got, PhotoEdit.read(json.parseToJsonElement(got.json().toString()), size(o)))
            assertEquals(name, got.none, got.json().size == 1)
            assertEquals(name, got.version == 3, got.newer)
        }
    }

    @Test fun `the same part stays`() {
        for (o in of("shape")) {
            val c = crop(o["crop"])
            val out = o.getValue("out").jsonObject
            assertEquals(PhotoEdit.Size(out.n("width"), out.n("height")), PhotoEdit.out(size(o), c))
            for (p in o.getValue("points").jsonArray.map { it.jsonObject }) {
                val (x, y) = PhotoEdit.source(size(o), c, p.n("u"), p.n("v"))
                val from = p.getValue("from").jsonObject
                assertEquals("$c", from.n("x"), x, near)
                assertEquals("$c", from.n("y"), y, near)
            }
        }
        for (o in of("fit")) same("fit", crop(o["to"]), PhotoEdit.fit(size(o), crop(o["crop"])!!))
    }

    @Test fun `each colour becomes the same`() {
        for (o in of("colour")) {
            val e = PhotoEdit.read(o["edit"], PhotoEdit.Size(4000.0, 3000.0))!!
            for (c in o.getValue("colours").jsonArray.map { it.jsonObject }) {
                val got = (c.getValue("from") as JsonArray).map { it.jsonPrimitive.double }.toDoubleArray().also(e::colour)
                c.getValue("to").jsonArray.forEachIndexed { i, v -> assertEquals("${e.json()} ${c["from"]}", v.jsonPrimitive.double, got[i], near) }
            }
        }
        for (o in of("vignette")) assertEquals(o.n("to"), PhotoEdit.vignette(size(o), o.n("much"), o.n("u"), o.n("v")), near)
    }

    @Test fun `Auto sets the same`() {
        for (o in of("auto")) {
            val lights = o.getValue("lights").jsonArray.map { it.jsonPrimitive.int }.toIntArray()
            assertEquals(o.getValue("to").jsonObject.mapValues { it.value.jsonPrimitive.double }, PhotoEdit.auto(lights))
        }
    }

    @Test fun `a cube of 33 is as good as the function itself`() {
        val e = PhotoEdit(adjust = mapOf("brightness" to 30.0, "contrast" to 40.0, "shadows" to 60.0, "warmth" to 25.0, "vibrance" to 50.0), look = PhotoEdit.Look("lateSun", 70.0))
        val n = 33
        val cube = e.cube(n)
        fun at(r: Int, g: Int, b: Int, i: Int) = cube[(b * n * n + g * n + r) * 3 + i].toDouble()
        var worst = 0.0
        for (k in 0 until 2000) {
            val c = doubleArrayOf((k * 37 % 256) / 255.0, (k * 91 % 256) / 255.0, (k * 149 % 256) / 255.0)
            val p = c.map { it * (n - 1) }
            val lo = p.map { minOf(it.toInt(), n - 2) }
            val f = p.mapIndexed { i, v -> v - lo[i] }
            val got = (0..2).map { i ->
                var v = 0.0
                for (z in 0..1) for (y in 0..1) for (x in 0..1) v += at(lo[0] + x, lo[1] + y, lo[2] + z, i) * (if (x == 1) f[0] else 1 - f[0]) * (if (y == 1) f[1] else 1 - f[1]) * (if (z == 1) f[2] else 1 - f[2])
                v
            }
            e.colour(c)
            for (i in 0..2) worst = maxOf(worst, kotlin.math.abs(got[i] - c[i]))
        }
        assertEquals("off by $worst", 0.0, worst, 0.02)
    }

    @Test fun `what is drawn lies where the format says it does`() {
        for (o in of("shape")) {
            val c = crop(o["crop"])
            val s = size(o)
            val w = PhotoEdit.way(s, c)
            val t = PhotoEdit.turned(s, c?.quarters ?: 0)
            for (p in o.getValue("points").jsonArray.map { it.jsonObject }) {
                val (x, y) = PhotoEdit.source(s, c, p.n("u"), p.n("v"))
                assertEquals("$c", p.n("u") * t.width * (c?.width ?: 1.0), w.x(x * s.width, y * s.height), 0.01)
                assertEquals("$c", p.n("v") * t.height * (c?.height ?: 1.0), w.y(x * s.width, y * s.height), 0.01)
            }
        }
    }

    @Test fun `a quarter turn and a mirror are of what is seen, whatever was done before`() {
        val s = PhotoEdit.Size(4000.0, 3000.0)
        for (o in of("shape")) {
            val c = crop(o["crop"]) ?: PhotoEdit.Crop()
            for ((u, v) in listOf(0.0 to 0.0, 0.2 to 0.7, 1.0 to 0.4)) {
                fun near(what: String, a: Pair<Double, Double>, b: Pair<Double, Double>) { assertEquals("$what $c", a.first, b.first, near); assertEquals("$what $c", a.second, b.second, near) }
                near("right", PhotoEdit.source(s, c, v, 1 - u), PhotoEdit.source(s, c.right(), u, v))
                near("flipped", PhotoEdit.source(s, c, 1 - u, v), PhotoEdit.source(s, c.flipped(), u, v))
            }
            same("four quarters", c, c.right().right().right().right())
            same("twice", c, c.flipped().flipped())
        }
    }

    @Test fun `a part that is drawn too far stops at the photo's edge`() {
        val s = PhotoEdit.Size(4000.0, 3000.0)
        val from = PhotoEdit.fit(s, PhotoEdit.Crop(degrees = 12.0))
        assertEquals(true, PhotoEdit.inside(s, from))
        val to = from.copy(x = from.x - 0.3)
        assertEquals(false, PhotoEdit.inside(s, to))
        val got = PhotoEdit.toward(s, from, to)
        assertEquals(true, PhotoEdit.inside(s, got) && got.x <= from.x && got.x > to.x)
        val free = PhotoEdit.Crop(0.2, 0.2, 0.5, 0.5)
        assertEquals(free, PhotoEdit.toward(s, PhotoEdit.Crop(), free))
        assertEquals("the edge itself", 0.0, PhotoEdit.toward(s, free, free.copy(x = -0.4)).x, 0.001)
    }

    @Test fun `a corner that is drawn takes two sides along, and a shape that was chosen stays one`() {
        val s = PhotoEdit.Size(4000.0, 3000.0)
        val c = PhotoEdit.Crop(0.2, 0.2, 0.6, 0.6)
        same("moved", PhotoEdit.Crop(0.4, 0.0, 0.6, 0.6), PhotoEdit.drawn(s, c, 0, 0, 0.7, -0.5, null))
        same("its lower right corner", PhotoEdit.Crop(0.2, 0.2, 0.5, 0.7), PhotoEdit.drawn(s, c, 1, 1, -0.1, 0.1, null))
        same("its top", PhotoEdit.Crop(0.2, 0.1, 0.6, 0.7), PhotoEdit.drawn(s, c, 0, -1, 0.3, -0.1, null))
        assertEquals("never nothing", 0.06, PhotoEdit.drawn(s, c, 1, 0, -5.0, 0.0, null).width, near)
        for ((sx, sy) in listOf(-1 to -1, 1 to 1, 1 to -1, 0 to 1, -1 to 0)) for (d in listOf(-0.9, -0.2, 0.05, 0.9)) {
            val got = PhotoEdit.drawn(s, PhotoEdit.shape(s, 1.0, 9.0), sx, sy, d, d, 1.0)
            assertEquals("a square at $sx $sy $d", 1.0, got.width * s.width / (got.height * s.height), 0.001)
            assertEquals(true, PhotoEdit.inside(s, got) && got.width > 0.05)
        }
    }

    private fun points(w: Int, h: Int, of: (Int, Int) -> Int) = ByteArray(w * h * 4) { i -> val p = i / 4; if (i % 4 == 3) -1 else (of(p % w, p / w) shr (16 - 8 * (i % 4))).toByte() }
    private fun toned(e: PhotoEdit, from: ByteArray, w: Int, h: Int) = ByteArray(from.size).also { to -> val t = Toner(e); for (y in 0 until h) t.row(from, w, h, y, 1, to, y * w * 4) }
    @Test fun `points become what their colour becomes, and edges stay under less noise`() {
        val w = 64
        val h = 48
        val many = points(w, h) { x, y -> ((x * 4) shl 16) or ((y * 5) shl 8) or ((x * y) and 255) }
        assertEquals("nothing done", many.toList(), toned(PhotoEdit(), many, w, h).toList())
        val e = PhotoEdit(adjust = mapOf("brightness" to -20.0, "contrast" to 30.0, "vibrance" to 40.0))
        val got = toned(e, many, w, h)
        for (p in 0 until w * h step 7) {
            val c = DoubleArray(3) { (many[p * 4 + it].toInt() and 255) / 255.0 }.also(e::colour)
            for (i in 0..2) assertEquals(c[i] * 255, (got[p * 4 + i].toInt() and 255).toDouble(), 3.0)
        }
        // Half dark, half light, with a little noise.
        val edge = points(w, h) { x, y -> ((if (x < w / 2) 40 else 200) + (x * 7 + y * 13) % 9).let { (it shl 16) or (it shl 8) or it } }
        val calm = toned(PhotoEdit(adjust = mapOf("noise" to 100.0)), edge, w, h)
        fun rough(b: ByteArray) = (0 until h).sumOf { y -> (1 until w / 2 - 2).sumOf { x -> kotlin.math.abs((b[(y * w + x) * 4].toInt() and 255) - (b[(y * w + x - 1) * 4].toInt() and 255)) } }
        assertEquals("less than half of it is left", true, rough(calm) * 2 < rough(edge))
        assertEquals("the edge is as sharp", true, (calm[(20 * w + w / 2) * 4].toInt() and 255) - (calm[(20 * w + w / 2 - 1) * 4].toInt() and 255) > 145)
        assertEquals("sharper, not softer", true, rough(toned(PhotoEdit(adjust = mapOf("sharpness" to 60.0)), edge, w, h)) > rough(edge))
        assertEquals(w * h, Toner.lights(edge, w * h).sum())
    }
}
