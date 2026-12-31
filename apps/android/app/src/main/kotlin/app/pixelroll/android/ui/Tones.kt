package app.pixelroll.android.ui

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.scale
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import app.pixelroll.android.wall.Tones
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.Toner
import java.nio.ByteBuffer
import java.util.stream.IntStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The graphics chip from Android 13 on, and the processor before that. */
@Composable
fun rememberTones(): Tones {
    val scope = rememberCoroutineScope()
    return remember(scope) { if (Build.VERSION.SDK_INT >= 33) try { Chip() } catch (_: IllegalArgumentException) { Processor(scope) } else Processor(scope) }
}

/** The points as red, green, blue and one more, whatever they are kept in. */
fun Bitmap.points(): ByteArray {
    val plain = if (config == Bitmap.Config.ARGB_8888) this else copy(Bitmap.Config.ARGB_8888, false)
    return ByteArray(plain.width * plain.height * 4).also { plain.copyPixelsToBuffer(ByteBuffer.wrap(it)) }
}

private suspend fun autoFor(image: ImageBitmap): Map<String, Double> = withContext(Dispatchers.Default) { PhotoEdit.auto(Toner.lights(image.asAndroidBitmap().points(), image.width * image.height)) }

/** The sliders whose order the chip knows. */
internal val CHIP_SLIDERS = listOf("brightness", "contrast", "highlights", "shadows", "blackPoint", "saturation", "vibrance", "warmth", "tint")
/** What PhotoEdit and Toner do, point by point; a test on a phone's chip compares the two. */
internal const val CHIP = """
uniform shader photo;
uniform float2 most;
uniform float a[9];
uniform float l[9];
uniform float much;
uniform float sharp;
uniform float noise;
uniform float away;
const float3 LIGHT = float3(0.2126, 0.7152, 0.0722);
float line(float v) { return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4); }
float code(float v) { return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1.0 / 2.4) - 0.055; }
float3 slide(float3 c, float s[9]) {
    if (s[0] != 0.0) { float gain = pow(2.0, s[0] * 1.4); c = float3(code(line(c.r) * gain), code(line(c.g) * gain), code(line(c.b) * gain)); }
    if (s[2] != 0.0 || s[3] != 0.0) { float y = clamp(dot(c, LIGHT), 0.0, 1.0); c *= 1.0 + 0.9 * s[3] * (1.0 - y) * (1.0 - y) * (1.0 - y) + 0.9 * s[2] * (1.0 - y) * y * y; }
    if (s[4] != 0.0) { float p = 0.12 * s[4]; c = (c - p) / (1.0 - p); }
    if (s[1] != 0.0) { float3 x = clamp(c, 0.0, 1.0); c += 0.8 * s[1] * x * (1.0 - x) * (2.0 * x - 1.0); }
    if (s[7] != 0.0 || s[8] != 0.0) { float3 w = float3((1.0 + 0.16 * s[7]) * (1.0 + 0.06 * s[8]), 1.0 - 0.1 * s[8], (1.0 - 0.2 * s[7]) * (1.0 + 0.06 * s[8])); c *= w / dot(w, LIGHT); }
    if (s[5] != 0.0 || s[6] != 0.0) { float y = dot(c, LIGHT); float m = clamp(max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)), 0.0, 1.0); c = y + (c - y) * (1.0 + s[5]) * (1.0 + 0.9 * s[6] * (1.0 - m)); }
    return c;
}
float3 at(float2 p) { return photo.eval(clamp(p, float2(0.5), most)).rgb; }
half4 main(float2 p) {
    float3 c = at(p);
    if (sharp > 0.0 || noise > 0.0) {
        float light = dot(c, LIGHT);
        float3 all = float3(0.0);
        float3 like = float3(0.0);
        float n = 0.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            float3 q = at(p + float2(float(x), float(y)) * away);
            all += q;
            float k = max(0.0, 1.0 - 8.0 * abs(dot(q, LIGHT) - light));
            like += q * k;
            n += k;
        }
        c += (like / n - c) * noise + (c - all / 9.0) * sharp;
    }
    c = slide(clamp(c, 0.0, 1.0), a);
    if (much > 0.0) { float3 x = clamp(c, 0.0, 1.0); c += (slide(x, l) - x) * much; }
    return half4(half3(clamp(c, 0.0, 1.0)), 1.0);
}
"""

/** Draws as fast as a finger moves. */
@RequiresApi(33)
private class Chip : Tones {
    private val shader = RuntimeShader(CHIP)
    /** One for each picture that is drawn; they are light, and hold on to nothing that is not drawn. */
    private val photos = java.util.WeakHashMap<Bitmap, BitmapShader>()

    override fun draw(on: DrawScope, image: ImageBitmap, e: PhotoEdit) {
        val bitmap = image.asAndroidBitmap()
        val sharp = (e["sharpness"] / 100 * Toner.SHARP).toFloat()
        val noise = (e["noise"] / 100).toFloat()
        if (!e.colours && sharp == 0f && noise == 0f) return on.drawImage(image)
        val look = e.look?.let { PhotoEdit.LOOKS[it.name] }
        shader.setInputShader("photo", photos.getOrPut(bitmap) { BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply { filterMode = BitmapShader.FILTER_MODE_LINEAR } })
        shader.setFloatUniform("most", image.width - 0.5f, image.height - 0.5f)
        shader.setFloatUniform("a", FloatArray(9) { (e[CHIP_SLIDERS[it]] / 100).toFloat() })
        shader.setFloatUniform("l", FloatArray(9) { ((look?.get(CHIP_SLIDERS[it]) ?: 0.0) / 100).toFloat() })
        shader.setFloatUniform("much", if (look == null) 0f else (e.look!!.strength / 100).toFloat())
        shader.setFloatUniform("sharp", sharp)
        shader.setFloatUniform("noise", noise)
        shader.setFloatUniform("away", Toner.step(image.width, image.height).toFloat())
        on.drawRect(ShaderBrush(shader), Offset.Zero, Size(image.width.toFloat(), image.height.toFloat()))
    }
    override suspend fun auto(image: ImageBitmap) = autoFor(image)
}

/** Draws a smaller picture, and that a moment later than the finger: the newest that is asked for, and none that was asked for before it. */
private class Processor(private val scope: CoroutineScope) : Tones {
    private class Small(val points: ByteArray, val w: Int, val h: Int)
    private val small = LinkedHashMap<ImageBitmap, Small>()
    private val made = object : LinkedHashMap<Pair<ImageBitmap, PhotoEdit>, ImageBitmap>(16, 0.75f, true) { override fun removeEldestEntry(e: MutableMap.MutableEntry<Pair<ImageBitmap, PhotoEdit>, ImageBitmap>) = size > KEPT }
    private val last = HashMap<ImageBitmap, ImageBitmap>()
    private val wanted = LinkedHashMap<Pair<ImageBitmap, String?>, PhotoEdit>()
    private var busy = false
    private var came by mutableIntStateOf(0)

    override fun draw(on: DrawScope, image: ImageBitmap, e: PhotoEdit) {
        came
        val only = e.copy(crop = null, adjust = e.adjust - "vignette")
        if (only.none) return on.drawImage(image)
        val now = made[image to only] ?: run {
            // One of each look at a time: six looks stand beside each other, and each is wanted.
            wanted[image to only.look?.name] = only
            next()
            last[image] ?: return on.drawImage(image)
        }
        on.scale(image.width.toFloat() / now.width, image.height.toFloat() / now.height, Offset.Zero) { drawImage(now) }
    }

    private fun next() {
        if (busy) return
        val (key, e) = wanted.entries.lastOrNull()?.toPair() ?: return
        wanted -= key
        val image = key.first
        busy = true
        scope.launch {
            val of = small[image] ?: withContext(Dispatchers.Default) { smaller(image) }.also { if (small.size > 2) small.clear(); small[image] = it }
            val now = withContext(Dispatchers.Default) { toned(of, e) }
            made[image to e] = now
            if (last.size > 2) last.clear()
            last[image] = now
            busy = false
            came++
            next()
        }
    }
    private fun smaller(image: ImageBitmap): Small {
        val from = image.asAndroidBitmap().let { if (it.config == Bitmap.Config.ARGB_8888) it else it.copy(Bitmap.Config.ARGB_8888, false) }
        val k = minOf(1f, MOST / maxOf(from.width, from.height))
        val b = if (k == 1f) from else from.scale((from.width * k).toInt().coerceAtLeast(1), (from.height * k).toInt().coerceAtLeast(1))
        return Small(b.points(), b.width, b.height)
    }
    private fun toned(s: Small, e: PhotoEdit): ImageBitmap {
        val to = ByteArray(s.points.size)
        val toner = Toner(e)
        IntStream.range(0, s.h).parallel().forEach { y -> toner.row(s.points, s.w, s.h, y, Toner.step(s.w, s.h), to, y * s.w * 4) }
        return createBitmap(s.w, s.h).apply { copyPixelsFromBuffer(ByteBuffer.wrap(to)) }.asImageBitmap()
    }
    override suspend fun auto(image: ImageBitmap) = autoFor(image)
    private companion object { const val KEPT = 12; const val MOST = 1024f }
}
