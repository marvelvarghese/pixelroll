package app.pixelroll.android.data

import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.ui.Say
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.json
import java.io.FileNotFoundException
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.jsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source

/**
 * The pictures that were made of edited photos go to the library, each beside its
 * original (PXE-2), once that is there. It is one photo everywhere then, and can be
 * edited further, or taken back, on another phone and on the web.
 */
object Remade {
    private val one = Mutex()
    /** For so long after an edit the small pictures of it may not be made yet, and the library gives the original's in their place. */
    const val YOUNG = 10 * 60_000L

    /** False when something is left that can go later. */
    suspend fun run(app: App): Boolean = one.withLock {
        val org = app.prefs.org ?: return@withLock true
        // Edited further somewhere else, or taken back there: that counts.
        for (e in app.db.old()) clear(app, e)
        // Nothing leaves the phone on the test server.
        if (app.prefs.session == null || onTestServer(app)) return@withLock true
        while (true) {
            val e = app.db.toSend() ?: return@withLock true
            // The next look at the library, or the next backup, comes back to it.
            if (app.prefs.wifiOnly && Backup.metered(app)) return@withLock true
            try {
                val now = app.api.keepEdit(org, e.asset!!, json.parseToJsonElement(e.edit).jsonObject, e.base, picture(app, e.made))
                // Not while a page is read that is older than this.
                val there = Sync.still { app.db.kept(e, now) }
                if (!there) { now.edit?.let { app.db.wait(Db.UNEDIT, listOf(now.id), "${it.revision}") }; if (!Changes.send(app)) return@withLock false }
            } catch (x: ApiError) {
                if (x.signedOut || x.passing) return@withLock x.signedOut
                // There is another edit of it by now, or it is not theirs to change. Neither is lost.
                app.db.forget(e)
                app.db.tell()
                app.say(Say(app.getString(R.string.edit_apart)))
            } catch (_: FileNotFoundException) {
                // Somebody deleted it just now.
                app.db.forget(e)
            } catch (_: IOException) {
                return@withLock false
            }
        }
        @Suppress("UNREACHABLE_CODE") true
    }

    private fun picture(app: App, id: Long) = object : RequestBody() {
        private val uri = Phone.uri(id, false)
        private val size = app.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: throw FileNotFoundException()
        override fun contentType() = "image/jpeg".toMediaType()
        override fun contentLength() = size
        override fun writeTo(sink: BufferedSink) { (app.contentResolver.openInputStream(uri) ?: throw FileNotFoundException()).source().use { sink.writeAll(it) } }
    }

    /** What was made here goes from the phone: this app made it, and can make it again. */
    fun clear(app: App, e: Edited) {
        app.db.forget(e)
        // One that this app may no longer delete, as after it was installed anew, stays as a photo of its own.
        if (e.here) try {
            app.contentResolver.delete(Phone.uri(e.made, false), null, null)
            app.db.gone(e.made)
        } catch (_: SecurityException) { }
        app.db.tell()
    }

    /** The library's picture of it may still be the original's. */
    fun young(t: Tile): Boolean = t.editedThere && runCatching { System.currentTimeMillis() - Instant.parse(t.look.drop(1)).toEpochMilli() < YOUNG }.getOrDefault(false)
}
