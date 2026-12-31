package app.pixelroll.android.wall

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.util.VelocityTracker

/** One finger that moves something. */
interface Drag {
    /** @param total since it touched. */
    fun move(total: Offset, at: Offset)
    /** @param speed in pixels a second. */
    fun end(speed: Offset, cancelled: Boolean)
}

/** Two fingers. */
interface Pinch {
    /** @param by their distance now, as a share of what it was. */
    fun move(by: Float, mid: Offset)
    fun end()
}

/** What a place does with fingers. One finger is a tap, held or drawn; two are a pinch, also when the second comes late. */
interface Hands {
    fun down(at: Offset) {}
    fun tap(at: Offset) {}
    /** Null leaves the finger to a drag. */
    fun held(at: Offset): Drag? = null
    fun drag(from: Offset, by: Offset): Drag? = null
    fun pinch(mid: Offset): Pinch? = null
}

const val HELD_MS = 430L

/** @param hands asked anew for each touch. */
suspend fun PointerInputScope.hands(hands: () -> Hands) = awaitEachGesture {
    val h = hands()
    val first = awaitFirstDown(requireUnconsumed = false)
    if (first.isConsumed) return@awaitEachGesture
    val start = first.position
    h.down(start)
    val speed = VelocityTracker().apply { addPosition(first.uptimeMillis, start) }
    val slop = viewConfiguration.touchSlop
    var id = first.id
    var last = first.uptimeMillis
    var one: Drag? = null
    var two: Pinch? = null
    var moved = false
    /** It stayed long enough: then it is no tap any more, whether something came of it or not. */
    var held = false
    /** After a pinch the finger that stays does nothing. */
    var after = false
    var far = 1f
    try {
        while (true) {
            val e = if (moved || held) awaitPointerEvent() else withTimeoutOrNull((HELD_MS - (last - first.uptimeMillis)).coerceAtLeast(1)) { awaitPointerEvent() }
            if (e == null) {
                held = true
                one = h.held(start)
                continue
            }
            last = e.changes.first().uptimeMillis
            // Somebody else has it, as a button under the finger.
            if (e.changes.any { it.isConsumed }) return@awaitEachGesture
            val down = e.changes.filter { it.pressed }
            if (down.size >= 2 && !after) {
                val mid = (down[0].position + down[1].position) / 2f
                val apart = (down[0].position - down[1].position).getDistance().coerceAtLeast(24f * density)
                if (two == null) {
                    one?.end(Offset.Zero, true)
                    one = null
                    moved = true
                    far = apart
                    two = h.pinch(mid) ?: Nothing
                } else two.move(apart / far, mid)
                e.changes.forEach { it.consume() }
                continue
            }
            if (two != null) { two.end(); two = null; after = true }
            if (down.isEmpty()) {
                if (after) return@awaitEachGesture
                val up = e.changes.firstOrNull { it.id == id }
                if (moved || held) {
                    if (up != null) speed.addPosition(up.uptimeMillis, up.position)
                    one?.end(speed.calculateVelocity().let { Offset(it.x, it.y) }, false)
                    one = null
                } else h.tap(start)
                e.changes.forEach { it.consume() }
                return@awaitEachGesture
            }
            if (after) { e.changes.forEach { it.consume() }; continue }
            val c = down.first().also { id = it.id }
            speed.addPosition(c.uptimeMillis, c.position)
            val by = c.position - start
            if (!moved && by.getDistance() > slop) { moved = true; if (one == null) one = h.drag(start, by) }
            one?.let { it.move(by, c.position); c.consume() }
        }
    } finally {
        // Android took the finger away, as its back gesture does.
        one?.end(Offset.Zero, true)
        two?.end()
    }
}

private object Nothing : Pinch {
    override fun move(by: Float, mid: Offset) = Unit
    override fun end() = Unit
}
