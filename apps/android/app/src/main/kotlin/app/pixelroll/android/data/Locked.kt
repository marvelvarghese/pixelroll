package app.pixelroll.android.data

import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.backup.Backup
import app.pixelroll.engine.ApiError
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Photos that were locked and whose files left the phone, on their way back: the
 * original out of the library, under its old name, in its old folder and with its old
 * date; its place is in the file itself. Until it is here, byte for byte, nothing says so.
 */
object PutBack {
    private val one = Mutex()

    /** False when some are left that can come later. */
    suspend fun run(app: App): Boolean = one.withLock {
        val org = app.prefs.org ?: return@withLock true
        var all = true
        for (a in app.db.toPutBack()) try {
            // It never left, or somebody has put it back by hand.
            if (app.db.localOf(a.asset) == null) bring(app, org, a)
            app.db.isPutBack(a.asset)
        } catch (e: ApiError) {
            // Deleted for good meanwhile, by somebody who was asked: there is nothing to bring.
            if (e.code == "not_found") app.db.isPutBack(a.asset) else all = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: IOException) {
            all = false
        } catch (_: RuntimeException) {
            // MediaStore would not have it, as with a card that was taken out.
            all = false
        }
        all
    }

    private suspend fun bring(app: App, org: String, a: PutAway) {
        val r = app.contentResolver
        val into = if (a.video) MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) else MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        fun row(path: String): Uri? = r.insert(into, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, a.name)
            put(MediaStore.MediaColumns.MIME_TYPE, a.mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, path)
            put(MediaStore.MediaColumns.DATE_TAKEN, a.taken)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        })
        // Another app's own folder is not open to this one.
        val uri = (try { row(a.path) } catch (_: IllegalArgumentException) { null }) ?: row(if (a.video) "Movies/PixelRoll/" else "Pictures/PixelRoll/") ?: throw IOException("no room for it")
        var whole = false
        try {
            val sum = MessageDigest.getInstance("SHA-1")
            var size = 0L
            app.api.original(org, a.asset) { from ->
                (r.openOutputStream(uri, "w") ?: throw IOException("not to be written")).use { to ->
                    val some = ByteArray(1 shl 16)
                    while (true) { val n = from.read(some); if (n < 0) break; to.write(some, 0, n); sum.update(some, 0, n); size += n }
                }
            }
            if (size != a.size || sum.digest().joinToString("") { "%02x".format(it) } != a.sha1) throw IOException("not what went")
            // Where the file says no date of its own, Android goes by when it was changed.
            @Suppress("DEPRECATION")
            r.query(uri, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)?.use { if (it.moveToFirst()) it.getString(0)?.let { p -> runCatching { File(p).setLastModified(a.modified * 1000) } } }
            if (r.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null) == 0) throw IOException("not shown")
            whole = true
        } finally {
            if (!whole) runCatching { r.delete(uri, null, null) }
        }
        // It is the photo that the library has, and is not sent again.
        Backup.look(app)
        val id = uri.lastPathSegment?.toLongOrNull() ?: return
        app.db.local(id)?.let { app.db.back(listOf(it.copy(sha1 = a.sha1, assetId = a.asset))) }
    }
}

/** Whether a file may leave this phone's gallery at all, and why not. */
enum class MayGo { YES, OLD_ANDROID, SIGNED_OUT, TEST }
fun mayGo(app: App): MayGo = when {
    // Before Android 11 there is no question of Android's for it.
    Build.VERSION.SDK_INT < 30 -> MayGo.OLD_ANDROID
    app.prefs.session == null || !app.prefs.hasStorage -> MayGo.SIGNED_OUT
    onTestServer(app) -> MayGo.TEST
    else -> MayGo.YES
}
/** The test version on the server that it comes with, where anybody who knows an address can sign in with it. */
fun onTestServer(app: App) = BuildConfig.TEST_VERSION && app.prefs.server.trimEnd('/') == BuildConfig.SERVER.trimEnd('/')
