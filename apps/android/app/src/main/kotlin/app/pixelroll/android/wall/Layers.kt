package app.pixelroll.android.wall

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

/** One line of a menu. Null stands for a line between groups. */
class Choice(val words: String, val mark: ImageVector, val on: Boolean? = null, val bad: Boolean = false, val act: () -> Unit)

/** A menu that grows from the button it was opened with. */
class Opened(val from: Rect, val choices: List<Choice?>)

@Composable
fun BoxScope.Menu(open: Opened?, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val calm = LocalCalm.current
    val k = remember { Body(scope, { calm }, 0f) }
    var last by remember { mutableStateOf<Opened?>(null) }
    LaunchedEffect(open) {
        if (open != null) { last = open; k.to(Spring.Menu, 0 to 1f) } else if (last != null) { if (k.to(Spring.Calm, 0 to 0f).await()) last = null }
    }
    val m = last ?: return
    val density = LocalDensity.current
    val c = ink
    if (open != null) Box(Modifier.fillMaxSize().pointerInput(m) { detectTapGestures(onPress = { close() }) })
    var room by remember { mutableStateOf(0f to 0f) }
    Box(Modifier.fillMaxSize().onSizeChanged { room = it.width.toFloat() to it.height.toFloat() }) {
        if (room.first == 0f) return@Box
        with(density) {
            val right = m.from.center.x > room.first / 2
            val up = m.from.center.y > room.second * 0.6f
            Column(
                Modifier.align(if (right) { if (up) Alignment.BottomEnd else Alignment.TopEnd } else { if (up) Alignment.BottomStart else Alignment.TopStart })
                    .padding(
                        start = if (right) 0.dp else maxOf(10f.dp, m.from.left.toDp()), end = if (right) maxOf(10f.dp, (room.first - m.from.right).toDp()) else 0.dp,
                        top = if (up) 0.dp else (m.from.bottom.toDp() + 8.dp), bottom = if (up) ((room.second - m.from.top).toDp() + 8.dp) else 0.dp,
                    )
                    .graphicsLayer { val s = mix(0.3f, 1f, k[0]); scaleX = s; scaleY = s; alpha = (k[0] * 1.6f).coerceIn(0f, 1f); transformOrigin = TransformOrigin(if (right) 0.9f else 0.1f, if (up) 1f else 0f) }
                    .glass(RoundedCornerShape(28.dp), strong = true, lift = 18.dp).clip(RoundedCornerShape(28.dp)).width(androidx.compose.foundation.layout.IntrinsicSize.Max).widthIn(min = 232.dp, max = 320.dp).verticalScroll(rememberScrollState()).padding(vertical = 7.dp),
            ) {
                for (x in m.choices) if (x == null) Box(Modifier.padding(vertical = 6.dp).fillMaxWidth().height(1.dp).background(c.line)) else Row(
                    Modifier.fillMaxWidth().press(by = 0.98f) { close(); x.act() }.then(if (x.on == null) Modifier else Modifier.semantics { toggleableState = ToggleableState(x.on) }).defaultMinSize(minHeight = 48.dp).padding(horizontal = 18.dp),
                    Arrangement.spacedBy(13.dp), Alignment.CenterVertically,
                ) {
                    Mark(x.mark, size = 21.dp, tint = if (x.bad) c.bad else c.words)
                    Words(x.words, faces.text(16.sp, 580).copy(color = if (x.bad) c.bad else c.words), Modifier.weight(1f))
                    if (x.on == true) Mark(Marks.Check, size = 18.dp, tint = c.brand)
                }
            }
        }
    }
}

/** Where a button is, for what grows out of it. */
class Spot { var at = Rect.Zero }
fun Modifier.spot(s: Spot) = onGloballyPositioned { s.at = it.boundsInRoot() }

/**
 * From below, over a darker page. It follows the finger down, and lets go past a third of its height.
 * @param full nearly the whole screen, as the settings; the page behind steps back
 */
@Composable
fun BoxScope.Sheet(title: String, full: Boolean = false, below: Dp = 0.dp, back: (Float) -> Unit = {}, close: () -> Unit, content: @Composable ColumnScope.(leave: (() -> Unit) -> Unit) -> Unit) {
    val scope = rememberCoroutineScope()
    val calm = LocalCalm.current
    var tall by remember { mutableFloatStateOf(0f) }
    val y = remember { Body(scope, { calm }, 1f) }
    LaunchedEffect(tall > 0f) { if (tall > 0f) y.to(Spring.Sheet, 0 to 0f) }
    // Whoever goes on from here does so once it is down.
    fun leave(then: () -> Unit) { scope.launch { y.to(Spring.Sheet, 0 to 1f).await(); close(); then() } }
    fun end(speed: Float) { if (y[0] > 0.3f || speed > 600 * 3) scope.launch { if (y.to(Spring.Sheet, 0 to 1f, speed = mapOf(0 to speed / maxOf(1f, tall))).await()) close() } else y.to(Spring.Sheet, 0 to 0f, speed = mapOf(0 to speed / maxOf(1f, tall))) }
    fun pull(by: Float): Float { if (tall == 0f) return 0f; val was = y[0]; val to = was + by / tall; y[0] = if (to < 0) maxOf(to, -0.02f) else to; return by }
    val c = ink
    Box(Modifier.fillMaxSize().drawBehind { val q = (1 - y[0]).coerceIn(0f, 1f); drawRect(Color(0xFF00100F), alpha = 0.45f * q); back(q) }.pointerInput(Unit) { detectTapGestures { leave {} } })
    val shape = if (full) RoundedCornerShape(topStart = 30.dp, topEnd = 30.dp) else RoundedCornerShape(36.dp)
    val drag = rememberDraggableState { pull(it) }
    // What is inside scrolls first; only what it has no use for moves the sheet.
    val nested = remember {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset = if (available.y < 0 && y[0] > 0f) Offset(0f, pull(available.y.coerceAtLeast(-y[0] * tall))) else Offset.Zero
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset = if (available.y > 0 && source == NestedScrollSource.UserInput) Offset(0f, pull(available.y)) else Offset.Zero
            override suspend fun onPreFling(available: Velocity): Velocity = if (y[0] > 0f) { end(available.y); available } else Velocity.Zero
        }
    }
    Column(
        Modifier.align(Alignment.BottomCenter).widthIn(max = 640.dp).fillMaxWidth().then(if (full) Modifier.padding(top = 52.dp).fillMaxSize() else Modifier.padding(start = 8.dp, end = 8.dp, bottom = 8.dp + below / 2, top = 60.dp))
            .graphicsLayer { translationY = y[0] * (size.height + 40.dp.toPx()) }.onSizeChanged { tall = it.height.toFloat() }
            .then(if (full) Modifier.clip(shape).background(c.page) else Modifier.glass(shape, strong = true, lift = 20.dp).clip(shape))
            .pointerInput(Unit) { detectTapGestures { } }.draggable(drag, Orientation.Vertical, onDragStopped = { end(it) }).nestedScroll(nested).semantics { paneTitle = title },
    ) {
        Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 9.dp, bottom = 8.dp).size(38.dp, 5.dp).background(c.line, CircleShape))
        content(::leave)
    }
}

/** Lines that belong together, on one soft ground. */
@Composable
fun Group(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Column(modifier.fillMaxWidth().padding(bottom = 18.dp).clip(RoundedCornerShape(24.dp)).background(ink.group), content = content)

/** @param more under the words. @param end at the right, in place of the arrow that a line one can press has. */
@Composable
fun Line2(words: String, more: String? = null, mark: ImageVector? = null, first: Boolean = false, bad: Boolean = false, on: Boolean = true, lead: (@Composable () -> Unit)? = null, note: String? = null, turned: Boolean? = null, end: (@Composable () -> Unit)? = null, act: (() -> Unit)? = null) {
    val c = ink
    Row(
        (if (turned != null) Modifier.semantics(true) { toggleableState = ToggleableState(turned); role(Role.Switch) } else Modifier).then(if (act != null) Modifier.press(on = on, by = 0.985f, act = act) else Modifier).graphicsLayer { alpha = if (on) 1f else 0.5f }.fillMaxWidth()
            .drawBehind { if (!first) drawLine(c.line, Offset(53.dp.toPx(), 0f), Offset(size.width - 16.dp.toPx(), 0f), 1.dp.toPx()) }.defaultMinSize(minHeight = 56.dp).padding(horizontal = 16.dp, vertical = 9.dp),
        Arrangement.spacedBy(13.dp), Alignment.CenterVertically,
    ) {
        if (lead != null) lead() else if (mark != null) Mark(mark, tint = if (bad) c.bad else c.brand)
        Column(Modifier.weight(1f)) {
            Words(words, faces.text(16.sp, 600).copy(color = if (bad) c.bad else c.words))
            if (more != null) Words(more, faces.text(14.sp).copy(color = c.soft))
        }
        if (note != null) Words(note, faces.text(14.sp).copy(color = c.soft, textAlign = TextAlign.End), Modifier.widthIn(max = 150.dp), 2)
        if (end != null) end() else if (act != null && !bad) Mark(Marks.Go, size = 18.dp, tint = c.soft)
    }
}

/** A line with a switch: the whole line can be pressed, and is one thing to a screen reader. */
@Composable
fun SwitchLine(words: String, on: Boolean, more: String? = null, mark: ImageVector? = null, first: Boolean = false, enabled: Boolean = true, turn: (Boolean) -> Unit) {
    val feel = LocalFeel.current
    Line2(words, more, mark, first, on = enabled, turned = on, end = { Switch(on) }) { feel(if (on) Feel.OFF else Feel.ON); turn(!on) }
}
private fun androidx.compose.ui.semantics.SemanticsPropertyReceiver.role(r: Role) { this[androidx.compose.ui.semantics.SemanticsProperties.Role] = r }

@Composable
fun Switch(on: Boolean) {
    val c = ink
    val x by animateDpAsState(if (on) 23.dp else 3.dp, spring(0.7f, 420f), label = "switch")
    val ground by animateColorAsState(if (on) c.brand else c.off.copy(alpha = if (c.dark) 0.6f else 0.55f), spring(1f, 700f), label = "ground")
    Box(Modifier.size(58.dp, 32.dp).background(ground, CircleShape)) {
        Box(Modifier.offset { IntOffset(x.roundToPx(), 3.dp.roundToPx()) }.size(32.dp, 26.dp).shadow(2.dp, CircleShape).background(if (on && c.dark) c.onBrand else Color.White, CircleShape))
    }
}

enum class Big { MAIN, BAD, QUIET }
@Composable
fun BigButton(words: String, modifier: Modifier = Modifier, kind: Big = Big.MAIN, on: Boolean = true, act: () -> Unit) {
    val c = ink
    val ground = if (!on) c.pressed else when (kind) { Big.MAIN -> c.brand; Big.BAD -> c.bad; Big.QUIET -> c.field }
    val letters = if (!on) c.soft else when (kind) { Big.MAIN -> c.onBrand; Big.BAD -> c.onBad; Big.QUIET -> c.words }
    Box(modifier.fillMaxWidth().padding(bottom = 10.dp).press(on = on, by = 0.97f, act = act).defaultMinSize(minHeight = 54.dp).background(ground, CircleShape).padding(horizontal = 20.dp, vertical = 10.dp), Alignment.Center) {
        Words(words, faces.text(17.sp, 660).copy(color = letters, textAlign = TextAlign.Center))
    }
}

/** The name of a page. */
@Composable
fun Heading(words: String, modifier: Modifier = Modifier, size: Int = 33) = Words(words, faces.head(size.sp).copy(color = ink.words), modifier.semantics { heading() })
@Composable
fun Part(words: String, modifier: Modifier = Modifier) = Words(words, faces.head(19.sp).copy(color = ink.words), modifier.padding(top = 4.dp, bottom = 10.dp).semantics { heading() })
