package app.pixelroll.engine

import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class EditsTest {
    private val berlin = ZoneId.of("Europe/Berlin")
    private val at = Instant.parse("2026-07-01T10:00:00Z")

    @Test fun `the clock is the one where the photo was taken, and this phone's where nobody knows`() {
        val five = LocalDateTime.parse("2026-07-01T15:45:00")
        assertEquals(Edits.Taken(five, ZoneOffset.of("+05:45")), Edits.taken(Details(localTime = "2026-07-01T15:45:00", timeZone = "+05:45"), at, berlin))
        assertEquals("summer in Berlin", Edits.Taken(five, ZoneOffset.of("+02:00")), Edits.taken(Details(localTime = "2026-07-01T15:45:00"), at, berlin))
        assertEquals(Edits.Taken(five, ZoneOffset.of("+05:45")), Edits.taken(Details(timeZone = "+05:45"), at, berlin))
        assertEquals(Edits.Taken(LocalDateTime.parse("2026-07-01T12:00:00"), ZoneOffset.of("+02:00")), Edits.taken(Details(), at, berlin))
        assertEquals("not a zone", ZoneOffset.of("+02:00"), Edits.taken(Details(timeZone = "Berlin"), at, berlin).offset)
    }
    @Test fun `it is sent with seconds and its zone`() {
        fun sent(local: String, zone: String) = Edits.date(Edits.Taken(LocalDateTime.parse(local), ZoneOffset.of(zone))).toString()
        assertEquals("""{"takenAt":"2026-07-01T15:45:00+05:45"}""", sent("2026-07-01T15:45:00", "+05:45"))
        assertEquals("""{"takenAt":"1912-01-02T03:04:05+00:00"}""", sent("1912-01-02T03:04:05", "Z"))
    }
    @Test fun `numbers are read as maps give them`() {
        assertEquals(Edits.Spot(27.7172, 85.324), Edits.spot(" 27.7172, 85.3240 "))
        assertEquals(Edits.Spot(-33.8568, 151.2153), Edits.spot("33.8568° S, 151.2153° E"))
        assertEquals(Edits.Spot(40.6892, -74.0445), Edits.spot("40.6892 -74.0445"))
        for (no in listOf("", "Kathmandu", "91, 0", "0, 181", "27.7172", "27,7172, 85,3240")) assertNull(no, Edits.spot(no))
    }
    @Test fun `nothing takes a thing away`() {
        assertEquals("""{"place":null}""", Edits.place(null).toString())
        assertEquals("""{"place":{"lat":1.5,"lon":2.0}}""", Edits.place(Edits.Spot(1.5, 2.0)).toString())
        assertEquals("""{"description":null}""", Edits.description("  ").toString())
        assertEquals("""{"description":"On the \"roof\""}""", Edits.description(" On the \"roof\" ").toString())
    }
}
