package app.pixelroll.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WakesTest {
    private val now = 1_000_000L
    private val large = 200L
    private val small = Unsent(10, 0)
    private val big = Unsent(large + 1, 0)
    private val smallLater = Unsent(10, now + 5000)
    private val bigLater = Unsent(large + 1, now + 9000)

    /** Whether something comes back to this file. */
    private fun covers(w: Wake, f: Unsent, charger: Long?): Boolean = when (w) {
        Wake.Retry, Wake.Person -> true
        // A run at that time plans anew for all that are due later.
        is Wake.At -> w.time > now && (f.nextTry <= now && (charger == null || f.size <= charger) || w.time <= f.nextTry)
        Wake.Charger -> f.nextTry <= now && charger != null && f.size > charger
    }

    @Test fun `no file waits without something that comes back to it`() {
        val kinds = listOf(small, big, smallLater, bigLater)
        var looked = 0
        for (end in End.entries - End.OFF) for (charger in listOf(null, large)) for (some in 1 until (1 shl kinds.size)) {
            val files = kinds.filterIndexed { i, _ -> some shr i and 1 == 1 }
            val w = wakes(end, files, charger, now)
            for (f in files) {
                assertTrue("$end, charger $charger, $files: nothing for $f in $w", w.any { covers(it, f, charger) })
                looked++
            }
        }
        assertEquals(4 * 2 * 32, looked)
    }

    @Test fun `each waits for what it needs`() {
        assertEquals(setOf(Wake.At(now + 5000)), wakes(End.DONE, listOf(smallLater, bigLater), null, now))
        assertEquals(setOf(Wake.Charger), wakes(End.DONE, listOf(big), large, now))
        assertEquals(setOf(Wake.Charger, Wake.At(now + 5000)), wakes(End.DONE, listOf(big, smallLater), large, now))
        assertEquals(setOf(Wake.Retry), wakes(End.WAIT, listOf(small), null, now))
        assertEquals(setOf(Wake.Person), wakes(End.SIGNED_OUT, listOf(small), null, now))
    }

    @Test fun `nothing is arranged for nothing`() {
        for (end in listOf(End.DONE, End.OFF)) assertEquals(emptySet<Wake>(), wakes(end, emptyList(), large, now))
        assertEquals(emptySet<Wake>(), wakes(End.OFF, listOf(small), null, now))
    }
}
