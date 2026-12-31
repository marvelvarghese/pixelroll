package app.pixelroll.android.wall

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

class Tab(val key: String, val words: String, val mark: ImageVector)

/**
 * The one bar at the bottom, over the photos. It is never taken away for another: its
 * pieces of glass move and grow, and what is on them gives way to what comes.
 *
 *     tabs     ( Photos  Albums  Sharing ) (o)
 *     search   (▢) (o  Name, place or date   )
 */
@Composable
fun Bar(tabs: List<Tab>, here: String, search: String, hint: String, clear: String, asked: String, ask: (String) -> Unit, modifier: Modifier = Modifier, go: (String) -> Unit) {
    val c = ink
    val searching = here == "search"
    var last by remember { mutableStateOf(tabs.first().key) }
    if (!searching) last = here
    Box(modifier.fillMaxWidth().padding(horizontal = 16.dp).height(62.dp)) {
        val at = tabs.indexOfFirst { it.key == last }.coerceAtLeast(0)
        val lens by animateFloatAsState(at.toFloat(), spring(0.8f, 380f), label = "lens")
        // The tabs draw together as the field grows, by one spring, so that a turn that is turned round halfway goes back from where it is.
        val asks by animateFloatAsState(if (searching) 1f else 0f, spring(0.86f, 260f), label = "search")
        val full = (1 - asks).coerceIn(0f, 1f)
        BoxWithConstraints(Modifier.fillMaxSize()) {
            // Narrow phones keep room for the round button.
            val one = ((maxWidth - 62.dp - 10.dp - 8.dp) / tabs.size).coerceAtMost(110.dp)
            val wide = one * tabs.size + 8.dp
            val left = 62.dp + (wide - 62.dp) * (1 - asks).coerceIn(0f, 1.1f)
            Box(Modifier.width(left).fillMaxHeight().glass()) {
                Box(Modifier.fillMaxSize().clip(CircleShape).slides(one, tabs.size, at, !searching) { go(tabs[it].key) }) {
                    Box(Modifier.offset { IntOffset((4.dp + one * lens).roundToPx(), 4.dp.roundToPx()) }.size(one, 54.dp).graphicsLayer { alpha = full }.background(c.lens, CircleShape))
                    // Folded, only the tab one came from is left, and leads back there.
                    Row(Modifier.padding(4.dp).wrapContentWidth(Alignment.Start, unbounded = true).offset { IntOffset(((one * at + (one - 54.dp) / 2) * -(1 - full)).roundToPx(), 0) }) {
                        for ((i, t) in tabs.withIndex()) {
                            val on = i == at
                            Column(
                                Modifier.width(one).height(54.dp).graphicsLayer { alpha = if (on) 1f else full }.press(role = Role.Tab, on = on || !searching) { go(t.key) }
                                    .then(if (searching && !on) Modifier.clearAndSetSemantics { } else Modifier.semantics { selected = on && !searching; if (searching) contentDescription = t.words }),
                                Arrangement.Center, Alignment.CenterHorizontally,
                            ) {
                                Mark(t.mark, size = 25.dp, tint = if (on) c.brand else c.words)
                                if (full > 0.4f) Words(t.words, faces.text(13.sp, 600).copy(color = if (on) c.brand else c.words, lineHeight = 14.sp), Modifier.graphicsLayer { alpha = (full - 0.4f) / 0.6f }, 1)
                            }
                        }
                    }
                }
            }
            val field = maxWidth - 72.dp
            // Beside the tabs, and at the edge where there is more room than those need.
            Row(Modifier.align(Alignment.CenterEnd).width(62.dp + (field - 62.dp) * asks.coerceIn(0f, 1f)).fillMaxHeight().glass().clip(CircleShape).clipToBounds(), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(62.dp).press(search) { go("search") }, Alignment.Center) { Mark(Marks.Find, size = 25.dp, tint = c.words) }
                if (asks > 0.4f) {
                    val focus = LocalFocusManager.current
                    val here2 = remember { FocusRequester() }
                    LaunchedEffect(Unit) { runCatching { here2.requestFocus() } }
                    Box(Modifier.weight(1f).graphicsLayer { alpha = ((asks - 0.4f) / 0.6f).coerceIn(0f, 1f) }) {
                        if (asked.isEmpty()) Words(hint, faces.text(16.sp).copy(color = c.soft), lines = 1)
                        BasicTextField(
                            asked, { ask(it.take(200)) }, Modifier.fillMaxWidth().focusRequester(here2).semantics { contentDescription = hint }, singleLine = true, textStyle = faces.text(16.sp).copy(color = c.words),
                            cursorBrush = SolidColor(c.brand), keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
                        )
                    }
                    if (asked.isNotEmpty()) Box(Modifier.size(48.dp).press(clear) { ask("") }, Alignment.Center) { Mark(Marks.Close, size = 20.dp) }
                }
            }
        }
    }
}
/** A finger that is drawn along the names takes the light with it. */
@Composable
private fun Modifier.slides(one: Dp, count: Int, at: Int, on: Boolean, choose: (Int) -> Unit): Modifier {
    if (!on) return this
    val feel = LocalFeel.current
    val now by rememberUpdatedState(at)
    val to by rememberUpdatedState(choose)
    return pointerInput(one, count) {
        detectHorizontalDragGestures { change, _ ->
            val i = ((change.position.x - 4.dp.toPx()) / one.toPx()).toInt().coerceIn(0, count - 1)
            if (i != now) { feel(Feel.CHOOSE); to(i) }
        }
    }
}

class Doing(val key: String, val words: String, val mark: ImageVector)

/** In the place of the bar while photos are picked: what can be done with them. The first is said in words. */
@Composable
fun ActBar(shown: Boolean, all: List<Doing>, some: Boolean, modifier: Modifier = Modifier, act: (String) -> Unit) {
    val c = ink
    val k by animateFloatAsState(if (shown) 1f else 0f, spring(0.78f, 360f), label = "acts")
    if (k < 0.01f) return
    Row(
        modifier.fillMaxWidth().padding(horizontal = 16.dp).graphicsLayer { scaleX = mix(0.86f, 1f, k); scaleY = scaleX; translationY = (1 - k) * 16.dp.toPx(); alpha = k.coerceIn(0f, 1f) }.glass().height(62.dp).padding(horizontal = 10.dp),
        Arrangement.SpaceBetween, Alignment.CenterVertically,
    ) {
        for ((i, d) in all.withIndex()) {
            val m = Modifier.graphicsLayer { alpha = if (some) 1f else 0.35f }.press(d.words, on = some && shown) { act(d.key) }.semantics { if (!some) disabled() }
            if (i == 0) Row(m.height(46.dp).widthIn(min = 100.dp).background(c.brand, CircleShape).padding(horizontal = 18.dp), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Alignment.CenterVertically) {
                Mark(d.mark, tint = c.onBrand)
                Words(d.words, faces.text(16.sp, 700).copy(color = c.onBrand), lines = 1)
            } else Box(m.size(52.dp), Alignment.Center) { Mark(d.mark) }
        }
    }
}

/**
 * Glass at the top left that names what is on the screen. A new name comes up from below while the old one leaves.
 * @param opens what a press on it does, in words; then a short line on its left end says that something is there
 */
@Composable
fun NamePlate(first: String, second: String?, modifier: Modifier = Modifier, opens: String? = null, act: () -> Unit = { }) {
    val c = ink
    androidx.compose.animation.AnimatedContent(
        first to second, modifier.then(if (opens == null) Modifier else Modifier.press(by = 0.97f, act = act).semantics { onClick(opens) { act(); true } }).glass().height(48.dp),
        transitionSpec = {
            val up = 14
            androidx.compose.animation.ContentTransform(
                androidx.compose.animation.slideInVertically(spring(0.76f, 386f)) { up * 2 } + androidx.compose.animation.fadeIn(spring(1f, 900f)),
                androidx.compose.animation.slideOutVertically(spring(0.76f, 386f)) { -up * 2 } + androidx.compose.animation.fadeOut(spring(1f, 1400f)),
                sizeTransform = androidx.compose.animation.SizeTransform(clip = false) { _, _ -> spring(0.9f, 400f) },
            )
        }, contentAlignment = Alignment.CenterStart, label = "name",
    ) { (a, b) ->
        Column(Modifier.height(48.dp).drawBehind { if (opens != null) drawRoundRect(c.brand, Offset(11.dp.toPx(), 14.dp.toPx()), Size(3.5f.dp.toPx(), 20.dp.toPx()), CornerRadius(2.dp.toPx())) }.padding(start = if (opens == null) 18.dp else 23.dp, end = 18.dp), Arrangement.Center) {
            Words(a, faces.head(17.sp).copy(color = c.words), lines = 1)
            if (b != null) Words(b, faces.text(13.sp).copy(color = c.soft, lineHeight = 15.sp), lines = 1)
        }
    }
}

/** A word on glass that can be pressed. */
@Composable
fun GlassWord(words: String, modifier: Modifier = Modifier, on: Boolean = true, mark: ImageVector? = null, act: () -> Unit) =
    Row(modifier.press(on = on, act = act).glass().height(48.dp).padding(start = 18.dp, end = if (mark == null) 18.dp else 12.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Words(words, faces.text(16.sp, 650).copy(color = ink.words, textAlign = TextAlign.Center), lines = 1)
        if (mark != null) Mark(mark, size = 18.dp, tint = ink.soft)
    }

/** Several things on one piece of glass. */
@Composable
fun GlassRow(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) = Row(modifier.glass().height(48.dp), verticalAlignment = Alignment.CenterVertically, content = content)

/** What just happened, for a moment, with a way back where there is one. */
@Composable
fun Toast(words: String?, undo: String?, modifier: Modifier = Modifier, back: () -> Unit) {
    var last by remember { mutableStateOf("" to null as String?) }
    if (words != null) last = words to undo
    val k by animateFloatAsState(if (words != null) 1f else 0f, spring(0.76f, 386f), label = "toast")
    if (k < 0.01f) return
    val c = ink
    Row(
        modifier.padding(horizontal = 16.dp).graphicsLayer { translationY = (1 - k) * 30.dp.toPx(); scaleX = mix(0.9f, 1f, k); scaleY = scaleX; alpha = k.coerceIn(0f, 1f) }.glass(strong = true).padding(start = 20.dp, end = if (last.second == null) 20.dp else 4.dp).height(48.dp),
        Arrangement.spacedBy(4.dp), Alignment.CenterVertically,
    ) {
        Words(last.first, faces.text(15.sp, 600).copy(color = c.words), Modifier.weight(1f, false).semantics { liveRegion() }, 2)
        last.second?.let { u -> Box(Modifier.height(48.dp).press(on = words != null, act = back).padding(horizontal = 16.dp), Alignment.Center) { Words(u, faces.text(15.sp, 700).copy(color = c.brand), lines = 1) } }
    }
}
private fun androidx.compose.ui.semantics.SemanticsPropertyReceiver.liveRegion() { this[androidx.compose.ui.semantics.SemanticsProperties.LiveRegion] = androidx.compose.ui.semantics.LiveRegionMode.Polite }
