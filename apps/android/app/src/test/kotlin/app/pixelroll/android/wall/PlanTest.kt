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
    private val room = Room(1080f, 1f, 130f, 0f, 0f, 120f, 300f)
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

    @Test fun `small photos touch, large ones have a thin line between them, and rows go on in the next`() {
        val plans = Plans(many(3000), Taste(), room)
        assertEquals(listOf(1f, 1f, 0f, 0f, 0f), List(plans.count) { plans[it].gap })
        assertEquals(listOf(1, 3, 5, 9, 15), List(plans.count) { plans[it].columns })
        for (n in 1 until plans.count) {
            val p = plans[n]
            assertTrue(p.flows)
            assertEquals(room.width, p.cell * p.columns + p.gap * (p.columns - 1), 0.01f)
            for (i in 1 until p.size) {
                val a = p.rect(i - 1)
                val b = p.rect(i)
                if (b.top == a.top) assertEquals(a.right + p.gap, b.left, 0.01f)
                else { assertEquals(a.right + p.gap, b.left + room.width + p.gap, 0.01f); assertEquals(a.bottom + p.gap, b.top, 0.05f) }
            }
        }
        assertTrue(!plans[0].flows && !Plans(many(30), Taste(sections = true), room)[2].flows)
    }

    @Test fun `no size leaves the window empty`() {
        // 216 pixels a row at five across, 120 at nine, 72 at fifteen.
        fun far(n: Int) = Plans(many(n), Taste(), room).furthest(2400f)
        assertEquals(listOf(1, 1, 2, 2, 3, 3, 4), listOf(1, 50, 60, 180, 190, 495, 510).map(::far))
        Plans(many(510), Taste(), room).let { assertEquals("small ones go on to the edge", it[4].end, it[4].height, 0f); assertEquals(it[2].end + 420f, it[2].height, 0.01f) }
        for (n in listOf(60, 190, 510)) Plans(many(n), Taste(), room).let { assertTrue(it[it.furthest(2400f)].end > 2400f) }
    }

    @Test fun `the first photo is clear of the buttons at the top at every size, however many there are`() {
        val phone = room.copy(top = 200f)
        for (n in listOf(1, 12, 300, 5000)) for (last in listOf(true, false)) for (sections in listOf(true, false)) {
            val plans = Plans(many(n), Taste(newestLast = last, sections = sections), phone)
            for (size in 0 until plans.count) plans[size].let { p ->
                val first = if (sections) p.sections[0].y else (0 until p.size).minOf(p::top)
                assertEquals("$n at ${p.columns}, $last, $sections", 200f, first, 0f)
                assertEquals(0, p.at(p.rect(0).center.x, p.rect(0).center.y))
            }
        }
        // How far one can zoom out is a matter of the photos, not of that room.
        for (n in listOf(60, 190, 510)) assertEquals(Plans(many(n), Taste(), room).furthest(2400f), Plans(many(n), Taste(), phone).furthest(2400f))
    }

    @Test fun `50,000 photos are laid out in every size at once`() {
        val all = many(50_000)
        Plans(all, Taste(sections = true), room)
        val from = System.nanoTime()
        Plans(all, Taste(sections = true), room)
        assertTrue((System.nanoTime() - from) / 1e6 < 1500)
    }

    @Test fun `years and months have what somebody loves for a picture, and every photo is counted once`() {
        val all = (0 until 800).map { Shot("p$it", it * 86_400_000L, it, fav = it == 40) }
        val years = stretches(all, Reach.YEARS, 1)
        assertEquals(listOf(197000, 197100, 197200), years.map { it.key })
        assertEquals(listOf(365, 365, 70), years.map { it.count })
        assertEquals("p40", years[0].covers.single().key)
        val months = stretches(all.reversed(), Reach.MONTHS, 3)
        assertEquals(27, months.size)
        assertEquals(800, months.sumOf { it.count })
        assertEquals(197203, months[0].key)
        assertTrue(months.all { m -> m.covers.map { it.key }.toSet().size == 3 && m.covers.all { keyOf(it.day, Reach.MONTHS) == m.key } })
        assertEquals(0, stretches(emptyList(), Reach.YEARS, 1).size)
    }
}
