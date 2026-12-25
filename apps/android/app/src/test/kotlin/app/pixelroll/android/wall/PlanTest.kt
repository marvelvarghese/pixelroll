package app.pixelroll.android.wall

import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanTest {
    private val zone = ZoneId.of("Europe/Lisbon")
    private val room = Room(1080f, 12f, 6f, 130f, 0f, 0f, 120f, 300f)
    private fun at(y: Int, m: Int, d: Int, h: Int) = ZonedDateTime.of(y, m, d, h, 0, 0, 0, zone).toInstant().toEpochMilli()
    private fun shots(times: List<Long>): List<Shot> { val day = Shot.days(zone); return times.mapIndexed { i, t -> Shot("a$i", t, day(t), fav = i % 9 == 4, ratio = if (i % 3 == 0) 0.75f else 1.5f) } }
    private fun many(n: Int): List<Shot> { val r = Random(5); var t = at(2026, 3, 30, 12); return shots(List(n) { t -= r.nextLong(0, 9_000_000); t }) }

    @Test fun `days, months and years, by the size of the photos`() {
        val all = shots(listOf(at(2026, 12, 23, 9), at(2026, 12, 23, 0), at(2026, 12, 22, 23), at(2026, 11, 30, 12), at(2025, 1, 1, 0)))
        val p = Plans(all, Taste(newestLast = false, sections = true), room)
        assertEquals(listOf(0 to 2, 2 to 3, 3 to 4, 4 to 5), p[1].sections.map { it.from to it.to })
        assertEquals(LocalDate.of(2026, 12, 22).toEpochDay().toInt(), p[1].sections[1].day)
        assertEquals(listOf(0 to 3, 3 to 4, 4 to 5), p[2].sections.map { it.from to it.to })
        assertEquals(listOf(0 to 4, 4 to 5), p[3].sections.map { it.from to it.to })
    }

    @Test fun `every photo has a place of its own, inside the window`() {
        val all = many(3000)
        for (newestLast in listOf(true, false)) for (sections in listOf(true, false)) for (large in listOf(true, false)) {
            val plans = Plans(all, Taste(newestLast, sections, large), room)
            for (size in 0 until plans.count) {
                val p = plans[size]
                assertEquals(all.size, p.size)
                assertEquals(if (newestLast) "a0" else "a2999", p.shots.last().key)
                for (i in 0 until p.size) {
                    val r = p.rect(i)
                    assertTrue(r.left >= -0.5f && r.right <= room.width + 0.5f && r.bottom <= p.height)
                    if (i % 7 == 0) assertEquals(i, p.at(r.center.x, r.center.y))
                }
            }
        }
    }

    @Test fun `50,000 photos are laid out in every size at once`() {
        val all = many(50_000)
        Plans(all, Taste(sections = true), room)
        val from = System.nanoTime()
        Plans(all, Taste(sections = true), room)
        assertTrue((System.nanoTime() - from) / 1e6 < 1500)
    }
}
