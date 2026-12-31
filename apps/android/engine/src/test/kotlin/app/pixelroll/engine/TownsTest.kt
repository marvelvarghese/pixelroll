package app.pixelroll.engine

import java.security.MessageDigest
import java.util.Locale
import kotlin.math.floor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TownsTest {
    private fun at(lat: Double, lon: Double) = Towns.here.nearest(lat to lon)

    @Test fun `a photo is named by its town, or by the city that it is as good as inside`() {
        assertEquals(Town("Kathmandu", "Bagmati Province", "NP"), at(27.7172, 85.324))
        assertEquals(Town("Thrissur", "Kerala", "IN"), at(10.5276, 76.2144))
        assertEquals("not its parish", "Lisbon", at(38.7167, -9.1303)!!.city)
        assertEquals(Town("Singapore", null, "SG"), at(1.29, 103.85))
        for ((lat, lon) in listOf(0.0 to 0.0, 90.0 to 0.0, -16.8 to -179.95, 91.0 to 0.0, Double.NaN to 0.0)) assertNull("$lat $lon", at(lat, lon))
    }

    /** 4,000 places from everywhere, and the sum of what packages/places says of them. */
    @Test fun `it says the same as the server`() {
        var seed = 7L
        fun next(): Double { seed = seed * 16807 % 2147483647; return seed / 2147483647.0 }
        val said = (1..4000).map { at(floor(next() * 13000 - 6000) / 100, floor(next() * 36000 - 18000) / 100)?.run { "$city|${state.orEmpty()}|$country" } ?: "-" }
        assertEquals(610, said.count { it != "-" })
        assertEquals("f3bf94b569e29cb4b156b65828fd532719db7934", MessageDigest.getInstance("SHA-1").digest(said.joinToString("\n").toByteArray()).joinToString("") { "%02x".format(it) })
    }

    @Test fun `what is compared has no marks and no capitals`() {
        assertEquals("zurich 2026", plain("Zürich 2026"))
        assertEquals("a script without capitals stays as it is", "തൃശ്ശൂർ", plain("തൃശ്ശൂർ"))
        assertEquals("India", countryName("IN", Locale.ENGLISH))
        assertEquals("not a country", "??", countryName("??", Locale.ENGLISH))
    }
}
