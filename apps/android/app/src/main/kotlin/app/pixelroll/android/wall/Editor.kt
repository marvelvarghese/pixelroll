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
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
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
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.drawn
import app.pixelroll.engine.lie
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

class EditWords(
    val cancel: String, val done: String, val undo: String, val modes: List<String>, val auto: String, val more: String, val sliders: Map<String, String>,
    /** The photo as it is, and then each look of PhotoEdit.LOOKS. */
    val looks: List<String>, val strength: String, val shapes: List<String>, val horizon: String, val turn: String, val flip: String,
    /** Something in it is of a newer version: it is kept, and not shown. */
    val newer: String,
)

/** Width for height; 0 as it was taken, and null for any. */
private val SHAPES = listOf(null, 0.0, 1.0, 4.0 / 3, 16.0 / 9)
private val Bright = Color(0xFF93E3E7)
private const val AGAIN_MS = 350L

/** Where the part that stays was last drawn, for the finger that looks for it. */
private class Stage { var stays = Rect.Zero; var wide = 1f; var high = 1f }

/**
 * Light and colour on a dial, looks, and the part that stays.
 * @param shot the photo as it was before any edit
 * @param was what was done to it before; `seen` says that the picture behind this is what came of it
 * @param done with an edit that is none, the photo is to be as it was
 */
@Composable
fun Editor(shot: Shot, pictures: Pictures, tones: Tones, words: EditWords, top: Dp, bottom: Dp, was: PhotoEdit = PhotoEdit(), seen: Boolean = false, back: (((() -> Unit) -> Unit) -> Unit)? = null, close: () -> Unit, done: (PhotoEdit) -> Unit) {
    val scope = rememberCoroutineScope()
    val calm = LocalCalm.current
    val feel = LocalFeel.current
    // In no unit: only the shape counts here.
    val size = remember(shot) { PhotoEdit.Size(shot.ratio * 1000.0, 1000.0) }
    var e by remember { mutableStateOf(was) }
    var mode by remember { mutableIntStateOf(0) }
    var dial by remember { mutableStateOf(EVERY_DAY[0]) }
    var all by remember { mutableStateOf(was.adjust.keys.any { it !in EVERY_DAY }) }
    var plain by remember { mutableStateOf(false) }
    // The part that was chosen, before the horizon made it smaller, and its shape.
    var base by remember { mutableStateOf(was.crop ?: PhotoEdit.Crop()) }
    var shape by remember { mutableStateOf(if (base.width < 1 || base.height < 1) null else 0.0) }
    val first = remember { if (seen) base else PhotoEdit.Crop() }
    val b = remember { Body(scope, { calm }, 0f) }
    // What of the turned photo is shown, in shares of it, and how much of what does not stay.
    val f = remember { Body(scope, { calm }, first.x.toFloat(), first.y.toFloat(), first.width.toFloat(), first.height.toFloat(), 0f) }
    fun show(c: PhotoEdit.Crop, more: Boolean) = f.to(Spring.Page, 0 to c.x.toFloat(), 1 to c.y.toFloat(), 2 to c.width.toFloat(), 3 to c.height.toFloat(), 4 to if (more) 1f else 0f)
    fun frame() { if (mode == 2) show(PhotoEdit.Crop(), true) else show(e.crop ?: PhotoEdit.Crop(), false) }
    /** The largest part of what was chosen that the horizon leaves whole. */
    fun choose(c: PhotoEdit.Crop) { base = c; e = e.with(PhotoEdit.fit(size, c)) }
    fun leave(to: PhotoEdit.Crop, then: () -> Unit) { scope.launch { show(to, false); b.to(Spring.Zoom, 0 to 0f).await(); then(); close() } }
    LaunchedEffect(Unit) { frame(); b.to(Spring.Zoom, 0 to 1f); back?.invoke { then -> leave(first, then) } }
    val stage = remember { Stage() }
    val drawn = Modifier.pointerInput(size) {
        hands {
            object : Hands {
                override fun drag(from: Offset, by: Offset): Drag? {
                    val at = stage.stays.near(from, 30.dp.toPx())
                    if (at == Offset.Zero && !stage.stays.contains(from)) return null
                    val c0 = e.crop ?: PhotoEdit.Crop()
                    val t = PhotoEdit.turned(size, c0.quarters)
                    val ratio = if (shape == null) null else c0.width * t.width / (c0.height * t.height)
                    feel(Feel.PICK)
                    return object : Drag {
                        override fun move(total: Offset, at_: Offset) = choose(PhotoEdit.drawn(size, c0, at.x.toInt(), at.y.toInt(), (total.x / stage.wide).toDouble(), (total.y / stage.high).toDouble(), ratio))
                        override fun end(speed: Offset, cancelled: Boolean) { if (cancelled) choose(c0) }
                    }
                }
            }
        }
    }
    Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.Black, alpha = b[0].coerceIn(0f, 1f)) }.pointerInput(Unit) { detectTapGestures { } }) {
        Canvas(Modifier.fillMaxSize().then(if (mode == 2) drawn else Modifier.pointerInput(Unit) { detectTapGestures(onPress = { plain = true; tryAwaitRelease(); plain = false }) })) {
            val p = b[0]
            val much = f[4].coerceIn(0f, 1f)
            val c = e.crop ?: PhotoEdit.Crop()
            val t = PhotoEdit.turned(size, c.quarters)
            val tw = t.width.toFloat()
            val th = t.height.toFloat()
            val high = (top + 64.dp).toPx()
            val room = Rect(20.dp.toPx(), high, this.size.width - 20.dp.toPx(), maxOf(high + 60.dp.toPx(), this.size.height - (bottom + 336.dp).toPx()))
            val place = mix(Rect(Offset.Zero, this.size), room, p)
            val k = minOf(place.width / (f[2] * tw), place.height / (f[3] * th))
            val left = place.center.x - (f[0] + f[2] / 2) * tw * k
            val up = place.center.y - (f[1] + f[3] / 2) * th * k
            val stays = Rect(Offset(left + c.x.toFloat() * tw * k, up + c.y.toFloat() * th * k), Size(c.width.toFloat() * tw * k, c.height.toFloat() * th * k))
            stage.stays = stays; stage.wide = tw * k; stage.high = th * k
            val image = pictures.get(shot, (size.width * k).roundToInt()) ?: return@Canvas
            val part = if (much < 0.01f) stays else Rect(Offset.Zero, this.size)
            clipRect(part.left, part.top, part.right, part.bottom) {
                withTransform({ translate(left, up); scale(k, k, Offset.Zero); transform(PhotoEdit.lie(size, c).matrix()); scale((size.width / image.width).toFloat(), (size.height / image.height).toFloat(), Offset.Zero) }) {
                    if (plain) drawImage(image) else tones.draw(this, image, e)
                }
                if (!plain) vignette(e["vignette"], stays)
                if (much >= 0.01f) {
                    val shade = Color.Black.copy(alpha = mix(1f, 0.62f, much))
                    drawRect(shade, Offset.Zero, Size(this.size.width, stays.top.coerceAtLeast(0f)))
                    drawRect(shade, Offset(0f, stays.bottom), Size(this.size.width, (this.size.height - stays.bottom).coerceAtLeast(0f)))
                    drawRect(shade, Offset(0f, stays.top), Size(stays.left.coerceAtLeast(0f), stays.height))
                    drawRect(shade, Offset(stays.right, stays.top), Size((this.size.width - stays.right).coerceAtLeast(0f), stays.height))
                }
            }
            if (much * p > 0.01f) handles(stays, much * p)
        }
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = b[0].coerceIn(0f, 1f) }) {
            Row(Modifier.fillMaxWidth().padding(top = top, start = 8.dp, end = 8.dp), Arrangement.SpaceBetween) {
                Said(words.cancel, Color.White) { leave(first) {} }
                if (!was.none) Said(words.undo, Color.White) { leave(PhotoEdit.Crop()) { done(PhotoEdit()) } }
                Said(words.done, Bright, e != was) { val now = e; leave(now.crop ?: PhotoEdit.Crop()) { done(now) } }
            }
            Column(Modifier.align(Alignment.BottomCenter).widthIn(max = 560.dp).fillMaxWidth().padding(bottom = bottom), horizontalAlignment = Alignment.CenterHorizontally) {
                if (was.newer) Words(words.newer, faces.text(14.sp, 560).copy(color = Color(0xFFC9D9DA), textAlign = TextAlign.Center), Modifier.padding(horizontal = 24.dp, vertical = 8.dp), 3)
                Box(Modifier.height(206.dp).fillMaxWidth(), Alignment.BottomCenter) {
                    when (mode) {
                        0 -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            var last by remember { mutableLongStateOf(0L) }
                            val row = rememberScrollState()
                            val stands = remember { intArrayOf(0) }
                            // More of them come in between: the one that is being turned stays in sight.
                            LaunchedEffect(all) { if (all) { withFrameNanos { }; row.animateScrollTo((stands[0] - row.viewportSize / 2).coerceAtLeast(0)) } }
                            Row(Modifier.horizontalScroll(row).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Knob(Marks.Auto, words.auto, false, 0f) {
                                    pictures.get(shot, 160)?.let { small -> scope.launch { val set = tones.auto(small); e = e.copy(adjust = e.adjust + set); if (set.keys.any { it !in EVERY_DAY }) all = true; feel(Feel.DONE) } }
                                }
                                for (d in if (all) PhotoEdit.SLIDERS.keys else EVERY_DAY) Knob(SLIDER_MARKS.getValue(d), words.sliders.getValue(d), d == dial, (e[d] / 100).toFloat(), if (d == dial) Modifier.onPlaced { stands[0] = it.positionInParent().x.roundToInt() } else Modifier) {
                                    val at = SystemTime.now()
                                    // Twice on the same one sets it back.
                                    if (d == dial && at - last < AGAIN_MS && e[d] != 0.0) { e = e.with(d, 0.0); feel(Feel.DIAL_ZERO) } else feel(Feel.CHOOSE)
                                    last = at
                                    dial = d
                                }
                                if (!all) Knob(Marks.More, words.more, false, 0f) { all = true; feel(Feel.CHOOSE) }
                            }
                            val v = e[dial].toFloat()
                            val name = words.sliders.getValue(dial)
                            Ruler("$name ${if (v > 0) "+" else ""}${v.roundToInt()}", v, PhotoEdit.SLIDERS.getValue(dial).start.toFloat(), 100f, 5f, 5f, name, dial) { e = e.with(dial, it.toDouble()) }
                        }
                        1 -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
                                for ((i, l) in (listOf(null) + PhotoEdit.LOOKS.keys).withIndex()) LookTile(shot, pictures, tones, l, words.looks[i], e.look?.name == l) { e = e.copy(look = l?.let { PhotoEdit.Look(it, 100.0) }); feel(Feel.CHOOSE) }
                            }
                            val l = e.look
                            if (l != null && l.name in PhotoEdit.LOOKS) Ruler("${words.strength} ${l.strength.roundToInt()}", l.strength.toFloat(), 0f, 100f, 5f, 5f, words.strength, l.name) { e = e.copy(look = l.copy(strength = it.toDouble())) } else Box(Modifier.height(98.dp))
                        }
                        else -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Knob(Marks.Turn, words.turn, false, 0f) { e = e.with((e.crop ?: PhotoEdit.Crop()).right()); base = base.right(); feel(Feel.CHOOSE) }
                                Knob(Marks.Flip, words.flip, false, 0f) { e = e.with((e.crop ?: PhotoEdit.Crop()).flipped()); base = base.flipped(); feel(Feel.CHOOSE) }
                                for ((i, q) in SHAPES.withIndex()) Shape(words.shapes[i], shape == q) {
                                    shape = q
                                    val c = e.crop ?: PhotoEdit.Crop()
                                    if (q != null) choose(PhotoEdit.shape(size, q, 0.0, c.quarters, c.mirror).copy(degrees = c.degrees))
                                    feel(Feel.CHOOSE)
                                }
                            }
                            val v = (e.crop?.degrees ?: 0.0).toFloat()
                            Ruler("${v.roundToInt()}°", v, -45f, 45f, 1f, 14f, words.horizon, "horizon") { choose(base.copy(degrees = it.toDouble())) }
                        }
                    }
                }
                Row(Modifier.padding(top = 6.dp), Arrangement.spacedBy(10.dp)) {
                    for ((i, m) in listOf(Marks.Edit, Marks.Looks, Marks.Crop).withIndex()) {
                        val on = i == mode
                        Column(Modifier.size(92.dp, 56.dp).press { if (mode != i) { mode = i; frame(); feel(Feel.CHOOSE) } }.semantics(true) { selected = on }, Arrangement.Center, Alignment.CenterHorizontally) {
                            Mark(m, size = 22.dp, tint = if (on) Bright else Color(0xFFA1B9BA))
                            Words(words.modes[i], faces.text(13.sp, 600).copy(color = if (on) Bright else Color(0xFFA1B9BA)), lines = 1)
                        }
                    }
                }
            }
        }
    }
}

/** The part that stays, in thirds, with corners to take hold of. */
private fun DrawScope.handles(r: Rect, alpha: Float) {
    drawRect(Color.White, r.topLeft, r.size, alpha * 0.9f, Stroke(1.dp.toPx()))
    for (i in 1..2) {
        drawLine(Color.White, Offset(r.left + r.width * i / 3, r.top), Offset(r.left + r.width * i / 3, r.bottom), 1.dp.toPx(), alpha = 0.45f * alpha)
        drawLine(Color.White, Offset(r.left, r.top + r.height * i / 3), Offset(r.right, r.top + r.height * i / 3), 1.dp.toPx(), alpha = 0.45f * alpha)
    }
    val w = 4.dp.toPx()
    val l = minOf(22.dp.toPx(), r.width / 3, r.height / 3)
    for ((x, y, sx, sy) in listOf(listOf(r.left, r.top, 1f, 1f), listOf(r.right, r.top, -1f, 1f), listOf(r.left, r.bottom, 1f, -1f), listOf(r.right, r.bottom, -1f, -1f))) {
        val at = Offset(x - sx * w / 2, y - sy * w / 2)
        drawLine(Color.White, at, at + Offset(sx * l, 0f), w, StrokeCap.Round, alpha = alpha)
        drawLine(Color.White, at, at + Offset(0f, sy * l), w, StrokeCap.Round, alpha = alpha)
    }
}

private object SystemTime { fun now() = System.nanoTime() / 1_000_000 }

@Composable
private fun Said(words: String, tint: Color, on: Boolean = true, act: () -> Unit) = Box(Modifier.press(on = on, act = act).graphicsLayer { alpha = if (on) 1f else 0.45f }.height(48.dp).padding(horizontal = 16.dp), Alignment.Center) { Words(words, faces.text(17.sp, 650).copy(color = tint)) }

@Composable
private fun Knob(mark: androidx.compose.ui.graphics.vector.ImageVector, words: String, on: Boolean, much: Float, modifier: Modifier = Modifier, act: () -> Unit) {
    val tint = if (on) Color(0xFF002A2E) else Color.White
    Box(modifier.press(words, act = act).semantics { selected = on }.size(50.dp).background(if (on) Bright else Color(0xFF1A2B2D), CircleShape).drawBehind {
        val w = (size.width - 16.dp.toPx()) * abs(much)
        if (w > 1) drawRoundRect(tint, Offset((size.width - w) / 2, size.height - 9.dp.toPx()), Size(w, 3.dp.toPx()), CornerRadius(3.dp.toPx()))
    }, Alignment.Center) { Mark(mark, size = 22.dp, tint = tint) }
}

@Composable
private fun Shape(words: String, on: Boolean, act: () -> Unit) = Box(Modifier.press(act = act).semantics(true) { selected = on }.height(48.dp).background(if (on) Bright else Color(0xFF1A2B2D), CircleShape).padding(horizontal = 15.dp), Alignment.Center) {
    Words(words, faces.text(14.sp, 620).copy(color = if (on) Color(0xFF002A2E) else Color.White), lines = 1)
}

@Composable
private fun LookTile(shot: Shot, pictures: Pictures, tones: Tones, look: String?, words: String, on: Boolean, act: () -> Unit) = Column(Modifier.press(act = act).semantics(true) { selected = on }.widthIn(max = 80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    val e = remember(look) { PhotoEdit(look = look?.let { PhotoEdit.Look(it, 100.0) }) }
    Canvas(Modifier.size(70.dp).drawBehind { if (on) drawRoundRect(Bright, cornerRadius = CornerRadius(16.dp.toPx()), style = Stroke(2.5f.dp.toPx())) }.padding(4.dp).clip(RoundedCornerShape(13.dp))) {
        val image = pictures.get(shot, size.width.roundToInt()) ?: return@Canvas
        val k = maxOf(size.width / image.width, size.height / image.height)
        withTransform({ translate((size.width - image.width * k) / 2, (size.height - image.height * k) / 2); scale(k, k, Offset.Zero) }) { tones.draw(this, image, e) }
    }
    Words(words, faces.text(12.sp, 600).copy(color = if (on) Bright else Color(0xFFC9D9DA), textAlign = TextAlign.Center, lineHeight = 14.sp), Modifier.padding(top = 4.dp), 2)
}

/** A ruler that runs under its pointer, and rests at nothing. @param step what one haptic stands for */
@Composable
private fun Ruler(said: String, value: Float, least: Float, most: Float, step: Float, unit: Float, words: String, of: Any, change: (Float) -> Unit) {
    val feel = LocalFeel.current
    val now by rememberUpdatedState(value)
    val to by rememberUpdatedState(change)
    Words(said, faces.text(16.sp, 640).copy(color = Color.White), Modifier.padding(top = 10.dp, bottom = 6.dp))
    Canvas(
        Modifier.fillMaxWidth().height(60.dp).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .semantics { contentDescription = words; stateDescription = said; progressBarRangeInfo = ProgressBarRangeInfo(value, least..most); setProgress { change(it.coerceIn(least, most)); true } }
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
                                    v = v.coerceIn(least, most)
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
        for (i in (least / step).roundToInt()..n) {
            val x = mid + (i * step - value) * unit * u
            if (x < 0 || x > size.width) continue
            val (w, h, c) = when { i == 0 -> Triple(4 * u, 22 * u, Bright); i % 5 == 0 -> Triple(2 * u, 22 * u, Color(0xFFC9D9DA)); else -> Triple(2 * u, 14 * u, Color(0xFF7E9698)) }
            drawRoundRect(c, Offset(x - w / 2, 16 * u), Size(w, h), CornerRadius(w / 2))
        }
        drawRect(Brush.horizontalGradient(0f to Color.Transparent, 0.25f to Color.Black, 0.75f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
        drawRoundRect(Color.White, Offset(mid - 1.5f * u, 6 * u), Size(3 * u, 38 * u), CornerRadius(2 * u))
    }
}
