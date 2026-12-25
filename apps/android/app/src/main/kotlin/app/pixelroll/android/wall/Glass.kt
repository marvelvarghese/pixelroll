package app.pixelroll.android.wall

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.addOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp

/** What lies behind the glass. One per window; the glass over it blurs the part it covers. */
@Stable
class Behind(internal val layer: GraphicsLayer) {
    /** Counts the drawings, so that the glass is drawn again with them. */
    internal var drawn by mutableIntStateOf(0)
    internal var at by mutableStateOf(Offset.Zero)
    private var count = 0
    /** Only written while it is drawn: read there too, each drawing would ask for the next, for ever. */
    internal fun drew() { drawn = ++count }
}

@Composable
fun rememberBehind(): Behind { val layer = rememberGraphicsLayer(); return remember(layer) { Behind(layer) } }

val LocalBehind = staticCompositionLocalOf<Behind?> { null }
/** Android can blur what lies behind something from version 12 on. Before, the glass is nearly the colour of the page. */
val LocalBlurs = staticCompositionLocalOf { true }

/** In a layer of its own: what is drawn over it does not have it drawn again. */
fun Modifier.behind(b: Behind): Modifier = onGloballyPositioned { b.at = it.positionInRoot() }.graphicsLayer { }.drawWithContent {
    b.layer.record { this@drawWithContent.drawContent() }
    drawLayer(b.layer)
    b.drew()
}

/** @param strong for menus and sheets, whose words must be read over any photo. */
fun Modifier.glass(shape: Shape = CircleShape, strong: Boolean = false, lift: Dp = 8.dp): Modifier = composed {
    val c = ink
    val behind = LocalBehind.current
    val blurs = LocalBlurs.current && behind != null
    val mine = rememberGraphicsLayer()
    var at by remember { mutableStateOf(Offset.Zero) }
    val tint = if (strong) c.page.copy(alpha = if (blurs) 0.82f else 0.97f) else if (blurs) c.glass else c.page.copy(alpha = 0.94f)
    shadow(lift, shape, clip = false, ambientColor = Color(0x66042025), spotColor = Color(0x55042025)).onGloballyPositioned { at = it.positionInRoot() }.graphicsLayer { }.drawWithContent {
        val outline = shape.createOutline(size, layoutDirection, this)
        val way = Path().apply { addOutline(outline) }
        clipPath(way) {
            if (blurs) {
                behind!!.drawn
                val r = 16.dp.toPx()
                // A little more than it covers, so that the edge is blurred with what is beside it.
                val m = (r * 2).toInt()
                mine.record(size = IntSize(size.width.toInt() + m * 2, size.height.toInt() + m * 2)) {
                    drawRect(c.page)
                    translate(m - (at.x - behind.at.x), m - (at.y - behind.at.y)) { drawLayer(behind.layer) }
                }
                mine.renderEffect = BlurEffect(r, r, TileMode.Clamp)
                translate(-m.toFloat(), -m.toFloat()) { drawLayer(mine) }
            }
            drawRect(tint)
        }
        drawContent()
        // A thin light edge, and a darker one outside it, that hold the glass together on light and dark photos.
        drawPath(way, c.edge, style = Stroke(1.6f.dp.toPx()))
        clipPath(way) { drawPath(way, c.rim, style = Stroke(1.2f.dp.toPx())) }
    }
}

/** Something to press: no ripple; it gives a little under the finger. */
fun Modifier.press(words: String? = null, on: Boolean = true, role: Role = Role.Button, by: Float = 0.95f, act: () -> Unit): Modifier = composed {
    val touch = remember { MutableInteractionSource() }
    val down by touch.collectIsPressedAsState()
    val k = animateFloatAsState(if (down) by else 1f, spring(0.55f, 900f), label = "press")
    (if (words != null) semantics { contentDescription = words } else this)
        .graphicsLayer { scaleX = k.value; scaleY = k.value }
        .clickable(touch, null, enabled = on, role = role, onClick = act)
}

@Composable
fun Mark(mark: ImageVector, modifier: Modifier = Modifier, words: String? = null, size: Dp = 24.dp, tint: Color = ink.words) =
    Image(rememberVectorPainter(mark), words, modifier.size(size), colorFilter = ColorFilter.tint(tint))

@Composable
fun Words(s: String, style: TextStyle, modifier: Modifier = Modifier, lines: Int = Int.MAX_VALUE) =
    BasicText(s, modifier, style, maxLines = lines, overflow = TextOverflow.Ellipsis)

/** A round button of glass. */
@Composable
fun Round(mark: ImageVector, words: String, modifier: Modifier = Modifier, tint: Color = ink.words, size: Dp = 48.dp, act: () -> Unit) =
    Box(modifier.press(words, act = act).glass().size(size), Alignment.Center) { Mark(mark, tint = tint) }
