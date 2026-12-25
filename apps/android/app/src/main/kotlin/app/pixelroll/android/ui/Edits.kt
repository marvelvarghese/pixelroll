package app.pixelroll.android.ui

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.net.Uri
import android.provider.MediaStore
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.exifinterface.media.ExifInterface
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Edit
import app.pixelroll.android.wall.EditWords
import app.pixelroll.android.wall.Editor
import app.pixelroll.android.wall.Feel
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.nio.ByteBuffer
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request

/** The editor over the photo that is looked at. What is done there becomes a photo of its own beside the first one. */
@Composable
fun Editing(shell: Shell, edge: Edges) {
    val shot = shell.edits ?: return
    val app = shell.app
    val words = EditWords(
        stringResource(R.string.cancel), stringResource(R.string.done),
        listOf(R.string.adjust, R.string.looks, R.string.crop).map { stringResource(it) },
        listOf(R.string.light, R.string.contrast, R.string.colour, R.string.warmth).map { stringResource(it) },
        listOf(R.string.look_original, R.string.look_clear, R.string.look_petrol, R.string.look_late_sun, R.string.look_soft, R.string.look_black).map { stringResource(it) },
        listOf(R.string.as_taken, R.string.square, R.string.four_three, R.string.sixteen_nine).map { stringResource(it) },
        stringResource(R.string.straighten),
    )
    Editor(shot, shell.pictures, words, edge.top + 6.dp, edge.bottom + 14.dp, remember(shot) { { leave -> shell.leaves = { leave { } } } }, { shell.edits = null; shell.leaves = null }) { e ->
        val t = shot.of as? Tile ?: return@Editor
        app.scope.launch {
            val well = withContext(Dispatchers.IO) {
                try { Edits.save(app, t, e); Backup.look(app); true } catch (_: IOException) { false } catch (_: OutOfMemoryError) { false }
            }
            if (well) shell.feel(Feel.DONE)
            app.say(Say(app.getString(if (well) R.string.saved_new else R.string.went_wrong)))
        }
    }
}

private object Edits {
    /** More than this a phone may have no room for, twice at a time. */
    const val MOST = 50_000_000f
    /** What a photo says about itself and is still true of it. */
    val SAME = listOf(
        ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME_DIGITIZED, ExifInterface.TAG_DATETIME, ExifInterface.TAG_SUBSEC_TIME_ORIGINAL, "OffsetTimeOriginal", "OffsetTimeDigitized", "OffsetTime",
        ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL, ExifInterface.TAG_F_NUMBER, ExifInterface.TAG_EXPOSURE_TIME, ExifInterface.TAG_FOCAL_LENGTH, "PhotographicSensitivity", "ISOSpeedRatings",
        ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_GPS_LATITUDE_REF, ExifInterface.TAG_GPS_LONGITUDE, ExifInterface.TAG_GPS_LONGITUDE_REF, ExifInterface.TAG_GPS_ALTITUDE, ExifInterface.TAG_GPS_ALTITUDE_REF,
    )

    fun save(app: App, t: Tile, e: Edit) {
        val files = app.contentResolver
        val kept = File.createTempFile("edit", null, app.cacheDir)
        try {
            val here = if (t.localId != 0L) t.localId else t.assetId?.let { app.db.localOf(it)?.id }
            if (here != null) {
                val uri = Phone.uri(here, false).let { if (Phone(app).placesKept()) MediaStore.setRequireOriginal(it) else it }
                (files.openInputStream(uri) ?: throw FileNotFoundException()).use { from -> kept.outputStream().use(from::copyTo) }
            } else {
                val url = app.api.file(app.prefs.org ?: throw IOException(), t.assetId ?: throw IOException(), "original")
                app.http.newBuilder().addInterceptor(app.api.signing()).build().newCall(Request.Builder().url(url).build()).execute().use { r ->
                    if (!r.isSuccessful) throw IOException("${r.code}")
                    kept.outputStream().use { r.body.byteStream().copyTo(it) }
                }
            }
            val made = e.bake(read(kept).asImageBitmap()).asAndroidBitmap()
            val (folder, name) = here?.let { place(app, it) } ?: ("DCIM/Camera/" to "PixelRoll-${t.takenAt}")
            val about = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, name.substringBeforeLast('.') + "-edited.jpg")
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                put(MediaStore.Images.Media.RELATIVE_PATH, folder)
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val to = files.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, about) ?: throw IOException("no room")
            try {
                (files.openOutputStream(to) ?: throw FileNotFoundException()).use { if (!made.compress(Bitmap.CompressFormat.JPEG, 95, it)) throw IOException("not written") }
                tell(app, kept, to, t.takenAt)
                files.update(to, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
            } catch (x: IOException) {
                files.delete(to, null, null)
                throw x
            }
        } finally { kept.delete() }
    }

    private fun read(f: File): Bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(f.readBytes()))) { d, about, _ ->
        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        d.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
        val all = about.size.width.toFloat() * about.size.height
        if (all > MOST) sqrt(MOST / all).let { d.setTargetSize((about.size.width * it).toInt(), (about.size.height * it).toInt()) }
    }

    /** The folder it is in, where an app may put photos, and its name. */
    private fun place(app: App, id: Long): Pair<String, String>? =
        app.contentResolver.query(Phone.uri(id, false), arrayOf(MediaStore.Images.Media.RELATIVE_PATH, MediaStore.Images.Media.DISPLAY_NAME), null, null, null)?.use { q ->
            if (!q.moveToFirst()) return@use null
            val folder = q.getString(0).orEmpty()
            (if (folder.startsWith("DCIM/") || folder.startsWith("Pictures/")) folder else "Pictures/PixelRoll/") to (q.getString(1) ?: "$id")
        }

    /** Its time, its place and its camera come along, so that it stands beside the first one. */
    private fun tell(app: App, from: File, to: Uri, takenAt: Long) {
        val was = try { ExifInterface(from) } catch (_: IOException) { null }
        (app.contentResolver.openFileDescriptor(to, "rw") ?: throw FileNotFoundException()).use { fd ->
            val now = ExifInterface(fd.fileDescriptor)
            for (tag in SAME) was?.getAttribute(tag)?.let { now.setAttribute(tag, it) }
            if (now.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) == null) {
                val at = Instant.ofEpochMilli(takenAt).atZone(ZoneId.systemDefault())
                now.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, at.format(DateTimeFormatter.ofPattern("yyyy:MM:dd HH:mm:ss")))
                now.setAttribute("OffsetTimeOriginal", at.format(DateTimeFormatter.ofPattern("xxx")))
            }
            now.saveAttributes()
        }
    }
}
