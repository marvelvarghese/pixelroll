package app.pixelroll.android.wall

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One photo, large: it comes out of its place on the wall, and goes back there. */
@Stable
class ViewState(private val scope: CoroutineScope, calm: () -> Boolean, private val feel: (Feel) -> Unit) {
    var open by mutableStateOf(false)
        private set
    /** On its way back, it does not take fingers any more. */
    var leaving by mutableStateOf(false)
        private set
    var shots by mutableStateOf<List<Shot>>(emptyList())
        private set
    var at by mutableIntStateOf(0)
        private set
    val shot: Shot? get() = shots.getOrNull(at)
    private var wall: WallState? = null

    /** The buttons are out of the way. */
    var bare by mutableStateOf(false)
        private set
    private var wasBare = false
    var plays by mutableStateOf(false)
    val zoomed get() = body[S] > 1.02f
    val detailed get() = body[I] > 0.5f

    var window = Size(1f, 1f)
    /** How large a unit is, for distances that are the same on every phone. */
    var unit = 1f
    /** How much of the photo's part stays above the details. */
    var above = 0f
    /** The strip at the bottom, as lines in the window. */
    var strip = 0f..0f
    val gap get() = 20 * unit
    val pitch get() = 30 * unit

    internal val body = Body(scope, calm, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 0f, 0f, 0f).also { for (i in listOf(X, Y, T)) it.near[i] = 0.3f; it.near[F] = 0.004f }
    /** What is cut off on each side while it is as large as its tile, in the photo's own fitted size. */
    internal var cut = Offset.Zero

    internal fun fit(s: Shot) = fitIn(s.ratio, window)
    private class Place(val x: Float, val y: Float, val s: Float, val cut: Offset)
    private fun placeOf(r: Rect, s: Shot): Place {
        val f = fit(s)
        val k = maxOf(r.width / f.width, r.height / f.height)
        return Place(r.center.x - window.width / 2, r.center.y - window.height / 2, k, Offset((f.width - r.width / k) / 2, (f.height - r.height / k) / 2))
    }

    fun open(from: WallState, i: Int) {
        val p = from.plan ?: return
        wall = from
        shots = p.shots
        at = i
        bare = false
        wasBare = false
        plays = false
        leaving = false
        val s = p.shots[i]
        val b = placeOf(from.place(s.key) ?: Rect(Offset(window.width / 2, window.height / 2), 1f), s)
        cut = b.cut
        from.hidden = s.key
        open = true
        body[X] = b.x; body[Y] = b.y; body[S] = b.s; body[C] = if (b.cut.x > 0.5f || b.cut.y > 0.5f) 1f else 0f
        body[B] = 0f; body[I] = 0f; body[T] = 0f; body[H] = 0f; body[F] = i.toFloat(); body[D] = 0f
        body.to(Spring.Zoom, X to 0f, Y to 0f, S to 1f, C to 0f, B to 1f, H to 1f)
    }

    /** Opened without a wall behind it, or on photos the wall does not have. */
    fun open(all: List<Shot>, i: Int, from: WallState? = null) {
        wall = from
        shots = all
        at = i
        bare = false
        plays = false
        leaving = false
        open = true
        body[X] = 0f; body[Y] = 0f; body[S] = 0.9f; body[C] = 0f; body[B] = 0f; body[I] = 0f; body[T] = 0f; body[H] = 0f; body[F] = i.toFloat(); body[D] = 0f
        body.to(Spring.Zoom, S to 1f, B to 1f, H to 1f)
    }

    fun close(speed: Offset = Offset.Zero) {
        if (!open || leaving) return
        plays = false
        leaving = true
        val s = shot
        val w = wall
        if (s != null) w?.reveal(s.key)
        val r = s?.let { w?.place(it.key) }
        val there = if (s == null || r == null) body.to(Spring.Zoom, B to 0f, H to 0f, S to 0.8f, I to 0f) else {
            w?.hidden = s.key
            val b = placeOf(r, s)
            cut = b.cut
            body.to(Spring.Zoom, X to b.x, Y to b.y, S to b.s, C to 1f, B to 0f, H to 0f, I to 0f, T to 0f, D to 0f, speed = mapOf(X to speed.x, Y to speed.y))
        }
        scope.launch {
            there.await()
            // A pinch may have caught it on the way.
            if (leaving) { open = false; leaving = false; w?.hidden = null }
        }
    }
    /** Gone at once, as when its wall is left. */
    fun drop() { open = false; leaving = false; wall?.hidden = null; wall = null }

    /** The photos behind it are others now: one was deleted, or came back. */
    fun now(all: List<Shot>) {
        val key = shot?.key ?: return
        val i = all.indexOfFirst { it.key == key }
        if (i >= 0) { shots = all; at = i; body[F] = i.toFloat(); return }
        // This one is gone: the next takes its place, or the one before it.
        if (all.isEmpty()) return close()
        val next = at.coerceAtMost(all.lastIndex)
        shots = all
        at = next
        body[T] = (window.width + gap) * 0.5f
        body[X] = 0f; body[Y] = 0f; body[S] = 1f; body[F] = next.toFloat()
        body.to(Spring.Page, T to 0f)
        wall?.hidden = shots[next].key
        wall?.reveal(shots[next].key)
    }

    /** Another in the place of the one that is shown, as the next of a stack. */
    fun swap(s: Shot) { shots = shots.toMutableList().also { it[at] = s }; plays = false }

    fun go(i: Int, by: Float = 0f, strip: Boolean = false): Boolean {
        if (i !in shots.indices || i == at) return false
        plays = false
        val d = i - at
        at = i
        wall?.hidden = shots[i].key
        wall?.reveal(shots[i].key)
        val t = body[T]
        body[X] = 0f; body[Y] = 0f; body[S] = 1f
        if (strip) body[T] = 0f else {
            body[T] = t + d * (window.width + gap)
            body.to(Spring.Page, T to 0f, F to i.toFloat(), speed = mapOf(T to by))
        }
        return true
    }

    private fun bounds(s: Float): Offset { val f = fit(shot!!); return Offset(maxOf(0f, (f.width * s - window.width) / 2), maxOf(0f, (f.height * s - window.height) / 2)) }
    /** A photo's own size on this screen, where it is known. */
    var trueSize: (Shot) -> Float? = { null }
    private fun stops(): List<Float> { val f = fit(shot!!); return listOfNotNull(maxOf(window.width / f.width, window.height / f.height), trueSize(shot!!)?.div(f.width), MOST).filter { it > 1.05f } }

    /** How much larger it is, said for a moment. */
    var says by mutableStateOf<Float?>(null)
        private set
    private var saying: Job? = null
    private fun say(s: Float) { says = s; saying?.cancel(); saying = scope.launch { delay(700); says = null } }

    fun bare(on: Boolean) { if (on == bare) return; bare = on; body.to(Spring.Page, D to if (on) 1f else 0f) }

    fun pinch(mid: Offset): Pinch? {
        if (body[I] > 0.4f || shot == null) return null
        leaving = false
        plays = false
        val s0 = body[S]
        val from = Offset(body[X], body[Y])
        val middle = Offset(window.width / 2, window.height / 2)
        val f0 = mid - middle
        body.hold(S, X, Y, T)
        body[T] = 0f
        body.to(Spring.Zoom, C to 0f, B to 1f, H to 1f)
        var last = s0
        bare(true)
        return object : Pinch {
            override fun move(by: Float, mid: Offset) {
                var s = s0 * by
                if (s > MOST) s = MOST * (1 + 0.35f * (1 - MOST / s))
                if (s < 1) s = 1 - (1 - s) * 0.75f
                val k = s / s0
                val f = mid - middle
                body[X] = f.x - (f0.x - from.x) * k
                body[Y] = f.y - (f0.y - from.y) * k
                body[S] = s
                if (s < 1) body[B] = (1 - (1 - s) * 2.2f).coerceIn(0f, 1f)
                for (q in stops()) if ((last - q) * (s - q) < 0) feel(Feel.ZOOM_STOP)
                last = s
                say(s)
            }
            override fun end() { if (body[S] < 0.8f) close() else settle() }
        }
    }

    private fun settle(speed: Offset = Offset.Zero) {
        val s = body[S].coerceIn(1f, MOST)
        val k = s / body[S]
        val b = bounds(s)
        if (s == 1f) bare(wasBare)
        body.to(Spring.Page, S to s, X to (body[X] * k + speed.x * 0.18f).coerceIn(-b.x, b.x), Y to (body[Y] * k + speed.y * 0.18f).coerceIn(-b.y, b.y), B to 1f, speed = mapOf(X to speed.x, Y to speed.y))
    }

    private fun twice(p: Offset) {
        if (body[S] > 1.05f) { bare(false); wasBare = false; body.to(Spring.Zoom, S to 1f, X to 0f, Y to 0f); return }
        val s = maxOf(2.4f, stops().firstOrNull() ?: 1f).coerceAtMost(MOST)
        val b = bounds(s)
        val f = p - Offset(window.width / 2, window.height / 2)
        bare(true)
        say(s)
        body.to(Spring.Zoom, S to s, X to (f.x * (1 - s)).coerceIn(-b.x, b.x), Y to (f.y * (1 - s)).coerceIn(-b.y, b.y))
    }

    private var tapped: Pair<Offset, Long>? = null
    private var single: Job? = null
    /** Where the finger touched just before, for a second tap or a slide after it. */
    private fun again(p: Offset, within: Long) = tapped?.let { (q, t) -> System.nanoTime() / 1_000_000 - t < within && (p - q).getDistance() < 40 * unit } == true

    internal val hands = object : Hands {
        override fun down(at: Offset) { if (body[S] > 1.02f) body.hold(X, Y, S) }
        override fun tap(at: Offset) {
            if (again(at, 300)) { single?.cancel(); tapped = null; if (body[I] < 0.5f) twice(at); return }
            tapped = at to System.nanoTime() / 1_000_000
            single?.cancel()
            single = scope.launch {
                delay(260)
                if (body[I] > 0.5f) details(false) else { bare(!bare); wasBare = bare }
            }
        }
        override fun held(at: Offset): Drag? = null
        override fun pinch(mid: Offset) = this@ViewState.pinch(mid)
        override fun drag(from: Offset, by: Offset): Drag? {
            if (shot == null || leaving) return null
            val across = abs(by.x) > abs(by.y)
            if (!bare && body[I] < 0.02f && from.y in strip && across) return alongStrip()
            // Tap, tap and slide: one finger zooms, down is closer.
            if (!across && body[S] < 1.02f && again(from, 420)) {
                single?.cancel()
                tapped = null
                val z = pinch(from) ?: return null
                return object : Drag {
                    override fun move(total: Offset, at: Offset) = z.move(exp(total.y / (160 * unit)), from)
                    override fun end(speed: Offset, cancelled: Boolean) = z.end()
                }
            }
            if (body[S] > 1.02f) return pan()
            if (body[I] > 0.02f || (!across && by.y < 0)) return if (across) null else pullUp()
            return if (across) turn() else pullDown()
        }
    }

    private fun alongStrip() = object : Drag {
        val from = body[F]
        var last = at
        override fun move(total: Offset, at: Offset) {
            val f = (from - total.x / pitch).coerceIn(-0.4f, shots.size - 0.6f)
            body[F] = f
            val i = f.roundToInt().coerceIn(0, shots.lastIndex)
            if (i != last) { last = i; go(i, strip = true); feel(Feel.SCRUB) }
        }
        override fun end(speed: Offset, cancelled: Boolean) { body.to(Spring.Page, F to at.toFloat()) }
    }

    private fun pan(): Drag {
        body.hold(X, Y)
        val from = Offset(body[X], body[Y])
        return object : Drag {
            fun soft(q: Float, m: Float) = if (abs(q) <= m) q else q.sign * (m + gives(abs(q) - m, window.width) * 0.9f)
            override fun move(total: Offset, at: Offset) { val b = bounds(body[S]); body[X] = soft(from.x + total.x, b.x); body[Y] = soft(from.y + total.y, b.y) }
            override fun end(speed: Offset, cancelled: Boolean) {
                // Past its edge the next photo comes.
                val over = abs(body[X]) - bounds(body[S]).x
                if (over > 70 * unit && abs(speed.x) > 200 * unit && go(at - body[X].sign.toInt(), speed.x)) { bare(false); return }
                settle(speed)
            }
        }
    }

    private fun pullUp(): Drag {
        val from = body[I]
        val long = 420 * unit
        return object : Drag {
            override fun move(total: Offset, at: Offset) {
                var i = from - total.y / long
                if (i > 1) i = 1 + gives((i - 1) * long, window.height) / long * 0.5f
                body[I] = i.coerceAtLeast(0f)
                body[H] = 1 - (i * 2).coerceIn(0f, 1f)
            }
            override fun end(speed: Offset, cancelled: Boolean) = details(if (speed.y < -300 * unit) true else if (speed.y > 300 * unit) false else body[I] > 0.5f, -speed.y / long)
        }
    }

    private fun turn(): Drag {
        body.hold(T)
        val from = body[T]
        return object : Drag {
            override fun move(total: Offset, at: Offset) {
                val t = from + total.x
                body[T] = if ((t > 0 && this@ViewState.at == 0) || (t < 0 && this@ViewState.at == shots.lastIndex)) gives(t, window.width) else t
            }
            override fun end(speed: Offset, cancelled: Boolean) {
                val far = body[T] + speed.x * 0.16f
                val d = if (cancelled) 0 else if (far < -window.width * 0.45f) 1 else if (far > window.width * 0.45f) -1 else 0
                if (d == 0 || !go(at + d, speed.x)) body.to(Spring.Page, T to 0f, speed = mapOf(T to speed.x))
            }
        }
    }

    private fun pullDown() = object : Drag {
        var past = false
        override fun move(total: Offset, at: Offset) {
            val q = maxOf(0f, total.y) / unit
            body[X] = total.x; body[Y] = total.y
            body[S] = 1 - (q / 1100).coerceAtMost(0.42f)
            body[B] = (1 - q / 330).coerceIn(0f, 1f)
            body[H] = (1 - q / 90).coerceIn(0f, 1f)
            if ((q > 96) != past) { past = q > 96; if (past) feel(Feel.DROP) }
        }
        override fun end(speed: Offset, cancelled: Boolean) {
            if (!cancelled && ((past && speed.y > -200 * unit) || speed.y > 650 * unit)) { if (!past) feel(Feel.DROP); close(speed) }
            else body.to(Spring.Zoom, X to 0f, Y to 0f, S to 1f, B to 1f, H to 1f, speed = mapOf(X to speed.x, Y to speed.y))
        }
    }

    fun details(on: Boolean = body[I] < 0.5f, speed: Float = 0f) {
        if (on) { bare(false); plays = false }
        body.to(Spring.Sheet, I to if (on) 1f else 0f, H to if (on) 0f else 1f, X to 0f, Y to 0f, S to 1f, speed = mapOf(I to speed))
    }

    // Android's own back gesture: the photo leaves the edge with the finger, and lands in its place.
    private var gone = false
    fun backMoves(share: Float, left: Boolean, dy: Float) {
        if (body[S] > 1.02f || body[I] > 0.02f || leaving) return
        val s = if (left) 1 else -1
        val q = share * 260
        body[X] = s * q * 0.35f * unit; body[Y] = dy * 0.35f
        body[S] = 1 - (q / 700).coerceAtMost(0.3f)
        body[B] = (1 - q / 330).coerceIn(0f, 1f)
        body[H] = (1 - q / 90).coerceIn(0f, 1f)
        gone = true
    }
    fun backStays() { if (gone) body.to(Spring.Zoom, X to 0f, Y to 0f, S to 1f, B to 1f, H to 1f); gone = false }
    fun back() {
        gone = false
        if (body[I] > 0.5f) details(false) else if (body[S] > 1.02f) { bare(false); body.to(Spring.Zoom, S to 1f, X to 0f, Y to 0f) } else close()
    }

    companion object {
        const val MOST = 6f
        // The numbers of `body`: place, scale, cut to the tile, ground, details, turning, buttons, strip, dark.
        internal const val X = 0
        internal const val Y = 1
        internal const val S = 2
        internal const val C = 3
        internal const val B = 4
        internal const val I = 5
        internal const val T = 6
        internal const val H = 7
        internal const val F = 8
        internal const val D = 9
    }
}
