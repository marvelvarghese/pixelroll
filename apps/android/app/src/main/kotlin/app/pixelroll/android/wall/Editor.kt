package app.pixelroll.android.wall

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlinx.coroutines.launch

class EditWords(
    val cancel: String, val done: String, val modes: List<String>, val dials: List<String>, val looks: List<String>, val shapes: List<String>, val turn: String,
)

private val SHAPES = listOf(0f, 1f, 4f / 3, 16f / 9)
private val Bright = Color(0xFF93E3E7)

/**
 * Light and colour on a dial, looks, and a straight horizon.
 * @param from how tall the photo stands behind this, as a share of the window: it comes from there and goes back
 */
@Composable
fun Editor(shot: Shot, pictures: Pictures, words: EditWords, top: Dp, bottom: Dp, back: (((() -> Unit) -> Unit) -> Unit)? = null, close: () -> Unit, done: (Edit) -> Unit) {
    val scope = rememberCoroutineScope()
    val calm = LocalCalm.current
    val feel = LocalFeel.current
    var e by remember { mutableStateOf(Edit()) }
    var mode by remember { mutableIntStateOf(0) }
    var dial by remember { mutableStateOf(Dial.LIGHT) }
    var plain by remember { mutableStateOf(false) }
    val b = remember { Body(scope, { calm }, 0f) }
    // The frame, as a share of the photo's width and height.
    val f = remember { Body(scope, { calm }, 1f, 1f) }
    fun leave(then: () -> Unit) { scope.launch { b.to(Spring.Zoom, 0 to 0f).await(); then(); close() } }
    LaunchedEffect(Unit) { b.to(Spring.Zoom, 0 to 1f); back?.invoke { then -> leave(then) } }
    Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.Black, alpha = b[0].coerceIn(0f, 1f)) }.pointerInput(Unit) { detectTapGestures { } }) {
        Canvas(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onPress = { plain = true; tryAwaitRelease(); plain = false }) }) {
            val p = b[0]
            val whole = fitIn(shot.ratio, size)
            val room = Size(size.width - 40.dp.toPx(), size.height - (top + bottom + 60.dp + 300.dp).toPx())
            val fw = whole.width * f[0]
            val fh = whole.height * f[1]
            val k = mix(1f, minOf(room.width / fw, room.height / fh), p)
            val mid = Offset(size.width / 2, mix(size.height / 2, top.toPx() + 64.dp.toPx() + room.height / 2, p))
            val r = Rect(mid.x - fw * k / 2, mid.y - fh * k / 2, mid.x + fw * k / 2, mid.y + fh * k / 2)
            val image = pictures.get(shot, whole.width.roundToInt()) ?: return@Canvas
            clipRect(r.left, r.top, r.right, r.bottom) {
                withTransform({ translate(mid.x, mid.y); rotate(e.turn * p, Offset.Zero); val z = e.fills(whole, Size(fw, fh)).let { mix(1f, it, p) } * k; scale(z, z, Offset.Zero) }) {
                    drawImage(image, IntOffset.Zero, IntSize(image.width, image.height), IntOffset((-whole.width / 2).roundToInt(), (-whole.height / 2).roundToInt()), IntSize(whole.width.roundToInt(), whole.height.roundToInt()), colorFilter = if (plain) null else e.filter)
                }
            }
            if (mode == 2) {
                drawRect(Color.White, r.topLeft, r.size, p, Stroke(2.dp.toPx()))
                for (i in 1..2) {
                    drawLine(Color.White, Offset(r.left + r.width * i / 3, r.top), Offset(r.left + r.width * i / 3, r.bottom), 1.dp.toPx(), alpha = 0.55f * p)
                    drawLine(Color.White, Offset(r.left, r.top + r.height * i / 3), Offset(r.right, r.top + r.height * i / 3), 1.dp.toPx(), alpha = 0.55f * p)
                }
            }
        }
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = b[0].coerceIn(0f, 1f) }) {
            Row(Modifier.fillMaxWidth().padding(top = top, start = 8.dp, end = 8.dp), Arrangement.SpaceBetween) {
                Said(words.cancel, Color.White) { leave {} }
                Said(words.done, Bright, !e.none) { val now = e; leave { done(now) } }
            }
            Column(Modifier.align(Alignment.BottomCenter).widthIn(max = 560.dp).fillMaxWidth().padding(bottom = bottom), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.height(170.dp).fillMaxWidth(), Alignment.TopCenter) {
                    when (mode) {
                        0 -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                for ((i, d) in Dial.entries.withIndex()) Knob(listOf(Marks.Sun, Marks.Half, Marks.Drop, Marks.Warm)[i], words.dials[i], d == dial, e[d] / 100) { dial = d; feel(Feel.CHOOSE) }
                            }
                            val v = e[dial]
                            Ruler("${words.dials[dial.ordinal]} ${if (v > 0) "+" else ""}${v.roundToInt()}", v, 100f, 5f, 5f, words.dials[dial.ordinal], dial) { e = e.with(dial, it) }
                        }
                        1 -> Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
                            for ((i, l) in LookOf.entries.withIndex()) LookTile(shot, pictures, l, words.looks[i], e.look == l) { e = e.copy(look = l); feel(Feel.CHOOSE) }
                        }
                        else -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                for ((i, q) in SHAPES.withIndex()) Shape(words.shapes[i], e.ratio == q) {
                                    e = e.copy(ratio = q)
                                    feel(Feel.CHOOSE)
                                    val whole = Size(shot.ratio, 1f)
                                    e.frame(whole).let { f.to(Spring.Page, 0 to it.width / whole.width, 1 to it.height / whole.height) }
                                }
                            }
                            Ruler("${e.turn.roundToInt()}°", e.turn, 30f, 1f, 14f, words.turn, "turn") { e = e.copy(turn = it) }
                        }
                    }
                }
                Row(Modifier.padding(top = 6.dp), Arrangement.spacedBy(10.dp)) {
                    for ((i, m) in listOf(Marks.Edit, Marks.Looks, Marks.Crop).withIndex()) {
                        val on = i == mode
                        Column(Modifier.size(92.dp, 56.dp).press { if (mode != i) { mode = i; feel(Feel.CHOOSE) } }.semantics(true) { selected = on }, Arrangement.Center, Alignment.CenterHorizontally) {
                            Mark(m, size = 22.dp, tint = if (on) Bright else Color(0xFFA1B9BA))
                            Words(words.modes[i], faces.text(13.sp, 600).copy(color = if (on) Bright else Color(0xFFA1B9BA)), lines = 1)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Said(words: String, tint: Color, on: Boolean = true, act: () -> Unit) = Box(Modifier.press(on = on, act = act).graphicsLayer { alpha = if (on) 1f else 0.45f }.height(48.dp).padding(horizontal = 16.dp), Alignment.Center) { Words(words, faces.text(17.sp, 650).copy(color = tint)) }

@Composable
private fun Knob(mark: androidx.compose.ui.graphics.vector.ImageVector, words: String, on: Boolean, much: Float, act: () -> Unit) {
    val tint = if (on) Color(0xFF002A2E) else Color.White
    Box(Modifier.press(words, act = act).semantics { selected = on }.size(50.dp).background(if (on) Bright else Color(0xFF1A2B2D), CircleShape).drawBehind {
        val w = (size.width - 16.dp.toPx()) * abs(much)
        if (w > 1) drawRoundRect(tint, Offset((size.width - w) / 2, size.height - 9.dp.toPx()), Size(w, 3.dp.toPx()), CornerRadius(3.dp.toPx()))
    }, Alignment.Center) { Mark(mark, size = 22.dp, tint = tint) }
}

@Composable
private fun Shape(words: String, on: Boolean, act: () -> Unit) = Box(Modifier.press(act = act).semantics(true) { selected = on }.height(48.dp).background(if (on) Bright else Color(0xFF1A2B2D), CircleShape).padding(horizontal = 15.dp), Alignment.Center) {
    Words(words, faces.text(14.sp, 620).copy(color = if (on) Color(0xFF002A2E) else Color.White), lines = 1)
}

@Composable
private fun LookTile(shot: Shot, pictures: Pictures, look: LookOf, words: String, on: Boolean, act: () -> Unit) = Column(Modifier.press(act = act).semantics(true) { selected = on }.widthIn(max = 88.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    val filter = remember(look) { Edit(look = look).filter }
    Canvas(Modifier.size(84.dp).drawBehind { if (on) drawRoundRect(Bright, cornerRadius = CornerRadius(17.dp.toPx()), style = Stroke(2.5f.dp.toPx())) }.padding(4.dp).clip(RoundedCornerShape(14.dp))) {
        pictures.get(shot, size.width.roundToInt())?.let { fill(it, Rect(Offset.Zero, size), filter = filter) }
    }
    Words(words, faces.text(13.sp, 600).copy(color = if (on) Bright else Color(0xFFC9D9DA), textAlign = TextAlign.Center, lineHeight = 15.sp), Modifier.padding(top = 5.dp), 2)
}

/** A ruler that runs under its pointer, and rests at nothing. @param step what one haptic stands for */
@Composable
private fun Ruler(said: String, value: Float, most: Float, step: Float, unit: Float, words: String, of: Any, change: (Float) -> Unit) {
    val feel = LocalFeel.current
    val now by rememberUpdatedState(value)
    val to by rememberUpdatedState(change)
    Words(said, faces.text(16.sp, 640).copy(color = Color.White), Modifier.padding(top = 10.dp, bottom = 6.dp))
    Canvas(
        Modifier.fillMaxWidth().height(60.dp).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .semantics { contentDescription = words; stateDescription = said; progressBarRangeInfo = ProgressBarRangeInfo(value, -most..most); setProgress { change(it.coerceIn(-most, most)); true } }
            .pointerInput(of) {
                hands {
                    object : Hands {
                        override fun drag(from: Offset, by: Offset): Drag? {
                            val v0 = now
                            var last = (v0 / step).roundToInt()
                            return object : Drag {
                                override fun move(total: Offset, at: Offset) {
                                    var v = v0 - total.x / (unit * density)
                                    if (abs(v) < step * 0.5f) v = 0f
                                    if (abs(v) > most) v = v.sign * most
                                    val n = (v / step).roundToInt()
                                    if (n != last) { last = n; feel(if (n == 0) Feel.DIAL_ZERO else Feel.DIAL) }
                                    to(v)
                                }
                                override fun end(speed: Offset, cancelled: Boolean) = to(now.roundToInt().toFloat())
                            }
                        }
                    }
                }
            },
    ) {
        val mid = size.width / 2
        val u = 1.dp.toPx()
        val n = (most / step).roundToInt()
        for (i in -n..n) {
            val x = mid + (i * step - value) * unit * u
            if (x < 0 || x > size.width) continue
            val (w, h, c) = when { i == 0 -> Triple(4 * u, 22 * u, Bright); i % 5 == 0 -> Triple(2 * u, 22 * u, Color(0xFFC9D9DA)); else -> Triple(2 * u, 14 * u, Color(0xFF7E9698)) }
            drawRoundRect(c, Offset(x - w / 2, 16 * u), Size(w, h), CornerRadius(w / 2))
        }
        drawRect(Brush.horizontalGradient(0f to Color.Transparent, 0.25f to Color.Black, 0.75f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
        drawRoundRect(Color.White, Offset(mid - 1.5f * u, 6 * u), Size(3 * u, 38 * u), CornerRadius(2 * u))
    }
}
