package app.pixelroll.engine

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchTest {
    private val berlin = ZoneId.of("Europe/Berlin")
    private fun Search.between() = time(berlin)!!.let { Instant.ofEpochMilli(it.first).toString() to Instant.ofEpochMilli(it.last + 1).toString() }

    @Test fun `nothing asked is nothing looked for`() {
        assertTrue(Search().empty)
        assertTrue(Search(words = "  ").empty)
        assertFalse(Search(kind = Search.Kind.VIDEOS).empty)
        assertNull(Search().time(berlin))
    }

    @Test fun `a month and a year begin and end at midnight here`() {
        assertEquals("2026-02-28T23:00:00Z" to "2026-03-31T22:00:00Z", Search(year = 2026, month = 3).between())
        assertEquals("2025-12-31T23:00:00Z" to "2026-12-31T23:00:00Z", Search(year = 2026).between())
        assertEquals("2026-11-30T23:00:00Z" to "2026-12-31T23:00:00Z", Search(year = 2026, month = 12).between())
    }

    @Test fun `each word is looked for by itself, and the question survives being kept`() {
        val s = Search(" Red  boat red ", place = Place("NP", "Nepal", "Bagmati", "Kathmandu"), camera = "Pixel 8", kind = Search.Kind.PHOTOS)
        assertEquals(listOf("red", "boat"), s.parts)
        assertEquals(s, json.decodeFromString(Search.serializer(), json.encodeToString(Search.serializer(), s)))
    }
}
