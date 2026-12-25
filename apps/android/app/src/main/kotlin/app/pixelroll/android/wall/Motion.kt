package app.pixelroll.android.wall

import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.geometry.Offset
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** What a finger feels, by what happened. Which haptic that is on this phone is said in one place (Feels.kt). */
enum class Feel { LEVEL, ZOOM_STOP, DROP, SCRUB, HEART, HOLD, SECTIONS, SECTION, PICK, DELETE, UNDO, YEAR, BACK, DIAL, DIAL_ZERO, CHOOSE, SORT, ON, OFF, DONE }

val LocalFeel = staticCompositionLocalOf<(Feel) -> Unit> { {} }

/** Less movement was asked for in the phone's settings: what flies and grows changes at once, what follows a finger stays. */
val LocalCalm = staticCompositionLocalOf { false }

/** A spring as iPhone names them: how long it takes to answer, and how little it swings. */
class Spring(response: Float, val damping: Float) {
    val speed = (2 * PI / response).toFloat()
    val stiffness = speed * speed

    companion object {
        /** A photo or an album out of its tile, and back. */
        val Zoom = Spring(0.42f, 0.86f)
        val Page = Spring(0.42f, 0.94f)
        val Sheet = Spring(0.42f, 0.90f)
        /** What is left of a pinch. */
        val Sizes = Spring(0.38f, 0.95f)
        /** Photos coming, going, changing size. */
        val Room = Spring(0.46f, 0.88f)
        val Menu = Spring(0.32f, 0.76f)
        internal val Calm = Spring(0.10f, 1f)
    }
}

/**
 * Numbers that springs move and a finger can catch at any moment, each with the
 * speed it has. Read while drawing, only the drawing is done again.
 */
class Body(private val scope: CoroutineScope, private val calm: () -> Boolean, vararg start: Float) {
    private class Goal(val to: Float, val off: Float, val v: Float, val since: Long, val s: Spring) { var last = 0f }

    private val values = Array(start.size) { mutableFloatStateOf(start[it]) }
    private val speeds = FloatArray(start.size)
    private val goals = arrayOfNulls<Goal>(start.size)
    private var job: Job? = null
    private var waiting: CompletableDeferred<Boolean>? = null
    private var now = 0L
    /** How near is there, for each number: a scale needs less than a place. */
    val near = FloatArray(start.size) { 0.0009f }

    operator fun get(i: Int) = values[i].floatValue
    fun speed(i: Int) = speeds[i]
    fun moves(i: Int) = goals[i] != null
    val busy get() = goals.any { it != null }

    /** A finger says where it is. */
    operator fun set(i: Int, x: Float) { goals[i] = null; speeds[i] = 0f; values[i].floatValue = x; over(false) }
    /** Stays where it is just now. */
    fun hold(vararg which: Int) { for (i in which) { goals[i] = null; speeds[i] = 0f }; over(false) }

    /** True when it got there, false when something else came between. */
    fun to(s: Spring, vararg where: Pair<Int, Float>, speed: Map<Int, Float> = emptyMap()): Deferred<Boolean> {
        waiting?.complete(false)
        val mine = CompletableDeferred<Boolean>().also { waiting = it }
        for ((i, x) in where) goals[i] = Goal(x, this[i] - x, speed[i] ?: speeds[i], 0L, if (calm()) Spring.Calm else s).let { g -> if (job?.isActive == true && now != 0L) Goal(g.to, g.off, g.v, now, g.s) else g }
        if (job?.isActive != true) {
            now = 0L
            job = scope.launch {
                while (busy) withFrameNanos(::step)
                now = 0L
            }
        }
        return mine
    }

    private fun step(at: Long) {
        now = at
        for (i in goals.indices) {
            var g = goals[i] ?: continue
            if (g.since == 0L) { g = Goal(g.to, g.off, g.v, at, g.s); goals[i] = g }
            val t = (at - g.since) / 1e9f
            val w = g.s.speed
            val z = g.s.damping
            val x = if (z < 0.999f) {
                val q = w * sqrt(1 - z * z)
                exp(-z * w * t) * (g.off * cos(q * t) + (g.v + z * w * g.off) / q * sin(q * t))
            } else exp(-w * t) * (g.off + (g.v + w * g.off) * t)
            val dt = t - g.last
            if (dt > 0) speeds[i] = (g.to + x - this[i]) / dt
            g.last = t
            values[i].floatValue = g.to + x
            if ((t > 0.06f && abs(x) < near[i] && abs(speeds[i]) < near[i] * 24) || t > 3f) {
                values[i].floatValue = g.to
                speeds[i] = 0f
                goals[i] = null
            }
        }
        over(true)
    }

    private fun over(arrived: Boolean) {
        if (busy) return
        val w = waiting ?: return
        waiting = null
        w.complete(arrived)
    }
}

fun mix(a: Float, b: Float, t: Float) = a + (b - a) * t

/** How far something gives way that is pulled past its end. */
fun gives(by: Float, room: Float) = by.sign * (1 - 1 / (abs(by) * 0.55f / room + 1)) * room

/**
 * A list under a finger, as iPhone scrolls: it follows, runs on and slows by the
 * same share each millisecond, and gives way at its ends.
 */
class Roll(private val scope: CoroutineScope, calm: () -> Boolean) {
    private val place = mutableFloatStateOf(0f)
    private val pull = Body(scope, calm, 0f).also { it.near[0] = 0.3f }
    private var run: Job? = null
    var max = 0f
        set(v) { field = v.coerceAtLeast(0f); if (place.floatValue > field) place.floatValue = field }
    /** How tall the window is: what is pulled past the end can never leave it. */
    var room = 1f

    /** The first line shown. Past an end it lies outside 0 and max. */
    val at get() = place.floatValue - pull[0]
    val still get() = place.floatValue
    val runs get() = run?.isActive == true
    fun jump(y: Float) { halt(); pull[0] = 0f; place.floatValue = y.coerceIn(0f, max) }
    fun shift(by: Float) { place.floatValue = (place.floatValue + by).coerceIn(0f, max) }
    fun halt() { run?.cancel(); run = null }

    fun drag(): Drag {
        halt()
        pull.hold(0)
        val from = place.floatValue
        val out = pull[0]
        return object : Drag {
            override fun move(total: Offset, at: Offset) {
                val want = from - total.y
                when {
                    want < 0 -> { place.floatValue = 0f; pull[0] = gives(-want + out, room) }
                    want > max -> { place.floatValue = max; pull[0] = -gives(want - max - out, room) }
                    else -> { place.floatValue = want; if (pull[0] != 0f) pull[0] = 0f }
                }
            }
            override fun end(speed: Offset, cancelled: Boolean) {
                if (pull[0] != 0f) pull.to(Spring.Page, 0 to 0f, speed = mapOf(0 to speed.y * 0.4f)) else fling(-speed.y)
            }
        }
    }

    /** @param speed in pixels a second, down the list. */
    fun fling(speed: Float) {
        halt()
        if (abs(speed) < 40f) return
        run = scope.launch {
            var v = speed
            var p = place.floatValue
            var last = withFrameNanos { it }
            while (abs(v) > 12f) {
                val ms = withFrameNanos { n -> ((n - last) / 1e6f).coerceAtMost(40f).also { last = n } }
                val keeps = SLOWS.pow(ms)
                p += v / 1000 * (keeps - 1) / ln(SLOWS)
                v *= keeps
                if (p < 0 || p > max) {
                    place.floatValue = p.coerceIn(0f, max)
                    pull.to(Spring.Page, 0 to 0f, speed = mapOf(0 to -v * 0.35f))
                    return@launch
                }
                place.floatValue = p
            }
        }
    }

    /** Goes there by itself. */
    fun go(y: Float) {
        halt()
        run = scope.launch {
            val from = place.floatValue
            val to = y.coerceIn(0f, max)
            val start = withFrameNanos { it }
            var t = 0f
            while (t < 1f) {
                t = withFrameNanos { ((it - start) / 5.2e8f).coerceIn(0f, 1f) }
                place.floatValue = mix(from, to, 1 - (1 - t).pow(4))
            }
        }
    }

    private companion object { const val SLOWS = 0.998f }
}
