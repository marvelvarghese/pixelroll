package app.pixelroll.android.ui

import android.os.SystemClock
import android.util.LruCache
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import app.pixelroll.android.App
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Remade
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Pictures
import app.pixelroll.android.wall.Shot
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.toBitmap
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** One of the library's pictures of a photo. An edit makes others of it, under the same address; what was kept of the ones before does not stand for them. */
fun fromLibrary(app: App, t: Tile, part: String): ImageRequest? {
    val url = app.api.file(app.prefs.org ?: return null, t.assetId ?: return null, if (t.look == "o") "original" else if (Remade.young(t)) "full" else part)
    return ImageRequest.Builder(app).data(url).diskCacheKey(if (t.editedThere) "$url ${t.look}" else url).build()
}

private suspend fun load(app: App, what: Any, px: Int): ImageBitmap? {
    val r = SingletonImageLoader.get(app).execute(((what as? ImageRequest)?.newBuilder(app) ?: ImageRequest.Builder(app).data(what)).size(px).memoryCachePolicy(CachePolicy.DISABLED).build())
    return (r as? SuccessResult)?.image?.toBitmap()?.asImageBitmap()
}
/** The original of a photo that was edited somewhere else, with its shape, which only the original says. Its picture, where the library had to give it. */
suspend fun shaped(app: App, t: Tile): Pair<Tile, ImageBitmap?> {
    if (t.ratio > 0) return t to null
    val p = fromLibrary(app, t, "original")?.let { load(app, it, Pictured.LARGE) } ?: throw IOException("no original")
    return t.wide(p.width.toFloat() / p.height) to p
}

/**
 * The pictures of the wall and the viewer, in three sizes. A file on this phone comes
 * from the phone, everything else from the library. What is asked for last comes first:
 * a wall that flies past does not wait for what is gone already.
 */
class Pictured(private val app: App, private val scope: CoroutineScope) : Pictures {
    private val held = object : LruCache<String, ImageBitmap>((Runtime.getRuntime().maxMemory() / 3).coerceAtMost(256L shl 20).toInt()) {
        override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4
    }
    private class Ask(val key: String, val tile: Tile, val px: Int)
    private val waits = LinkedHashMap<String, Ask>()
    private val runs = HashSet<String>()
    private val failed = HashMap<String, Long>()
    /** Counts what came, so that whoever draws draws again. */
    private var came by mutableIntStateOf(0)

    override fun get(shot: Shot, px: Int): ImageBitmap? {
        came
        val t = shot.of as? Tile ?: return null
        val want = SIZES.indexOfFirst { px <= it }.let { if (it < 0) SIZES.lastIndex else it }
        held.get(name(t, want))?.let { return it }
        ask(t, want)
        // A larger one is as good, a smaller one better than none.
        for (i in want + 1..SIZES.lastIndex) held.get(name(t, i))?.let { return it }
        for (i in want - 1 downTo 0) held.get(name(t, i))?.let { return it }
        // Before a whole photo is there, a small one is, sooner.
        if (want == SIZES.lastIndex) ask(t, 1)
        return null
    }

    /** One that was just made is there at once, and nobody waits for its file. */
    fun put(t: Tile, image: ImageBitmap) { held.put(name(t, SIZES.lastIndex), image); came++ }

    private fun name(t: Tile, size: Int) = "$size:${t.key}${t.look}"

    private fun ask(t: Tile, size: Int) {
        val key = name(t, size)
        if (key in runs) return
        failed[key]?.let { if (SystemClock.uptimeMillis() - it < AGAIN) return }
        waits.remove(key)
        waits[key] = Ask(key, t, SIZES[size])
        if (waits.size > MOST) waits.remove(waits.keys.first())
        next()
    }

    private fun next() {
        while (runs.size < AT_ONCE) {
            val a = waits.remove(waits.keys.lastOrNull() ?: return) ?: return
            runs += a.key
            scope.launch {
                val image = from(a.tile, a.px).firstNotNullOfOrNull { load(app, it, a.px) }
                runs -= a.key
                if (image != null) { held.put(a.key, image); failed -= a.key; came++ } else failed[a.key] = SystemClock.uptimeMillis()
                next()
            }
        }
    }

    /** Where it may be, the nearest first. */
    private fun from(t: Tile, px: Int): Sequence<Any> = sequence {
        if (t.localId != 0L) yield(if (t.video || px < SIZES.last()) LocalThumb(t.localId, t.video, px) else Phone.uri(t.localId, false))
        fromLibrary(app, t, if (px < SIZES.last()) "thumbnail" else "preview")?.let { yield(it) }
    }

    companion object {
        /** As large as one is ever shown whole. */
        const val LARGE = 2048
        private val SIZES = listOf(160, 480, LARGE)
        private const val AT_ONCE = 8
        private const val MOST = 640
        private const val AGAIN = 15_000L
    }
}
