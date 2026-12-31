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
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The samples that the website and the iPhone app are tested with as well. */
class TidyingTest {
    private val all = json.parseToJsonElement(File("../../../packages/contracts/photo-tidy/samples.json").readText()).jsonObject
    private val now = all.getValue("now").jsonPrimitive.long
    private val today = all.getValue("today").jsonPrimitive.int
    private fun of(name: String) = all.getValue(name).jsonArray.map { it.jsonObject }
    private fun JsonObject.s(k: String) = this[k]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content
    private fun JsonObject.is_(k: String) = this[k]?.jsonPrimitive?.boolean ?: false
    private fun JsonObject.n(k: String) = getValue(k).jsonPrimitive.double
    private fun ints(e: JsonElement) = e.jsonArray.map { it.jsonPrimitive.int }.toIntArray()
    private fun words(e: JsonElement?) = (e as? JsonArray)?.map { it.jsonPrimitive.content }.orEmpty()
    private fun small(e: JsonElement?) = (e as? JsonObject)?.let { SmallPicture(ints(it.getValue("light")), ints(it.getValue("colour"))) }
    private fun point(e: JsonElement?) = (e as? JsonObject)?.let { Point(it.n("lat"), it.n("lon")) }
    private fun several(e: JsonElement) = e.jsonArray.map { it.jsonObject.let { g -> Several(g.s("best")!!, words(g["others"])) } }

    @Test fun `the same is offered as anywhere`() {
        for (o in of("tidy")) {
            val photos = o.getValue("photos").jsonArray.map { it.jsonObject }.map { p ->
                Loose(p.s("key")!!, p.getValue("takenAt").jsonPrimitive.long, p.getValue("width").jsonPrimitive.int, p.getValue("height").jsonPrimitive.int, p.getValue("bytes").jsonPrimitive.long, p.s("checksum"), small(p["small"]), p.s("sharp")?.toDouble(),
                    p.is_("video"), p.is_("screenshot"), p.is_("received"), p.is_("kept"))
            }
            val to = o.getValue("to").jsonObject
            val got = Tidying.find(photos.shuffled(), now, words(o["keep"]).toSet())
            assertEquals(o.s("name"), Untidy(several(to.getValue("copies")), several(to.getValue("alike")), words(to["screenshots"]), words(to["blurry"])), got)
            assertEquals(got.count, got.offered.size)
        }
    }
    @Test fun `as much alike and as sharp as anywhere`() {
        for (o in of("likeness")) assertEquals(o.n("to"), small(o["a"])!!.likeness(small(o["b"])!!), 0.0005)
        val o = all.getValue("sharpness").jsonObject
        val w = o.getValue("width").jsonPrimitive.int
        val h = o.getValue("height").jsonPrimitive.int
        for (s in o.getValue("soft").jsonArray.map { it.jsonObject }) {
            val (across, down) = ints(s.getValue("by")).toList()
            assertEquals(s.s("name"), s.n("to"), Tidying.sharpness(softer(ints(o.getValue("light")), w, h, across, down), w, h)!!, 0.0005)
        }
        assertEquals(null, Tidying.sharpness(IntArray(w * h) { 80 }, w, h))
    }
    private fun softer(p: IntArray, w: Int, h: Int, across: Int, down: Int): IntArray {
        var now = p.map { it.toDouble() }
        repeat(3) {
            for ((reach, dx, dy) in listOf(Triple(across, 1, 0), Triple(down, 0, 1))) {
                val from = now
                if (reach > 0) now = from.indices.map { i -> (-reach..reach).sumOf { k -> from[(i / w + k * dy).coerceIn(0, h - 1) * w + (i % w + k * dx).coerceIn(0, w - 1)] } / (2 * reach + 1) }
            }
        }
        return IntArray(p.size) { Math.floor(now[it] + 0.5).toInt() }
    }
    @Test fun `the same journeys as anywhere`() {
        for (o in of("trips")) {
            val photos = o.getValue("photos").jsonArray.map { it.jsonObject }.map { p -> Taken(p.s("key")!!, p.getValue("takenAt").jsonPrimitive.long, p.getValue("day").jsonPrimitive.int, point(p["place"]), p.s("town"), p.s("country"), p.is_("screenshot")) }
            val answered = (o["answered"] as? JsonArray)?.map { it.jsonObject.let { a -> a.getValue("firstDay").jsonPrimitive.int to a.getValue("lastDay").jsonPrimitive.int } }.orEmpty()
            val to = o.getValue("to").jsonArray.map { it.jsonObject }.map { t -> Trip(t.getValue("firstDay").jsonPrimitive.int, t.getValue("lastDay").jsonPrimitive.int, words(t["photos"]), words(t["maybe"]), t.s("town"), words(t["countries"])) }
            assertEquals(o.s("name"), to, Trips.find(photos.shuffled(), today, answered))
        }
        for (o in of("kilometres")) assertEquals(o.n("to"), point(o["a"])!!.kilometres(point(o["b"])!!), 0.01)
    }
    @Test fun `it asks for a minute once a week at most`() {
        val day = 86_400_000L
        assertTrue(Tidying.worthANudge(20, now, null))
        assertTrue(Tidying.worthANudge(20, now, now - 7 * day))
        assertFalse(Tidying.worthANudge(20, now, now - 6 * day))
        assertFalse(Tidying.worthANudge(19, now, null))
    }
}
