package app.pixelroll.android.wall

import androidx.compose.runtime.Immutable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** A ready-made set of colours. */
enum class LookOf(internal val by: FloatArray?) {
    ORIGINAL(null),
    CLEAR(contrast(1.12f) after saturate(1.18f) after bright(1.04f)),
    PETROL(saturate(0.75f) after hue(-12f) after contrast(1.08f)),
    LATE_SUN(sepia(0.28f) after saturate(1.35f) after bright(1.03f)),
    SOFT(contrast(0.86f) after bright(1.08f) after saturate(0.85f)),
    BLACK_AND_WHITE(saturate(0f) after contrast(1.15f)),
}

enum class Dial { LIGHT, CONTRAST, COLOUR, WARMTH }

/** What is changed on a photo. The photo it was stays. @param ratio width for height, 0 as it was. @param turn in degrees. */
@Immutable
data class Edit(val light: Float = 0f, val contrast: Float = 0f, val colour: Float = 0f, val warmth: Float = 0f, val look: LookOf = LookOf.ORIGINAL, val turn: Float = 0f, val ratio: Float = 0f) {
    operator fun get(d: Dial) = when (d) { Dial.LIGHT -> light; Dial.CONTRAST -> contrast; Dial.COLOUR -> colour; Dial.WARMTH -> warmth }
    fun with(d: Dial, v: Float) = when (d) { Dial.LIGHT -> copy(light = v); Dial.CONTRAST -> copy(contrast = v); Dial.COLOUR -> copy(colour = v); Dial.WARMTH -> copy(warmth = v) }
    val none get() = this == Edit()

    /** All colour changes as one. */
    val matrix: FloatArray by lazy {
        var m = look.by ?: ColorMatrix().values.copyOf()
        m = m after bright(1 + light / 160) after contrast(1 + contrast / 160) after saturate(1 + colour / 70)
        if (warmth > 0) m = m after sepia(warmth / 170)
        if (warmth != 0f) m = m after hue(-warmth * 0.25f)
        m
    }
    val filter: ColorFilter? get() = if (light == 0f && contrast == 0f && colour == 0f && warmth == 0f && look == LookOf.ORIGINAL) null else ColorFilter.colorMatrix(ColorMatrix(matrix))

    /** The part that stays, of a photo this large. */
    fun frame(of: Size): Size = if (ratio == 0f) of else if (of.width / of.height > ratio) Size(of.height * ratio, of.height) else Size(of.width, of.width / ratio)
    /** How much larger a turned photo is, so that it fills the part that stays to its corners. */
    fun fills(of: Size, frame: Size): Float {
        val a = abs(turn) * PI.toFloat() / 180
        return maxOf((frame.width * cos(a) + frame.height * sin(a)) / of.width, (frame.width * sin(a) + frame.height * cos(a)) / of.height)
    }

    /** The photo as it is now, a new one. */
    fun bake(image: ImageBitmap): ImageBitmap {
        val of = Size(image.width.toFloat(), image.height.toFloat())
        val to = frame(of)
        val out = ImageBitmap(to.width.roundToInt().coerceAtLeast(1), to.height.roundToInt().coerceAtLeast(1))
        val k = fills(of, to)
        Canvas(out).run {
            translate(out.width / 2f, out.height / 2f)
            rotate(turn)
            scale(k, k)
            translate(-of.width / 2, -of.height / 2)
            drawImageRect(image, IntOffset.Zero, IntSize(image.width, image.height), IntOffset.Zero, IntSize(image.width, image.height), Paint().apply { colorFilter = filter; filterQuality = FilterQuality.High })
        }
        return out
    }
}

// Four rows of five, as Compose has them. The numbers are those that web pages use for the same words, so that a photo looks as in the design.
private fun of(vararg v: Float) = floatArrayOf(v[0], v[1], v[2], 0f, 0f, v[3], v[4], v[5], 0f, 0f, v[6], v[7], v[8], 0f, 0f, 0f, 0f, 0f, 1f, 0f)
private fun bright(k: Float) = of(k, 0f, 0f, 0f, k, 0f, 0f, 0f, k)
private fun contrast(k: Float) = bright(k).also { m -> for (r in 0..2) m[r * 5 + 4] = 127.5f * (1 - k) }
private fun saturate(k: Float) = of(
    0.213f + 0.787f * k, 0.715f - 0.715f * k, 0.072f - 0.072f * k, 0.213f - 0.213f * k, 0.715f + 0.285f * k, 0.072f - 0.072f * k, 0.213f - 0.213f * k, 0.715f - 0.715f * k, 0.072f + 0.928f * k,
)
private fun sepia(a: Float): FloatArray {
    val k = 1 - a.coerceIn(0f, 1f)
    return of(0.393f + 0.607f * k, 0.769f - 0.769f * k, 0.189f - 0.189f * k, 0.349f - 0.349f * k, 0.686f + 0.314f * k, 0.168f - 0.168f * k, 0.272f - 0.272f * k, 0.534f - 0.534f * k, 0.131f + 0.869f * k)
}
private fun hue(degrees: Float): FloatArray {
    val c = cos(degrees * PI.toFloat() / 180)
    val s = sin(degrees * PI.toFloat() / 180)
    return of(
        0.213f + c * 0.787f - s * 0.213f, 0.715f - c * 0.715f - s * 0.715f, 0.072f - c * 0.072f + s * 0.928f,
        0.213f - c * 0.213f + s * 0.143f, 0.715f + c * 0.285f + s * 0.140f, 0.072f - c * 0.072f - s * 0.283f,
        0.213f - c * 0.213f - s * 0.787f, 0.715f - c * 0.715f + s * 0.715f, 0.072f + c * 0.928f + s * 0.072f,
    )
}
/** First this, and `next` on what comes out of it. */
private infix fun FloatArray.after(next: FloatArray): FloatArray {
    val out = FloatArray(20)
    for (r in 0..3) for (c in 0..4) {
        var v = if (c == 4) next[r * 5 + 4] else 0f
        for (i in 0..3) v += next[r * 5 + i] * this[i * 5 + c]
        out[r * 5 + c] = v
    }
    return out
}
