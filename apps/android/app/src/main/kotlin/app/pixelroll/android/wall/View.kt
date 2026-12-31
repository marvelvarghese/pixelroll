package app.pixelroll.android.wall

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.toSize
import app.pixelroll.android.wall.ViewState.Companion.B
import app.pixelroll.android.wall.ViewState.Companion.C
import app.pixelroll.android.wall.ViewState.Companion.D
import app.pixelroll.android.wall.ViewState.Companion.F
import app.pixelroll.android.wall.ViewState.Companion.H
import app.pixelroll.android.wall.ViewState.Companion.I
import app.pixelroll.android.wall.ViewState.Companion.S
import app.pixelroll.android.wall.ViewState.Companion.T
import app.pixelroll.android.wall.ViewState.Companion.X
import app.pixelroll.android.wall.ViewState.Companion.Y
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The photo over everything else.
 * @param film what plays where the photo is, laid over it once it stands still
 * @param buttons over it, and gone when it is bare
 * @param details from below, as tall as it needs
 */
@Composable
fun View(
    v: ViewState, pictures: Pictures, spoken: (Shot) -> String, bottom: Dp, film: @Composable (Shot, Modifier) -> Unit,
    buttons: @Composable BoxScope.() -> Unit, details: @Composable (Shot) -> Unit,
) {
    val density = LocalDensity.current
    v.unit = density.density
    val c = ink
    // The size is known before anything opens, so that the way from the tile is right from its first frame.
    if (!v.open) { Box(Modifier.fillMaxSize().onSizeChanged { v.window = it.toSize() }); return }
    val lines = with(density) { (bottom + 88.dp).toPx() to (bottom + 88.dp + 44.dp).toPx() }
    Box(Modifier.fillMaxSize().onSizeChanged {
        v.window = it.toSize()
        v.strip = (it.height - lines.second)..(it.height - lines.first)
        v.above = 300 * v.unit
    }.pointerInput(v) { hands { v.hands } }) {
        val words = v.shot?.let(spoken).orEmpty()
        Canvas(Modifier.fillMaxSize().semantics { contentDescription = words }) {
            v.window = size
            val b = v.body
            drawRect(lerp(c.page, Color.Black, b[D].coerceIn(0f, 1f)), alpha = b[B].coerceIn(0f, 1f))
            for (d in intArrayOf(-1, 1, 0)) {
                if (d != 0 && abs(b[T]) < 1f) continue
                v.shots.getOrNull(v.at + d)?.let { photo(v, it, d, pictures) }
            }
        }
        val still by remember(v) { derivedStateOf { v.plays && !v.leaving } }
        v.shot?.let { s -> if (still) film(s, Modifier.fillMaxSize().graphicsLayer { scaleX = v.body[S]; scaleY = v.body[S]; translationX = v.body[X] + v.body[T]; translationY = v.body[Y] }) }
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = (v.body[H] * (1 - v.body[D])).coerceIn(0f, 1f) }) {
            val away by remember(v) { derivedStateOf { v.body[H] * (1 - v.body[D]) < 0.02f } }
            if (!away) {
                buttons()
                if (v.shots.size > 1) Strip(v, pictures, Modifier.align(Alignment.BottomCenter).padding(bottom = bottom + 88.dp))
            }
        }
        val pulled by remember(v) { derivedStateOf { v.body[I] > 0.01f } }
        if (pulled) v.shot?.let { s ->
            val top = with(density) { v.window.height.toDp() } - DETAILS
            Box(Modifier.fillMaxWidth().padding(top = maxOf(top, 300.dp)).graphicsLayer { translationY = (1 - v.body[I]) * size.height }) { details(s) }
        }
        v.says?.let { Bigger(it, Modifier.align(Alignment.TopCenter).padding(top = 118.dp)) }
    }
}

/** How tall the details are at most. */
private val DETAILS = 480.dp

private fun DrawScope.photo(v: ViewState, s: Shot, d: Int, pictures: Pictures) {
    val b = v.body
    val f = v.fit(s)
    val i = b[I]
    // With the details up, the photo stands above them.
    val room = v.above + 20 * v.unit
    val small = mix(1f, minOf(1f, room / f.height), i)
    val up = -i * (size.height / 2 - (v.above + 110 * v.unit) / 2)
    val k = small * if (d == 0) b[S] else 1f
    val x = size.width / 2 + b[T] + if (d == 0) b[X] else d * (size.width + v.gap)
    val y = size.height / 2 + up + if (d == 0) b[Y] else 0f
    val r = Rect(x - f.width / 2 * k, y - f.height / 2 * k, x + f.width / 2 * k, y + f.height / 2 * k)
    if (r.right < 0 || r.left > size.width || r.bottom < 0 || r.top > size.height) return
    val image = pictures.get(s, (f.width * k.coerceAtLeast(if (d == 0) 1f else 0.5f)).roundToInt())
    fun draw() = if (image != null) fill(image, r) else drawRect(v.ground, r.topLeft, r.size)
    if (d == 0 && b[C] > 0.001f) {
        val cx = v.cut.x * b[C] * k
        val cy = v.cut.y * b[C] * k
        clipRect(r.left + cx, r.top + cy, r.right - cx, r.bottom - cy) { draw() }
    } else draw()
}
private val ViewState.ground get() = Color(0x33808080)

/** The photos before and after, small. Dragged, the large one goes along. */
@Composable
private fun Strip(v: ViewState, pictures: Pictures, modifier: Modifier) = Canvas(modifier.fillMaxWidth().height(44.dp).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }) {
    val u = 1.dp.toPx()
    val f = v.body[F]
    val pitch = v.pitch
    val near = f.roundToInt()
    for (i in near - 9..near + 9) {
        val s = v.shots.getOrNull(i) ?: continue
        // The one that is large is wider, and the others make room for it.
        val on = (1 - abs(i - f)).coerceIn(0f, 1f)
        val w = mix(28f, 44f, on) * u
        val x = size.width / 2 + (i - f) * pitch + (i - f).coerceIn(-1f, 1f) * 10 * u
        val r = Rect(x - w / 2, 2 * u, x + w / 2, 42 * u)
        val image = pictures.get(s, 60)
        val round = Path().apply { addRoundRect(RoundRect(r, CornerRadius(mix(3f, 7f, on) * u))) }
        clipPath(round) { if (image != null) fill(image, r) else drawRect(v.ground, r.topLeft, r.size) }
    }
    drawRect(Brush.horizontalGradient(0f to Color.Transparent, 0.12f to Color.Black, 0.88f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
}

@Composable
private fun Bigger(s: Float, modifier: Modifier) {
    val face = faces
    Box(modifier.size(76.dp, 36.dp)) {
        Canvas(Modifier.fillMaxSize()) { drawRoundRect(Ink.Plate, Offset.Zero, Size(size.width, size.height), CornerRadius(size.height / 2)) }
        Words("%.1f×".format(s), face.text(15.sp, 600).copy(color = Color.White), Modifier.align(Alignment.Center))
    }
}
