package app.pixelroll.engine

import org.junit.Assert.assertEquals
import org.junit.Test

class ChosenTest {
    private val key = { i: Int -> "p$i" }
    private fun Chosen.numbers() = keys.map { it.drop(1).toInt() }.sorted()

    @Test fun `a finger takes what it passes, and gives back what it leaves`() {
        val c = Chosen(setOf("p9")).hold(3, key)
        assertEquals(listOf(3, 9), c.numbers())
        assertEquals(listOf(3, 4, 5, 6, 9), c.drag(6, key).numbers())
        assertEquals(listOf(3, 4, 9), c.drag(6, key).drag(4, key).numbers())
        assertEquals(listOf(1, 2, 3, 9), c.drag(6, key).drag(1, key).numbers())
        // What was picked before is not lost by passing over it and back.
        assertEquals(listOf(3, 9), c.drag(12, key).drag(3, key).numbers())
    }

    @Test fun `held on a picked one, it puts back`() {
        val c = Chosen((1..6).map(key).toSet()).hold(3, key).drag(5, key)
        assertEquals(listOf(1, 2, 6), c.numbers())
        assertEquals(listOf(1, 2, 5, 6), c.drag(4, key).numbers())
    }

    @Test fun `one at a time, and without what is gone`() {
        val c = Chosen().toggle("p1").toggle("p2").toggle("p1")
        assertEquals(listOf(2), c.numbers())
        assertEquals(0, c.within(setOf("p1")).size)
        assertEquals(listOf(2), c.drag(9, key).numbers())
    }

    @Test fun `a list that changes under the finger does not end what it draws`() {
        val key = { i: Int -> "p$i" }
        val c = Chosen(setOf("old")).hold(2, key).within(setOf("p1", "p2", "p3", "new")) { if (it == "old") "new" else null }
        assertEquals(setOf("new", "p2"), c.keys)
        assertEquals(setOf("new", "p2", "p3"), c.drag(3, key).keys)
        assertEquals(setOf("new", "p2"), c.drag(3, key).drag(2, key).keys)
    }
}
