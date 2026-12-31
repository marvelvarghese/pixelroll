package app.pixelroll.android.wall

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import kotlin.math.abs
import kotlin.math.ln
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A wall of photos: how large they are, where it stands, what is picked, and everything that moves on it. */
@Stable
class WallState(val scope: CoroutineScope, private val calm: () -> Boolean, private val feel: (Feel) -> Unit, size: Int = 1) {
    var plans by mutableStateOf<Plans?>(null)
        private set
    /** Which of SIZES. */
    var size by mutableIntStateOf(size)
        private set
    val plan: Plan? get() = plans?.get(size)
    /** The size somebody chose. It comes back when there are photos enough for it again. */
    private var wanted = size
    val furthest: Int get() = plans?.let { if (window.height > 0f) it.furthest(window.height) else it.count - 1 } ?: SIZES.lastIndex
    val roll = Roll(scope, calm)
    /** Seen by whoever draws and lists what is in it: photos can be there before it has a size. */
    var window by mutableStateOf(Size.Zero)
        private set

    var picking by mutableStateOf(false)
        private set
    var picked by mutableStateOf<Set<String>>(emptySet())
        private set
    /** This photo is in the viewer, and its place on the wall is empty. */
    var hidden by mutableStateOf<String?>(null)
    /** From the largest size on, a pinch opens the photo under the same fingers. */
    var grow: ((Int, Offset) -> Pinch?)? = null
    /** At its top, pulled further down: the page it is on goes back to where it came from. */
    var pull: (() -> Drag?)? = null
    /** Parts at the top and bottom that bars lie over. */
    var topBar = 0f
    var bottomBar = 0f

    // Photos

    internal class Moving(val was: Map<String, Rect>, val gone: List<Pair<Shot, Rect>>, val names: Boolean)
    internal var moving by mutableStateOf<Moving?>(null)
    internal val room = Body(scope, calm, 1f)

    /** The window has a size, or another one. */
    fun fit(w: Size) {
        window = w
        roll.room = w.height
        val was = size
        if (plans != null) size = wanted.coerceAtMost(furthest)
        plan?.let { roll.max = it.height - w.height }
        if (size != was) home(false)
    }

    /**
     * Other photos, or the same in another order. What stays moves to its new place, what comes
     * grows in, what goes shrinks away, all in one movement; the photos on screen stay on screen.
     */
    fun show(next: Plans, move: Boolean = true) {
        val old = plan
        land()
        val top = roll.still
        if (old == null || window.height == 0f || !move || old.size == 0) {
            val first = old == null || old.size == 0
            val was = plans
            plans = next
            size = wanted.coerceAtMost(furthest)
            roll.max = next[size].height - window.height
            if (first || was?.taste?.newestLast != next.taste.newestLast) home(false)
            keepPicked()
            return
        }
        // Turned round, it goes to the newest, wherever that is now.
        val end = plans!!.taste.newestLast != next.taste.newestLast || if (next.taste.newestLast) top >= roll.max - 6 else top <= 6
        val seen = ArrayList<Int>().also { l -> old.each(top, top + window.height) { l += it } }
        val smaller = wanted.coerceAtMost(next.furthest(window.height))
        val now = next[smaller]
        val stays = seen.firstOrNull { old.top(it) >= top + 60 && now.numberOf(old.shots[it].key) != null } ?: seen.firstOrNull { now.numberOf(old.shots[it].key) != null }
        val was = HashMap<String, Rect>()
        for (i in seen) was[old.shots[i].key] = old.rect(i).translate(0f, -top)
        val names = next.taste.sections && !plans!!.taste.sections
        plans = next
        size = smaller
        roll.max = now.height - window.height
        roll.jump(when {
            end -> if (next.taste.newestLast) roll.max else 0f
            stays != null -> now.top(now.numberOf(old.shots[stays].key)!!) - (old.top(stays) - top)
            else -> top
        })
        keepPicked()
        val to = roll.still
        // What comes into the window from outside of it comes from where it was.
        now.each(to, to + window.height) { i -> val k = now.shots[i].key; if (k !in was) old.numberOf(k)?.let { was[k] = old.rect(it).translate(0f, -top) } }
        val gone = seen.filter { now.numberOf(old.shots[it].key) == null }.map { old.shots[it] to old.rect(it).translate(0f, -top) }
        var same = gone.isEmpty() && !names
        if (same) now.each(to, to + window.height) { i -> if (was[now.shots[i].key] != now.rect(i).translate(0f, -to)) same = false }
        if (same) return
        moving = Moving(was, gone, names).also { m ->
            room[0] = 0f
            val there = room.to(Spring.Room, 0 to 1f)
            scope.launch { if (there.await() && moving === m) moving = null }
        }
    }

    /** To the newest photo. */
    fun home(slowly: Boolean = true) {
        val to = if (plans?.taste?.newestLast == true) roll.max else 0f
        if (slowly) roll.go(to) else roll.jump(to)
    }

    fun number(key: String) = plan?.numberOf(key)
    /** Where a photo is in the window. */
    fun place(key: String): Rect? = plan?.let { p -> p.numberOf(key)?.let { p.rect(it).translate(0f, -roll.at) } }
    /** Brings its place into view, for a photo that is about to go back there. */
    fun reveal(key: String) {
        val p = plan ?: return
        val i = p.numberOf(key) ?: return
        val r = p.rect(i).translate(0f, -roll.still)
        if (r.top < topBar || r.bottom > window.height - bottomBar) roll.jump(p.top(i) - (window.height - p.tall(i)) / 2)
    }

    // Sizes

    /** Two sizes on top of each other. The photo between the fingers has the same place in both. */
    internal class Blend(val size: Int, val top: Float, val photo: Int, val again: Boolean = false)
    internal var blend by mutableStateOf<Blend?>(null)
    internal val zoom = Body(scope, calm, 1f, 0f, 0f).also { it.near[1] = 0.3f; it.near[2] = 0.3f }

    /** What the two layers look like at this moment. */
    internal class Pose(val a: Plan, val ra: Rect, val ca: Offset, val s: Float, val p: Float, val to: Int?, val b: Plan?, val rb: Rect?, val r: Float, val topB: Float, val cb: Offset)
    internal fun pose(m: Blend): Pose {
        val a = plans!![m.size]
        val ra = a.rect(m.photo)
        val ca = Offset(ra.center.x, ra.center.y - m.top)
        val s = zoom[0]
        val to = (m.size + if (s > 1) -1 else 1).takeIf { it in 0 until plans!!.count && (it < m.size || it <= furthest) }
        if (to == null || abs(s - 1) < 0.0005f) return Pose(a, ra, ca, s, 0f, to, null, null, 1f, 0f, ca)
        val b = plans!![to]
        val rb = b.rect(m.photo)
        val r = rb.width / ra.width
        val topB = (rb.center.y - ca.y).coerceIn(0f, (b.height - window.height).coerceAtLeast(0f))
        return Pose(a, ra, ca, s, (ln(s) / ln(r)).coerceIn(0f, 1f), to, b, rb, r, topB, Offset(rb.center.x, rb.center.y - topB))
    }

    private fun settle(to: Int, top: Float) {
        blend = null
        if (to != size) wanted = to
        size = to
        roll.max = plan!!.height - window.height
        roll.jump(top)
    }
    /** Ends a pinch where it is. */
    private fun land() {
        val m = blend ?: return
        val q = pose(m)
        zoom.hold(0, 1, 2)
        if (q.b != null && q.p > 0.5f) settle(q.to!!, q.topB) else settle(m.size, m.top)
    }

    fun pinch(mid: Offset): Pinch? {
        if (picking) return null
        land()
        roll.halt()
        val p = plan ?: return null
        val i = p.near(mid.x, mid.y + roll.at) ?: return null
        val top = roll.still
        roll.jump(top)
        zoom[0] = 1f; zoom[1] = 0f; zoom[2] = 0f
        blend = Blend(size, top, i)
        return object : Pinch {
            var one = 1f
            var hand: Pinch? = null
            override fun move(by: Float, mid2: Offset) {
                hand?.let { return it.move(by / one, mid2) }
                val m = blend ?: return
                val s = by / one
                if (m.size == 0 && s > 1.22f && grow != null) {
                    settle(m.size, m.top)
                    one = by
                    hand = grow?.invoke(i, mid2)
                    if (hand == null) blend = m else return
                }
                zoom[0] = s; zoom[1] = (mid2.x - mid.x) * 0.9f; zoom[2] = (mid2.y - mid.y) * 0.9f
                val q = pose(m)
                if (q.b != null && q.p >= 1f) {
                    feel(Feel.LEVEL)
                    one = by
                    blend = Blend(q.to!!, q.topB, i, again = true)
                    zoom[0] = 1f
                }
            }
            override fun end() {
                hand?.let { return it.end() }
                val m = blend ?: return
                val q = pose(m)
                // Past a size that these fingers reached already, only most of the way to the next is meant.
                scope.launch { finish(m, q, q.b != null && q.p > if (m.again) 0.5f else 0.28f) }
            }
        }
    }

    private suspend fun finish(m: Blend, q: Pose, yes: Boolean): Boolean {
        if (yes && q.p < 1f) feel(Feel.LEVEL)
        val there = zoom.to(Spring.Sizes, 0 to (if (yes) q.r else 1f), 1 to 0f, 2 to 0f).await()
        if (!there || blend !== m) return false
        if (yes) settle(q.to!!, q.topB) else settle(m.size, m.top)
        return true
    }

    /** By a button: one size after the other, with the same movement as two fingers. */
    fun resize(asked: Int) {
        val to = asked.coerceAtMost(maxOf(size, furthest))
        scope.launch {
            while (size != to && to in SIZES.indices) {
                land()
                roll.halt()
                val p = plan ?: return@launch
                val top = roll.still
                val i = p.near(window.width / 2, top + window.height / 2) ?: return@launch
                zoom[0] = if (to < size) 1.001f else 0.999f; zoom[1] = 0f; zoom[2] = 0f
                val m = Blend(size, top, i).also { blend = it }
                if (!finish(m, pose(m), true)) return@launch
            }
        }
    }

    // Picking

    /** How far each photo has stepped back, while that moves. */
    internal val steps = mutableStateMapOf<String, Body>()
    internal fun step(key: String): Float = steps[key]?.get(0) ?: if (key in picked) 1f else 0f

    private fun steps(keys: Collection<String>, on: Boolean, apart: Long = 0) {
        val p = plan ?: return
        val top = roll.at
        var n = 0
        p.each(top, top + window.height) { i ->
            val k = p.shots[i].key
            if (k in keys) {
                val b = steps[k] ?: Body(scope, calm, if (on) 0f else 1f).also { steps[k] = it }
                val wait = (n++).coerceAtMost(14) * apart
                scope.launch {
                    if (wait > 0) delay(wait)
                    if (b.to(Spring.Menu, 0 to if (on) 1f else 0f).await() && steps[k] === b) steps.remove(k)
                }
            }
        }
    }

    private fun change(to: Set<String>, apart: Long = 0) {
        if (to == picked) return
        val on = to - picked
        val off = picked - to
        picked = to
        if (on.isNotEmpty()) steps(on, true, apart)
        if (off.isNotEmpty()) steps(off, false, apart)
    }
    fun pick(on: Boolean) {
        if (!on) change(emptySet())
        picking = on
    }
    /** The same photos under other names, as one of the phone that is in the library now. */
    fun renamed(to: Map<String, String>) {
        if (picked.any(to::containsKey)) picked = picked.mapTo(HashSet()) { to[it] ?: it }
        hidden = hidden?.let { to[it] ?: it }
    }
    fun toggle(key: String) { change(if (key in picked) picked - key else picked + key); feel(Feel.PICK) }
    fun pick(which: (Shot) -> Boolean) { change(plan?.shots.orEmpty().filter(which).mapTo(HashSet()) { it.key }); feel(Feel.PICK) }
    /** What is gone from the wall is not picked any more. */
    private fun keepPicked() { val p = plan ?: return; if (picked.isNotEmpty()) picked.filterTo(HashSet()) { p.numberOf(it) != null }.let { if (it.size != picked.size) picked = it } }

    /** All of a section, or none when all of it was picked. */
    fun section(s: Section) {
        val keys = plan!!.shots.subList(s.from, s.to).mapTo(HashSet()) { it.key }
        change(if (picked.containsAll(keys)) picked - keys else picked + keys, 16)
    }
    fun full(s: Section) = picked.isNotEmpty() && plan!!.shots.let { all -> (s.from until s.to).all { all[it].key in picked } }

    /** The photo that was held is picked, and the finger can draw on. */
    fun first(i: Int): Drag {
        val drag = draw(i, true)
        change(picked + plan!!.shots[i].key)
        return drag
    }

    /** From one photo to the one under the finger, in the order of the wall. Coming back lets them go again. */
    fun draw(first: Int, on: Boolean = plan!!.shots[first].key !in picked): Drag {
        val before = picked
        var last = -1
        var finger: Offset? = null
        fun now() {
            val p = plan ?: return
            val at = finger ?: return
            val i = p.at(at.x, at.y + roll.at) ?: p.near(at.x, at.y + roll.at) ?: return
            if (i == last) return
            last = i
            val run = (minOf(first, i)..maxOf(first, i)).mapTo(HashSet()) { p.shots[it].key }
            val next = if (on) before + run else before - run
            if (next != picked) { change(next); feel(Feel.PICK) }
        }
        // Near an edge the wall goes on by itself.
        val edge = 0.17f * window.height
        fun by(): Float? {
            val y = finger?.y ?: return null
            return if (y < edge && roll.still > 0) (y - edge) / 9 else if (y > window.height - edge && roll.still < roll.max) (y - window.height + edge) / 9 else null
        }
        // Only while there is somewhere to go: a finger that rests in the middle costs nothing.
        var pull: Job? = null
        fun pulls() { if (pull?.isActive != true && by() != null) pull = scope.launch { while (true) { withFrameNanos { }; roll.shift(by() ?: break); now() } } }
        return object : Drag {
            override fun move(total: Offset, at: Offset) { if (finger != null || total.getDistance() > 8f) { finger = at; now(); pulls() } }
            override fun end(speed: Offset, cancelled: Boolean) { pull?.cancel() }
        }
    }

    /** Dragged through the years: the share of the wall that the handle shows. */
    var runs by mutableStateOf(false)
        internal set
}
