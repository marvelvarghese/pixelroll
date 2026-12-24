package app.pixelroll.engine

import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchTest {
    private val berlin = ZoneId.of("Europe/Berlin")

    @Test fun `nothing asked is nothing sent`() {
        assertTrue(Search().empty)
        assertTrue(Search(words = "  ").empty)
        assertFalse(Search(kind = Search.Kind.VIDEOS).empty)
    }

    @Test fun `a month and a year begin and end at midnight here`() {
        assertEquals("""{"takenAfter":"2026-02-28T23:00:00Z","takenBefore":"2026-03-31T22:00:00Z"}""", Search(year = 2026, month = 3).filter(berlin).toString())
        assertEquals("""{"takenAfter":"2025-12-31T23:00:00Z","takenBefore":"2026-12-31T23:00:00Z"}""", Search(year = 2026).filter(berlin).toString())
        assertEquals("2026-12-31T23:00:00Z", Search(year = 2026, month = 12).filter(berlin)["takenBefore"].toString().trim('"'))
    }

    @Test fun `everything at once`() {
        val s = Search(" red  boat ", place = Place("NP", "Nepal", "Bagmati", "Kathmandu"), camera = "Pixel 8", kind = Search.Kind.PHOTOS)
        assertEquals("""{"query":"red  boat","country":"NP","state":"Bagmati","city":"Kathmandu","model":"Pixel 8","kinds":["image","raw","live"]}""", s.filter(berlin).toString())
        assertEquals("""{"country":"NP","state":"Bagmati"}""", Search(place = Place("NP", "Nepal", "Bagmati")).filter(berlin).toString())
        assertEquals("""{"country":"NP","city":"Kathmandu"}""", Search(place = Place("NP", "Nepal", null, "Kathmandu")).filter(berlin).toString())
        assertEquals("""{"favourite":true}""", Search(favourites = true).filter(berlin).toString())
        assertEquals(s, json.decodeFromString(Search.serializer(), json.encodeToString(Search.serializer(), s)))
    }
}
