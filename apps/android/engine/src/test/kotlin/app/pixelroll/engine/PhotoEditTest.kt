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
}
