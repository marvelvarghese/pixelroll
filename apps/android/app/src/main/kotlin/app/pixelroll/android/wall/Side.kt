package app.pixelroll.android.wall

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** A small card that is pinned at the left, over the photos: a finger draws it in and pushes it out again. */
@Stable
class SideState(private val scope: CoroutineScope, private val calm: () -> Boolean, private val feel: (Feel) -> Unit) {
    private val body = Body(scope, calm, 0f)
    /** How much of it is there. A little more than 1 while its spring swings, or a finger pulls it too far. */
    val share get() = body[0]
    /** It is there, or on its way there. */
    var open by mutableStateOf(false)
        private set
    /** Pixels from out of sight to its place. */
    internal var way = 1f
    val still get() = calm()

    fun show() { open = true; body.to(Spring.Menu, 0 to 1f) }
    fun hide() { open = false; body.to(Spring.Menu, 0 to 0f) }
    /** It looks out once, so that somebody learns that it is there. */
    fun peek(far: Float) { if (!open && !body.busy && !still) scope.launch { if (body.to(Spring.Page, 0 to far / way).await() && !open) body.to(Spring.Page, 0 to 0f) } }

    fun drag(): Drag {
        body.hold(0)
        val from = body[0]
        var past = from > 0.5f
        return object : Drag {
            override fun move(total: Offset, at: Offset) {
                val x = from + total.x / way
                body[0] = if (x > 1) 1 + gives(x - 1, 0.12f) else x.coerceAtLeast(0f)
                if ((x > 0.5f) != past) { past = !past; feel(Feel.BACK) }
            }
            override fun end(speed: Offset, cancelled: Boolean) {
                val v = speed.x / way
                open = if (cancelled) open else if (abs(v) > 1.2f) v > 0 else past
                body.to(Spring.Menu, 0 to if (open) 1f else 0f, speed = mapOf(0 to if (cancelled) 0f else v))
            }
        }
    }
}

/**
 * The finger that draws the card in: to the right, from within `from` and `to` of the left side, which
 * leaves the edge itself to Android's Back. While the card is there, any that moves sideways has it.
 * It is asked before the photos are, and lets go of what turns out to be a scroll, or a photo that is held.
 * @param on whether it may, asked at each touch. The modifier itself stays: one that goes while a finger is down takes the finger from the photos under it as well.
 */
fun Modifier.draws(s: SideState, from: Dp, to: Dp, on: () -> Boolean): Modifier = pointerInput(s, from, to) {
    awaitEachGesture {
        val first = awaitFirstDown(false, PointerEventPass.Initial)
        val start = first.position
        if (!on() || (!s.open && start.x !in from.toPx()..to.toPx())) return@awaitEachGesture
        val speed = VelocityTracker().apply { addPosition(first.uptimeMillis, start) }
        var one: Drag? = null
        try {
            while (true) {
                val e = awaitPointerEvent(PointerEventPass.Initial)
                val c = e.changes.firstOrNull { it.id == first.id } ?: return@awaitEachGesture
                speed.addPosition(c.uptimeMillis, c.position)
                val by = c.position - start
                if (one == null) {
                    if (!c.pressed || e.changes.count { it.pressed } > 1) return@awaitEachGesture
                    // Held first, it picks photos. A finger that lies still says nothing until it moves: the time counts then too.
                    if (c.uptimeMillis - first.uptimeMillis > HELD_MS - 30) return@awaitEachGesture
                    if (by.getDistance() <= viewConfiguration.touchSlop) continue
                    if (abs(by.x) <= abs(by.y) || (by.x < 0 && !s.open)) return@awaitEachGesture
                    one = s.drag()
                }
                e.changes.forEach { it.consume() }
                if (!c.pressed) { one.end(speed.calculateVelocity().let { Offset(it.x, it.y) }, false); one = null; return@awaitEachGesture }
                one.move(by, c.position)
            }
        } finally { one?.end(Offset.Zero, true) }
    }
}

/** What the card lies over goes back a little and gets darker. With less movement asked for it only gets darker. */
fun Modifier.beside(s: SideState): Modifier = graphicsLayer {
    val p = s.share
    if (p <= 0.001f) return@graphicsLayer
    if (!s.still) { val k = 1 - 0.085f * p; scaleX = k; scaleY = k; translationX = 22.dp.toPx() * p; shape = RoundedCornerShape((36 * p).coerceIn(0f, 40f).dp); clip = true }
}.drawWithContent { drawContent(); s.share.let { if (it > 0.001f) drawRect(Color.Black, alpha = 0.2f * it.coerceIn(0f, 1f)) } }
/** What floats over the photos gives way to the card. */
fun Modifier.gives(s: SideState): Modifier = graphicsLayer { alpha = 1 - 0.55f * s.share.coerceIn(0f, 1f) }

/** One of several on the card, or one that is on or off when `lit` is told by itself. */
class Pick(val words: String, val mark: ImageVector?, val on: Boolean, val act: () -> Unit)

/**
 * @param one of these holds: how far back one sees. Choosing closes the card.
 * @param some are on or off, together or alone. The card stays, so that the change is seen behind it.
 * @param end words above, and the two ends that the newest photo can be at
 */
@Composable
fun SideCard(s: SideState, name: String, close: String, one: List<Pick>, some: List<Pick>, sort: String, end: List<Pick>, top: Dp = 0.dp, bottom: Dp = 0.dp) {
    val c = ink
    if (s.share <= 0.002f && !s.open) return
    Box(Modifier.fillMaxSize().draws(s, 0.dp, 10_000.dp) { s.open }) {
        if (s.open) Box(Modifier.fillMaxSize().pointerInput(s) { detectTapGestures(onPress = { }, onTap = { s.hide() }) }.semantics { contentDescription = close; onClick { s.hide(); true } })
        Box(Modifier.fillMaxSize().padding(top = top, bottom = bottom), BiasAlignment(-1f, 0.45f)) {
            val shape = RoundedCornerShape(30.dp)
            Column(
                Modifier.padding(start = 10.dp).graphicsLayer {
                    s.way = 224.dp.toPx()
                    if (s.still) alpha = s.share.coerceIn(0f, 1f) else translationX = (s.share - 1) * s.way
                }.glass(shape, strong = true, lift = 18.dp).clip(shape).pointerInput(Unit) { detectTapGestures { } }.semantics { paneTitle = name }.width(196.dp).verticalScroll(rememberScrollState()).padding(8.dp),
            ) {
                for (x in one) Row(
                    Modifier.fillMaxWidth().press(role = Role.RadioButton, by = 0.97f) { x.act(); s.hide() }.semantics { selected = x.on }.then(if (x.on) Modifier.background(c.lens, RoundedCornerShape(22.dp)) else Modifier).defaultMinSize(minHeight = 48.dp).padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) { Words(x.words, faces.text(17.sp, if (x.on) 720 else 600).copy(color = if (x.on) c.brand else c.words), lines = 1) }
                Between()
                for (x in some) Row(
                    Modifier.fillMaxWidth().press(role = Role.Checkbox, by = 0.97f, act = x.act).semantics { toggleableState = ToggleableState(x.on) }.then(if (x.on) Modifier.background(c.lens, RoundedCornerShape(22.dp)) else Modifier).defaultMinSize(minHeight = 48.dp).padding(horizontal = 14.dp),
                    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
                ) {
                    x.mark?.let { Mark(if (x.on) Marks.Check else it, size = 21.dp, tint = if (x.on) c.brand else c.words) }
                    Words(x.words, faces.text(16.sp, 600).copy(color = if (x.on) c.brand else c.words), Modifier.weight(1f), 1)
                }
                Between()
                Words(sort, faces.text(13.sp).copy(color = c.soft), Modifier.padding(start = 14.dp, top = 2.dp, bottom = 6.dp))
                Ends(end)
            }
        }
    }
}
@Composable
private fun Between() = Box(Modifier.padding(horizontal = 14.dp, vertical = 7.dp).fillMaxWidth().height(1.dp).background(ink.line))

/** Two beside each other, one of which holds. */
@Composable
fun Ends(two: List<Pick>, modifier: Modifier = Modifier) {
    val c = ink
    Row(modifier.fillMaxWidth().background(c.field, RoundedCornerShape(22.dp)).padding(3.dp)) {
        for (x in two) Box(
            Modifier.weight(1f).press(role = Role.RadioButton, by = 0.96f, act = x.act).semantics { selected = x.on }.then(if (x.on) Modifier.background(c.lens, RoundedCornerShape(19.dp)) else Modifier).defaultMinSize(minHeight = 44.dp).padding(horizontal = 6.dp),
            Alignment.Center,
        ) { Words(x.words, faces.text(15.sp, if (x.on) 700 else 600).copy(color = if (x.on) c.brand else c.words, textAlign = TextAlign.Center), lines = 1) }
    }
}
