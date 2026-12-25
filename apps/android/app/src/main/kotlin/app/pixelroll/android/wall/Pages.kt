package app.pixelroll.android.wall

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.toSize
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * A page over another: it grows out of its cover and goes back there, or comes in from the side.
 * A finger, or Android's back gesture, can take it halfway and let it go again.
 */
@Stable
class PageState(private val scope: CoroutineScope, calm: () -> Boolean, private val feel: (Feel) -> Unit) {
    internal val body = Body(scope, calm, 0f, 0f, 0f).also { it.near[1] = 0.4f; it.near[2] = 0.4f }
    /** The cover, in the window. Asked anew when the page goes back: the cover may have moved. */
    var cover: () -> Rect? = { null }
    var round = 0f
    var unit = 1f
    internal var window by mutableStateOf(Size.Zero)
    internal var from: Rect? = null
    private var leaving = false
    /** How much of the page is there. */
    val share get() = body[0]
    val still get() = body[0] == 1f && !body.busy
    val grows get() = from != null

    fun open() {
        if (body[0] != 0f || body.busy) return
        from = cover()?.takeIf { it.width > 1 && it.height > 1 }
        body.to(if (from != null) Spring.Zoom else Spring.Page, 0 to 1f)
    }
    /** There at once, as when the app comes back to it. */
    fun stand() { body[0] = 1f }

    fun close(speed: Float = 0f, then: () -> Unit) {
        if (leaving) return
        leaving = true
        if (from != null) from = cover()?.takeIf { it.width > 1 } ?: from
        scope.launch {
            body.to(if (from != null) Spring.Zoom else Spring.Page, 0 to 0f, 1 to 0f, 2 to 0f, speed = if (from == null) mapOf(0 to -speed / window.width.coerceAtLeast(1f)) else emptyMap()).await()
            then()
            leaving = false
        }
    }

    private fun shift(by: Offset, d: Float) {
        if (from != null) { body[0] = 1 - minOf(0.34f, d / unit / 900); body[1] = by.x * 0.55f; body[2] = by.y * 0.55f }
        else body[0] = 1 - (d / window.width.coerceAtLeast(1f)).coerceIn(0f, 1f)
    }
    private fun stay() = body.to(Spring.Page, 0 to 1f, 1 to 0f, 2 to 0f)

    /** Pulled down from its top. */
    fun drag(then: () -> Unit): Drag? = if (from == null || leaving) null else object : Drag {
        var past = false
        override fun move(total: Offset, at: Offset) {
            val d = maxOf(0f, total.y)
            shift(Offset(total.x, d), d)
            if ((d > 90 * unit) != past) { past = d > 90 * unit; if (past) feel(Feel.BACK) }
        }
        override fun end(speed: Offset, cancelled: Boolean) { if (!cancelled && ((past && speed.y > -150 * unit) || speed.y > 500 * unit)) close(speed.y, then) else stay() }
    }

    fun backMoves(share: Float, left: Boolean, dy: Float) { if (!leaving) (share * 260 * unit).let { q -> if (from != null) shift(Offset((if (left) 1 else -1) * q, dy * 0.6f), q) else shift(Offset.Zero, q * 0.5f) } }
    fun backStays() { if (!leaving) stay() }
}

/** The page itself, on its way out of the cover, there, or on its way back. */
@Composable
fun Grown(s: PageState, content: @Composable BoxScope.() -> Unit) = Box(
    Modifier.fillMaxSize().onSizeChanged { s.window = it.toSize() }.graphicsLayer {
        s.unit = density
        val p = s.body[0]
        val r = s.from
        transformOrigin = TransformOrigin(0f, 0f)
        clip = p < 0.9995f || s.body[1] != 0f || s.body[2] != 0f
        if (r != null && size.width > 0) {
            val k0 = r.width / size.width
            val k = mix(k0, 1f, p)
            translationX = mix(r.left, 0f, p) + s.body[1]
            translationY = mix(r.top, 0f, p) + s.body[2]
            scaleX = k
            scaleY = k
            shape = Top(mix(r.height / k0, size.height, p.coerceIn(0f, 1f)), mix(s.round / k0, 40.dp(density), p.coerceIn(0f, 1f)))
        } else {
            translationX = (1 - p) * size.width
            shape = Top(size.height, 34.dp(density) * (1 - p).coerceIn(0f, 0.2f) * 5)
        }
    }, content = content,
)
private fun Int.dp(density: Float) = this * density

/** From the top down to `tall`, with round corners. */
private class Top(private val tall: Float, private val round: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline = Outline.Rounded(RoundRect(0f, 0f, size.width, tall.coerceAtMost(size.height), CornerRadius(round.coerceAtLeast(0f))))
}

/** What lies under a page: darker while the page is over it, and further away when the page comes from the side. */
fun Modifier.under(s: PageState?): Modifier = if (s == null) this else graphicsLayer {
    val p = s.body[0].coerceIn(0f, 1f)
    if (!s.grows && p > 0f) translationX = -90 * density * p
}.drawWithContent {
    drawContent()
    val p = s.body[0].coerceIn(0f, 1f)
    if (p > 0f) drawRect(Color.Black, alpha = p * if (s.grows) 0.28f else 0.12f)
}

/** The app behind a full sheet steps back. */
fun Modifier.stepsBack(q: () -> Float): Modifier = graphicsLayer {
    val k = q()
    if (k <= 0.001f) return@graphicsLayer
    val s = 1 - k * 0.075f
    scaleX = s
    scaleY = s
    translationY = k * 8 * density
    clip = true
    shape = Top(size.height, 40 * density)
}
