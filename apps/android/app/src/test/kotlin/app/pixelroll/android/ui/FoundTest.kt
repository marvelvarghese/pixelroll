package app.pixelroll.android.ui

import app.pixelroll.android.wall.Shot
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Test

class FoundTest {
    private fun shot(key: String, day: String, fav: Boolean = false) = LocalDate.parse(day).toEpochDay().let { Shot(key, it * 86_400_000, it.toInt(), fav = fav) }

    @Test fun `this day in earlier years, a few of each`() {
        val all = listOf(shot("now", "2026-12-25"), shot("day before", "2025-12-24")) + List(6) { shot("a$it", "2025-12-25") } + shot("b", "2021-12-25")
        assertEquals(listOf("a0", "a1", "a2", "a3", "b"), onThisDay(all, LocalDate.of(2026, 12, 25)).map { it.key })
    }

    @Test fun `the newest month that was not looked through, and no favourite`() {
        val all = listOf(shot("a", "2026-12-25"), shot("b", "2026-12-02", fav = true), shot("c", "2026-12-01"), shot("d", "2026-11-30"), shot("e", "2025-11-30"))
        assertEquals(listOf("a", "c"), toTidy(all, emptySet()).map { it.key })
        assertEquals(listOf("d"), toTidy(all, setOf("a", "c")).map { it.key })
        assertEquals(emptyList<String>(), toTidy(all, setOf("a", "c", "d", "e")).map { it.key })
    }
}
