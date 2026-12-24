package app.pixelroll.android.ui

import app.pixelroll.android.data.Tile
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RowsTest {
    private val zone = ZoneId.of("Europe/Lisbon")
    private fun at(y: Int, m: Int, d: Int, h: Int) = ZonedDateTime.of(y, m, d, h, 0, 0, 0, zone).toInstant().toEpochMilli()
    private fun tile(t: Long) = Tile("a$t", 0, false, t, 0, true)

    @Test fun `days, rows and months`() {
        val r = Rows(listOf(at(2026, 12, 23, 9), at(2026, 12, 23, 8), at(2026, 12, 23, 0), at(2026, 12, 22, 23), at(2026, 11, 30, 12)).map(::tile), 2, zone)
        assertEquals(listOf(true, false, false, true, false, true, false), (0 until r.size).map(r::isDay))
        assertEquals(LocalDate.of(2026, 12, 23), r.day(0, zone))
        assertEquals(listOf(0..2, 3..3, 4..4), listOf(0, 3, 5).map(r::ofDay))
        assertEquals(listOf(0 to 2, 2 to 3), listOf(1, 2).map { r.start(it) to r.end(it) })
        assertEquals(LocalDate.of(2026, 11, 30), r.day(5, zone))
        assertEquals(listOf(0, 5), r.months.map { it.first })
        assertEquals(0, Rows(emptyList(), 4, zone).size)
    }

    @Test fun `every photo is in one row, whatever the days are like`() {
        val random = Random(5)
        for (columns in listOf(2, 3, 4, 7)) {
            var t = at(2026, 3, 30, 12)
            val tiles = List(20_000) { t -= random.nextLong(0, 9_000_000); tile(t) }
            val r = Rows(tiles, columns, zone)
            var next = 0
            for (n in 0 until r.size) {
                assertEquals(next, r.start(n))
                if (r.isDay(n)) { assertEquals(next, r.end(n)); continue }
                assertTrue(r.end(n) - next in 1..columns)
                next = r.end(n)
            }
            assertEquals(tiles.size, next)
            for (i in tiles.indices step 97) assertTrue(r.rowOf(i).let { r.start(it) <= i && i < r.end(it) && !r.isDay(it) })
        }
    }

    @Test fun `50,000 photos are laid out at once`() {
        var t = at(2026, 12, 23, 12)
        val tiles = List(50_000) { t -= 9_460_000; tile(t) }
        Rows(tiles, 4, zone)
        val from = System.nanoTime()
        Rows(tiles, 4, zone)
        assertTrue((System.nanoTime() - from) / 1e6 < 500)
    }
}
