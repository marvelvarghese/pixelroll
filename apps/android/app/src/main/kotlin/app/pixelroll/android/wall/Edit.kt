package app.pixelroll.android.wall

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.vector.ImageVector
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.Way
import kotlin.math.hypot

/** Who draws a picture with the colours of an edit: the graphics chip where it can, and otherwise the processor. */
interface Tones {
    /** All of the picture, from 0, 0 on, one of its points for one of the canvas. */
    fun draw(on: DrawScope, image: ImageBitmap, e: PhotoEdit)
    /** What Auto sets for it. */
    suspend fun auto(image: ImageBitmap): Map<String, Double>
}

/** What stands on the page for each slider, in the order of the page. */
val SLIDER_MARKS: Map<String, ImageVector> = mapOf(
    "brightness" to Marks.Sun, "contrast" to Marks.Half, "highlights" to Marks.High, "shadows" to Marks.Low, "blackPoint" to Marks.Black, "saturation" to Marks.Drop, "vibrance" to Marks.Vivid,
    "warmth" to Marks.Warm, "tint" to Marks.Tint, "sharpness" to Marks.Sharp, "noise" to Marks.Grain, "vignette" to Marks.Vignette,
)
/** Those that are used every day; the others come with More. */
val EVERY_DAY = listOf("brightness", "contrast", "saturation", "warmth")

/** As Compose has it. */
fun Way.matrix() = Matrix().also { m ->
    m.values[Matrix.ScaleX] = a.toFloat(); m.values[Matrix.SkewX] = b.toFloat(); m.values[Matrix.TranslateX] = c.toFloat()
    m.values[Matrix.SkewY] = d.toFloat(); m.values[Matrix.ScaleY] = e.toFloat(); m.values[Matrix.TranslateY] = f.toFloat()
}

/** Darker toward the corners. The photo goes under it as it is. */
fun DrawScope.vignette(much: Double, on: Rect, alpha: Float = 1f) {
    if (much <= 0 || on.width < 1 || on.height < 1) return
    val size = PhotoEdit.Size(on.width.toDouble(), on.height.toDouble())
    drawRect(Brush.radialGradient(colorStops = shades(size, much, alpha), center = on.center, radius = hypot(on.width, on.height) / 2), on.topLeft, on.size)
}
/** How dark it is from the middle to a corner. */
fun shades(size: PhotoEdit.Size, much: Double, alpha: Float = 1f): Array<Pair<Float, Color>> = Array(17) { i ->
    val t = i / 16.0
    // Along the line from the middle to the corner.
    t.toFloat() to Color.Black.copy(alpha = (1 - PhotoEdit.vignette(size, much, 0.5 + t / 2, 0.5 + t / 2)).toFloat() * alpha)
}

internal fun mix(a: Rect, b: Rect, k: Float) = Rect(mix(a.left, b.left, k), mix(a.top, b.top, k), mix(a.right, b.right, k), mix(a.bottom, b.bottom, k))
internal fun Rect.near(at: Offset, by: Float): Offset = Offset(
    when { kotlin.math.abs(at.x - left) < by && at.y > top - by && at.y < bottom + by -> -1f; kotlin.math.abs(at.x - right) < by && at.y > top - by && at.y < bottom + by -> 1f; else -> 0f },
    when { kotlin.math.abs(at.y - top) < by && at.x > left - by && at.x < right + by -> -1f; kotlin.math.abs(at.y - bottom) < by && at.x > left - by && at.x < right + by -> 1f; else -> 0f },
)
