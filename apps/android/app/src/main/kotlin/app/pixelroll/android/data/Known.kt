package app.pixelroll.android.data

import android.media.MediaMetadataRetriever
import android.provider.MediaStore
import androidx.exifinterface.media.ExifInterface
import app.pixelroll.android.App
import app.pixelroll.engine.About
import app.pixelroll.engine.Album
import app.pixelroll.engine.Point
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.Town
import app.pixelroll.engine.Towns
import app.pixelroll.engine.countryName
import app.pixelroll.engine.json
import java.io.FileInputStream
import java.io.IOException
import java.time.LocalDate
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer

/**
 * What photos can be found by besides their name and time: places, cameras, tags, words and
 * albums. It is brought here beforehand, so that looking for something asks nobody. What the
 * phone alone has is read out of the files, each once; what the library has, it says itself.
 */
object Known {
    private val one = Mutex()
    private val more = MutableStateFlow(0)
    /** Goes up when there is more to find. */
    val learned: StateFlow<Int> = more

    /** Goes on where it was stopped. Nobody waits for it, and whoever comes second leaves. */
    suspend fun run(app: App) {
        if (!one.tryLock()) return
        try {
            withContext(Dispatchers.IO) { library(app); phone(app) }
        } finally {
            one.unlock()
        }
    }

    private suspend fun library(app: App) {
        val org = app.prefs.org?.takeIf { app.prefs.session != null } ?: return
        try {
            while (true) {
                val ids = app.db.toAsk(500)
                if (ids.isEmpty()) break
                val said = app.api.about(org, ids)
                // One that the server says nothing of is not asked about for ever.
                app.db.learn(ids.map { fact(it, said[it] ?: About()) })
                more.value++
            }
            val albums = app.api.albums(org)
            albums(app, org, albums)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            // The rest comes the next time the app is opened.
        } catch (_: IOException) {
        } catch (_: IllegalArgumentException) {
        }
    }

    /** What is in each, once: after that the change feed says what comes and goes (Sync.kt). */
    private suspend fun albums(app: App, org: String, all: List<Album>) {
        app.db.word("albums:$org", json.encodeToString(ListSerializer(Album.serializer()), all))
        for (a in all) if (app.db.word("read:${a.id}") == null) {
            val ids = HashSet<String>()
            var at: String? = null
            do { val p = app.api.albumAssets(org, a.id, at); p.data.mapTo(ids) { it.id }; at = p.meta.cursor } while (at != null)
            app.db.placed(a.id, ids)
            more.value++
        }
    }

    private suspend fun phone(app: App) {
        val phone = Phone(app)
        if (phone.access() == Access.NONE) return
        // Without the right to it Android leaves the place out. Given later, each is read once more.
        val how = if (phone.placesKept()) "" else ":-"
        while (true) {
            val some = app.db.toRead(100, how)
            if (some.isEmpty()) return
            app.db.learn(some.map { f -> currentCoroutineContext().ensureActive(); read(app, f, how) })
            more.value++
        }
    }

    private fun read(app: App, f: Local, how: String): Fact {
        val stamp = "${f.size}:${f.modified}$how"
        // Whatever is in the way, as a card that was taken out: the photo is there without this.
        return try {
            val uri = Phone.uri(f.id, f.video).let { if (how.isEmpty()) MediaStore.setRequireOriginal(it) else it }
            app.contentResolver.openFileDescriptor(uri, "r")?.use { fd ->
                if (f.video) {
                    val m = MediaMetadataRetriever()
                    try { m.setDataSource(fd.fileDescriptor); fact(f, stamp, m.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION)?.let(::placeIn), null, emptyList()) } finally { m.release() }
                } else {
                    val x = ExifInterface(FileInputStream(fd.fileDescriptor))
                    val make = x.getAttribute(ExifInterface.TAG_MAKE)?.trim()
                    fact(f, stamp, x.latLong?.let { (lat, lon) -> lat to lon }, x.getAttribute(ExifInterface.TAG_MODEL)?.trim()?.ifEmpty { null }, listOf(make, x.getAttribute(ExifInterface.TAG_IMAGE_DESCRIPTION)), dayIn(x.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)))
                }
            }
        } catch (_: IOException) { null } catch (_: RuntimeException) { null } ?: Fact("l${f.id}", stamp)
    }
    private fun fact(f: Local, stamp: String, at: Pair<Double, Double>?, camera: String?, words: List<String?>, day: Int? = null): Fact {
        // 0, 0 is what some cameras write when they do not know.
        val there = at?.takeIf { it != 0.0 to 0.0 }
        val t = there?.let(Towns.here::nearest)
        return Fact("l${f.id}", stamp, t?.country, t?.state, t?.city, camera, words + camera + namesOf(t), at = there?.let { Point(it.first, it.second) }, day = day)
    }
    private fun fact(id: String, a: About): Fact {
        val t = a.place?.let { Town(it.city.orEmpty(), it.state, it.country) }
        val camera = a.said("model")
        return Fact(id, "1", t?.country, t?.state, t?.city?.ifEmpty { null }, camera, listOf(a.said("title"), a.said("description"), a.said("make"), camera) + namesOf(t) + a.tags.map { it.name }, a.tags.map { it.name })
    }
    /** The country both as the phone calls it and in English, as the rest of the list is. */
    private fun namesOf(t: Town?): List<String?> = if (t == null) emptyList() else listOf(t.city, t.state, countryName(t.country), countryName(t.country, Locale.ENGLISH))

    /** As a camera writes it, by its own clock: "2026:12:24 10:00:00". */
    internal fun dayIn(s: String?): Int? = s?.take(10)?.replace(':', '-')?.let { runCatching { LocalDate.parse(it).toEpochDay().toInt() }.getOrNull() }?.takeIf { it > 0 }
    /** As a video says it: "+27.7172+085.3240/", at times with a height after it. */
    internal fun placeIn(s: String): Pair<Double, Double>? = Regex("^([+-]\\d+(?:\\.\\d+)?)([+-]\\d+(?:\\.\\d+)?)").find(s)?.destructured?.let { (lat, lon) -> lat.toDouble() to lon.toDouble() }
}
