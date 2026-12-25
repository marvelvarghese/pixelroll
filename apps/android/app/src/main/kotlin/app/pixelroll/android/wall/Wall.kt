package app.pixelroll.android.wall

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.scrollBy
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.toSize
import java.time.LocalDate
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What is written on a wall, in the words of whoever shows it. */
interface WallWords {
    /** The name of a day, a month or a year. */
    fun name(day: Int, span: Span): String
    /** Beside a name: how many. */
    fun more(section: Section): String
    fun length(ms: Long): String
    /** For somebody who does not see it. */
    fun spoken(shot: Shot): String
    val pick: String
    val closer: String
    val sizes: Pair<String, String>
    val years: String
    fun foot(plan: Plan): String
}

/** @param spoken somebody has the screen read out: then every photo on it is something that can be reached, not only drawn. */
@Composable
fun Wall(
    s: WallState, pictures: Pictures, words: WallWords, modifier: Modifier = Modifier, spoken: Boolean = false,
    top: Dp = 0.dp, bottom: Dp = 0.dp, feel: (Feel) -> Unit = LocalFeel.current,
    peek: ((Int?) -> Unit)? = null, tap: (Int) -> Unit,
) {
    val open by rememberUpdatedState(tap)
    val closer by rememberUpdatedState(peek)
    val c = ink
    val face = faces
    val measure = rememberTextMeasurer(0)
    val pen = remember(measure, c, face, words) { Pen(measure, c, face, words) }
    val density = LocalDensity.current
    s.topBar = with(density) { top.toPx() }
    s.bottomBar = with(density) { bottom.toPx() }
    val years = remember(s) { Years(s, s.scope, feel) }
    val hands = remember(s) {
        object : Hands {
            override fun down(at: Offset) = s.roll.halt()
            override fun tap(at: Offset) {
                val p = s.plan ?: return
                val y = at.y + s.roll.at
                p.at(at.x, y)?.let { return if (s.picking) s.toggle(p.shots[it].key) else open(it) }
                if (s.picking) section(p, y)?.let { s.section(it); feel(Feel.SECTION) }
            }
            private fun section(p: Plan, y: Float) = p.sectionAt(y)?.takeIf { y < it.y + p.headOf(s) }
            override fun held(at: Offset): Drag? {
                val p = s.plan ?: return null
                val y = at.y + s.roll.at
                val i = p.at(at.x, y)
                if (i == null) {
                    val sec = section(p, y) ?: return null
                    if (!s.picking) s.pick(true)
                    feel(Feel.HOLD)
                    s.section(sec)
                    return Still {}
                }
                // While some are picked, a photo that is held comes up large, and its tick stays as it is.
                if (s.picking) { closer?.invoke(i); return Still { closer?.invoke(null) } }
                s.pick(true)
                feel(Feel.HOLD)
                return s.first(i)
            }
            override fun drag(from: Offset, by: Offset): Drag? {
                if (years.touches(from)) return years.drag()
                val across = abs(by.x) > abs(by.y)
                if (across && s.picking) return s.plan?.at(from.x, from.y + s.roll.at)?.let { s.draw(it) }
                if (!across && by.y > 0 && s.roll.still <= 0f && !s.picking) s.pull?.invoke()?.let { return it }
                return if (across) null else s.roll.drag()
            }
            override fun pinch(mid: Offset) = s.pinch(mid)
        }
    }
    Box(modifier.fillMaxSize().onSizeChanged { s.fit(it.toSize()) }.pointerInput(s) { hands { hands } }) {
        Canvas(Modifier.fillMaxSize()) { wall(s, pictures, pen) }
        if (spoken) Reached(s, words, open, feel)
        Handle(s, years, words, top, bottom)
    }
}

/** A finger that stays and moves nothing. */
private class Still(private val over: () -> Unit) : Drag {
    override fun move(total: Offset, at: Offset) = Unit
    override fun end(speed: Offset, cancelled: Boolean) = over()
}

internal fun Plan.headOf(s: WallState) = s.plans!!.room.head

/** Everything drawn on a wall that is not a photo. Words are measured once. */
internal class Pen(private val measure: TextMeasurer, val ink: Ink, face: Faces, val words: WallWords) {
    private val kept = HashMap<Pair<String, TextStyle>, TextLayoutResult>()
    private val name = face.head(17.sp).copy(color = ink.words)
    private val more = face.text(14.sp).copy(color = ink.soft)
    private val time = face.text(13.sp, 600).copy(color = Color.White)
    private val foot = face.text(14.sp).copy(color = ink.soft)
    private fun of(s: String, t: TextStyle) = kept.getOrPut(s to t) { if (kept.size > 600) kept.clear(); measure.measure(s, t, maxLines = 1) }
    fun name(s: String) = of(s, name)
    fun more(s: String) = of(s, more)
    fun time(s: String) = of(s, time)
    fun foot(s: String) = of(s, foot)
    val check = Path()
}

private fun DrawScope.wall(s: WallState, pictures: Pictures, pen: Pen) {
    val m = s.blend
    val plan = s.plan ?: return
    if (m == null) return layer(s, plan, pictures, pen, s.moving, 0f, -s.roll.at, 1f, 1f)
    val q = s.pose(m)
    fun one(p: Plan, r: Rect, by: Float, x: Float, y: Float, alpha: Float) {
        val tx = x - by * r.center.x
        val ty = y - by * r.center.y
        layer(s, p, pictures, pen, null, tx, ty, by, alpha)
        if (!p.flows) return
        // The rows go on beside the window, so that there is no end to them.
        val across = (size.width + p.gap) * by
        val down = (p.cell + p.gap) * by
        if (tx > 0) layer(s, p, pictures, pen, null, tx - across, ty + down, by, alpha)
        if (tx + size.width * by < size.width) layer(s, p, pictures, pen, null, tx + across, ty - down, by, alpha)
    }
    val b = q.b
    if (b == null) {
        // The largest size gives way a little. The smallest stays as it is: there is nothing around it.
        val k = 1 + (q.s - 1).coerceAtLeast(0f) * 0.5f
        val by = if (k > 1) Offset(s.zoom[1], s.zoom[2]) else Offset.Zero
        return one(q.a, q.ra, k, q.ca.x + by.x, q.ca.y + by.y, 1f)
    }
    val rb = q.rb!!
    val kb = q.s / q.r
    val grows = q.s > 1
    val x = mix(q.ca.x, q.cb.x, q.p) + if (q.a.flows && b.flows) s.zoom[1] else 0f
    val y = mix(q.ca.y, q.cb.y, q.p) + s.zoom[2]
    // The larger of the two has to fill the window. Both move, so that the photo stays one; near either end nothing has to.
    val off = if (grows) cover(q.a, q.ra, q.s, x, y) else cover(b, rb, kb, x, y)
    val w = minOf(1f, q.p * 4, if (grows) (1 - q.p) * 4 else 1f)
    val cx = x + off.x * w
    val cy = y + off.y * w
    if (grows) {
        one(q.a, q.ra, q.s, cx, cy, 1f)
        one(b, rb, kb, cx, cy, ((q.p - 0.08f) / 0.72f).coerceIn(0f, 1f))
    } else {
        // Under the other it is there from the start: what that one leaves free is never empty.
        one(b, rb, kb, cx, cy, 1f)
        one(q.a, q.ra, q.s, cx, cy, 1 - ((q.p - 0.2f) / 0.6f).coerceIn(0f, 1f))
    }
}
/** How far a size that is drawn `k` as large has to move for the window to be full. */
private fun DrawScope.cover(p: Plan, r: Rect, k: Float, x: Float, y: Float): Offset {
    fun into(v: Float, long: Float, room: Float) = if (long < room) 0f else v.coerceIn(room - long, 0f) - v
    return Offset(if (p.flows) 0f else into(x - k * r.center.x, k * size.width, size.width), into(y - k * r.center.y, k * p.height, size.height))
}

/** One size of the wall, moved and scaled. */
private fun DrawScope.layer(s: WallState, plan: Plan, pictures: Pictures, pen: Pen, moving: WallState.Moving?, tx: Float, ty: Float, k: Float, alpha: Float) {
    if (alpha <= 0f) return
    val from = -ty / k
    val to = (size.height - ty) / k
    val f = if (moving != null) s.room[0] else 1f
    fun place(r: Rect) = Rect(r.left * k + tx, r.top * k + ty, r.right * k + tx, r.bottom * k + ty)
    if (moving != null) for ((shot, r) in moving.gone) {
        val g = 1 - 0.6f * f
        tile(s, shot, r.about(g), plan.columns, pictures, pen, (1 - f).coerceIn(0f, 1f), 0f, k)
    }
    plan.each(from, to) { i ->
        val shot = plan.shots[i]
        if (shot.key == s.hidden) return@each
        var r = place(plan.rect(i))
        var a = alpha
        if (moving != null) {
            val was = moving.was[shot.key]
            if (was != null) r = Rect(mix(was.left, r.left, f), mix(was.top, r.top, f), mix(was.right, r.right, f), mix(was.bottom, r.bottom, f))
            else { r = r.about(0.5f + 0.5f * f); a *= f.coerceIn(0f, 1f) }
        }
        if (r.bottom < 0 || r.top > size.height || r.right < 0 || r.left > size.width) return@each
        tile(s, shot, r, plan.columns, pictures, pen, a, s.step(shot.key), k)
    }
    // A photo that comes from far outside is not in `each` while it is still where it was; those on their way out are.
    val head = plan.headOf(s) * k
    val names = alpha * if (moving?.names == true) ((f - 0.25f) / 0.75f).coerceIn(0f, 1f) else 1f
    for (sec in plan.sections) {
        val y = sec.y * k + ty
        if (y + head < 0) continue
        if (y > size.height) break
        withTransform({ translate(tx, y); scale(k, k, Offset.Zero) }) { name(s, plan, sec, pen, names) }
    }
    if (plan.end * k + ty < size.height && plan.size > 0 && moving == null && s.blend == null) {
        val t = pen.foot(pen.words.foot(plan))
        withTransform({ translate(tx, plan.end * k + ty); scale(k, k, Offset.Zero) }) { drawText(t, topLeft = Offset((size.width - t.size.width) / 2, 12.dp.toPx()), alpha = alpha) }
    }
}

private fun Rect.about(k: Float) = Rect(center.x - width / 2 * k, center.y - height / 2 * k, center.x + width / 2 * k, center.y + height / 2 * k)

private fun DrawScope.tile(s: WallState, shot: Shot, r: Rect, columns: Int, pictures: Pictures, pen: Pen, alpha: Float, step: Float, k: Float) {
    val image = pictures.get(shot, (r.width / k).roundToInt())
    // Six hundred of them are on the window at the smallest size: what would be under a picture is not drawn.
    if (image == null || step > 0.001f) drawRect(pen.ink.pressed, Offset(r.left.roundToInt().toFloat(), r.top.roundToInt().toFloat()), Size(r.right.roundToInt().toFloat() - r.left.roundToInt(), r.bottom.roundToInt().toFloat() - r.top.roundToInt()), alpha)
    val inner = if (step > 0.001f) r.about(1 - 0.16f * step) else r
    if (image != null) {
        if (step > 0.001f) {
            val round = Path().apply { addRoundRect(RoundRect(inner, CornerRadius(8.dp.toPx() * step.coerceAtMost(1f)))) }
            clipPath(round) { fill(image, inner, alpha) }
        } else fill(image, inner, alpha)
    }
    val small = columns > 5
    if (shot.video && !small) {
        val t = pen.time(pen.words.length(shot.ms))
        val pad = 7.dp.toPx()
        val w = t.size.width + pad * 2
        val h = t.size.height + 2.dp.toPx()
        val at = Offset(inner.right - 6.dp.toPx() - w, inner.bottom - 6.dp.toPx() - h)
        if (step < 0.5f && w < inner.width) {
            drawRoundRect(Ink.Plate, at, Size(w, h), CornerRadius(h / 2), alpha = alpha * (1 - step * 2))
            drawText(t, topLeft = Offset(at.x + pad, at.y + 1.dp.toPx()), alpha = alpha * (1 - step * 2))
        }
    }
    if (step > 0.01f) {
        val d = (if (small) 17.dp else 24.dp).toPx()
        val edge = (if (small) 1.dp else 6.dp).toPx()
        tick(Offset(r.right - edge - d / 2, r.bottom - edge - d / 2), d / 2 * step, pen, alpha, pen.ink.page)
    }
}

private fun DrawScope.tick(at: Offset, radius: Float, pen: Pen, alpha: Float, ring: Color?) {
    if (ring != null) drawCircle(ring, radius + 2.dp.toPx(), at, alpha)
    drawCircle(pen.ink.brand, radius, at, alpha)
    val u = radius / 12f * 0.72f
    val p = pen.check.apply { reset(); moveTo(at.x - 7 * u, at.y + 0.5f * u); lineTo(at.x - 2.5f * u, at.y + 5 * u); lineTo(at.x + 7 * u, at.y - 4.5f * u) }
    drawPath(p, pen.ink.onBrand, alpha, Stroke(3f * u, cap = StrokeCap.Round, join = StrokeJoin.Round))
}

private fun DrawScope.name(s: WallState, plan: Plan, sec: Section, pen: Pen, alpha: Float) {
    val t = pen.name(pen.words.name(sec.day, sec.span))
    val base = 15.dp.toPx() + t.firstBaseline
    drawText(t, topLeft = Offset(16.dp.toPx(), 15.dp.toPx()), alpha = alpha)
    val m = pen.more(pen.words.more(sec))
    drawText(m, topLeft = Offset(size.width - m.size.width - (if (s.picking) 50.dp else 16.dp).toPx(), base - m.firstBaseline), alpha = alpha)
    if (!s.picking) return
    val at = Offset(size.width - 25.dp.toPx(), 25.dp.toPx())
    if (s.full(sec)) tick(at, 13.dp.toPx(), pen, alpha, null) else drawCircle(pen.ink.soft, 12.dp.toPx(), at, alpha, Stroke(2.dp.toPx()))
}

/** What is on the screen, for a screen reader: every photo and every name, each with what can be done to it. */
@Composable
private fun Reached(s: WallState, words: WallWords, open: (Int) -> Unit, feel: (Feel) -> Unit) {
    val plan = s.plan ?: return
    val still by remember(s) { derivedStateOf { s.roll.still.roundToInt() } }
    val density = LocalDensity.current
    Box(Modifier.fillMaxSize().semantics {
        testTag = "wall"
        scrollBy { _, y -> s.roll.shift(y); true }
        customActions = listOf(
            CustomAccessibilityAction(words.sizes.first) { s.resize(s.size - 1); true },
            CustomAccessibilityAction(words.sizes.second) { s.resize(s.size + 1); true },
        )
    }) {
        val shown = ArrayList<Int>().also { l -> plan.each(still.toFloat(), still + s.window.height) { l += it } }
        fun at(x: Float, y: Float) = Modifier.offset { IntOffset(x.roundToInt(), (y - still).roundToInt()) }
        for (sec in plan.sections) if (sec.y + plan.headOf(s) > still && sec.y < still + s.window.height) key("s${sec.from}") {
            val name = words.name(sec.day, sec.span) + ", " + words.more(sec)
            with(density) {
                Box(at(0f, sec.y).size(s.window.width.toDp(), plan.headOf(s).toDp()).semantics {
                    contentDescription = name
                    heading()
                    if (s.picking) { selected = s.full(sec); onClick { s.section(sec); true } }
                    onLongClick(words.pick) { if (!s.picking) s.pick(true); s.section(sec); true }
                })
            }
        }
        for (i in shown) {
            val shot = plan.shots[i]
            key(shot.key) {
                with(density) {
                    Box(at(plan.left(i), plan.top(i)).size(plan.wide(i).toDp(), plan.tall(i).toDp()).semantics {
                        contentDescription = words.spoken(shot)
                        role = Role.Button
                        if (s.picking) selected = shot.key in s.picked
                        onClick { if (s.picking) s.toggle(shot.key) else open(i); true }
                        onLongClick(words.pick) { if (!s.picking) s.pick(true); s.toggle(shot.key); true }
                    })
                }
            }
        }
    }
}

/** On the right edge while the wall moves: dragged, it goes through the years. */
private class Years(private val s: WallState, private val scope: CoroutineScope, private val feel: (Feel) -> Unit) {
    var tall = 1f
    var from = 0f
    var wide = 0f
    var high = 0f
    var shown by mutableStateOf(false)
    /** Where the wall was last: the handle comes only once it has moved. */
    var last: Int? = null
    val share get() = if (s.roll.max <= 0) 0f else (s.roll.at / s.roll.max).coerceIn(0f, 1f)
    val y get() = from + tall * share
    fun touches(p: Offset) = shown && p.x > s.window.width - wide && p.y in y - high * 0.2f..y + high * 1.2f
    /** The photo at the middle of the window. */
    fun month(): Int? = s.plan?.let { p -> p.near(s.window.width / 2, s.roll.at + s.window.height / 2)?.let { p.shots[it].day } }

    fun drag(): Drag {
        s.roll.halt()
        s.runs = true
        val start = share
        var was: Int? = null
        return object : Drag {
            override fun move(total: Offset, at: Offset) {
                s.roll.jump((start + total.y / tall).coerceIn(0f, 1f) * s.roll.max)
                val m = month()?.let { LocalDate.ofEpochDay(it.toLong()).let { d -> d.year * 12 + d.monthValue } }
                if (m != was) { if (was != null) feel(Feel.YEAR); was = m }
            }
            override fun end(speed: Offset, cancelled: Boolean) { scope.launch { delay(700); s.runs = false } }
        }
    }
}

@Composable
private fun Handle(s: WallState, y: Years, words: WallWords, top: Dp, bottom: Dp) {
    val density = LocalDensity.current
    val long by remember(s) { derivedStateOf { s.roll.max > s.window.height } }
    if (!long || s.picking || s.blend != null) { y.shown = false; return }
    val at by remember(s) { derivedStateOf { (s.roll.still / 8).roundToInt() } }
    LaunchedEffect(at, s.runs) {
        y.shown = s.runs || y.shown || (y.last != null && y.last != at)
        y.last = at
        if (s.runs) return@LaunchedEffect
        delay(1100)
        y.shown = false
    }
    with(density) {
        y.from = (top + 24.dp).toPx()
        y.high = 52.dp.toPx()
        y.wide = 42.dp.toPx()
        y.tall = (s.window.height - y.from - y.high - (bottom + 24.dp).toPx()).coerceAtLeast(1f)
    }
    val c = ink
    val calm = LocalCalm.current
    val into = animateFloatAsState(if (y.shown) 1f else 0f, if (calm) snap() else spring(0.9f, 380f), label = "handle")
    val held = animateFloatAsState(if (s.runs) 1f else 0f, spring(0.8f, 500f), label = "held")
    val measure = rememberTextMeasurer(24)
    val style = faces.text(15.sp, 600).copy(color = c.onBrand)
    // Told of only where it is and while it is there: as large as the window, it would hide every photo from a screen reader.
    if (y.shown) with(density) {
        Box(Modifier.offset { IntOffset((s.window.width - y.wide).roundToInt(), y.y.roundToInt()) }.size(y.wide.toDp(), y.high.toDp()).semantics { contentDescription = words.years })
    }
    Canvas(Modifier.fillMaxSize()) {
        val a = into.value
        if (a <= 0.01f) return@Canvas
        val w = mix(34f, 42f, held.value).dp.toPx()
        val h = 52.dp.toPx()
        val x = size.width - w * a
        val up = y.y
        drawPath(Path().apply { addRoundRect(RoundRect(x, up, x + w + 30.dp.toPx(), up + h, CornerRadius(h / 2))) }, c.brand, a)
        for (d in listOf(-1, 1)) {
            val m = Offset(x + w / 2 + 2.dp.toPx(), up + h / 2 + d * 8.dp.toPx())
            val u = 4.dp.toPx()
            drawPath(Path().apply { moveTo(m.x - u, m.y - d * u / 2); lineTo(m.x, m.y + d * u / 2); lineTo(m.x + u, m.y - d * u / 2) }, c.onBrand, a, Stroke(2.2f.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
        val m = held.value
        if (m > 0.01f) y.month()?.let { day ->
            val t = measure.measure(words.name(day, Span.MONTH), style, maxLines = 1)
            val tw = t.size.width + 30.dp.toPx()
            val th = 36.dp.toPx()
            val tx = x - 8.dp.toPx() - tw + 16.dp.toPx() * (1 - m)
            drawRoundRect(c.brand, Offset(tx, up + (h - th) / 2), Size(tw, th), CornerRadius(th / 2), alpha = m.coerceIn(0f, 1f))
            drawText(t, topLeft = Offset(tx + 15.dp.toPx(), up + (h - t.size.height) / 2), alpha = m.coerceIn(0f, 1f))
        }
    }
}
