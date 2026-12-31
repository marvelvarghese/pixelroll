package app.pixelroll.android.data

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Size
import app.pixelroll.engine.FileChanged
import app.pixelroll.engine.FileSource
import coil3.ImageLoader
import coil3.asImage
import coil3.decode.DataSource
import coil3.fetch.FetchResult
import coil3.fetch.Fetcher
import coil3.fetch.ImageFetchResult
import coil3.key.Keyer
import coil3.request.Options
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.InputStream
import java.time.Instant
import java.util.Locale

/** @param closed everything in it is locked: then no photo stands for it */
data class Folder(val id: String, val name: String, val count: Int, val cover: Long, val coverVideo: Boolean, val closed: Boolean = false)
enum class Access { ALL, SOME, NONE }

/** The photos and videos on the phone, as Android's MediaStore lists them. */
class Phone(private val c: Context) {
    private fun has(p: String) = c.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    fun access(): Access = when {
        Build.VERSION.SDK_INT < 33 -> if (has(Manifest.permission.READ_EXTERNAL_STORAGE)) Access.ALL else Access.NONE
        has(Manifest.permission.READ_MEDIA_IMAGES) && has(Manifest.permission.READ_MEDIA_VIDEO) -> Access.ALL
        Build.VERSION.SDK_INT >= 34 && has(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) -> Access.SOME
        has(Manifest.permission.READ_MEDIA_IMAGES) || has(Manifest.permission.READ_MEDIA_VIDEO) -> Access.SOME
        else -> Access.NONE
    }
    /** Without it Android takes the place out of every photo it hands over. */
    fun placesKept() = has(Manifest.permission.ACCESS_MEDIA_LOCATION)

    /** Every photo and video, or those that changed since MediaStore stood at `since`. Files still being written are not listed. */
    fun list(since: Long? = null): List<Local> {
        if (access() == Access.NONE) return emptyList()
        val out = ArrayList<Local>()
        val f = MediaStore.Files.FileColumns._ID
        val m = MediaStore.MediaColumns.SIZE
        val columns = arrayOf(
            f, MediaStore.Files.FileColumns.MEDIA_TYPE, MediaStore.MediaColumns.BUCKET_ID, MediaStore.MediaColumns.BUCKET_DISPLAY_NAME, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.MIME_TYPE,
            m, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.DATE_TAKEN, MediaStore.MediaColumns.DURATION, MediaStore.MediaColumns.WIDTH, MediaStore.MediaColumns.HEIGHT, MediaStore.MediaColumns.ORIENTATION,
        )
        val kinds = "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN (${MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE}, ${MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO})"
        val newer = if (since != null && Build.VERSION.SDK_INT >= 30) " AND ${MediaStore.MediaColumns.GENERATION_MODIFIED} > $since" else ""
        c.contentResolver.query(FILES, columns, kinds + newer, null, null)?.use { q ->
            while (q.moveToNext()) {
                val size = q.getLong(6)
                if (size <= 0) continue
                val modified = q.getLong(7)
                // Held upright, a camera still writes the picture lying down, and says so beside it.
                val lies = q.getInt(12) % 180 != 0
                out += Local(
                    q.getLong(0), q.getInt(1) == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO, q.getString(2) ?: "", q.getString(3) ?: "", q.getString(4) ?: "${q.getLong(0)}",
                    q.getString(5) ?: "application/octet-stream", size, modified, q.getLong(8).takeIf { it > 0 } ?: (modified * 1000), q.getLong(9), q.getInt(if (lies) 11 else 10), q.getInt(if (lies) 10 else 11),
                )
            }
        }
        return out
    }

    /** The folder of each on the phone, as "DCIM/Camera/": for a file that is to come back to it. */
    fun paths(ids: List<Long>): Map<Long, String> = ids.chunked(500).flatMap { some ->
        c.contentResolver.query(FILES, arrayOf(MediaStore.Files.FileColumns._ID, MediaStore.MediaColumns.RELATIVE_PATH), "${MediaStore.Files.FileColumns._ID} IN (${some.joinToString(",")})", null, null)
            ?.use { q -> buildList { while (q.moveToNext()) add(q.getLong(0) to q.getString(1).orEmpty()) } }.orEmpty()
    }.toMap()

    /** Where MediaStore stands: its version changes when it was built anew, and then ids mean other files. */
    fun stand(): Pair<String, Long> = MediaStore.getVersion(c, VOLUME) to (if (Build.VERSION.SDK_INT >= 30) MediaStore.getGeneration(c, VOLUME) else 0L)

    /** @param locked files that stand for no folder: what is locked is on no other page */
    fun folders(locked: Set<Long> = emptySet()): List<Folder> = list().groupBy { it.folderId }.map { (id, all) ->
        val open = all.filter { it.id !in locked }
        val newest = open.ifEmpty { all }.maxBy { it.takenAt }
        Folder(id, newest.folder, all.size, newest.id, newest.video, closed = open.isEmpty())
    }.sortedWith(compareByDescending<Folder> { it.name.equals("camera", true) }.thenByDescending { it.count })

    fun source(i: Local): FileSource = PhoneFile(c, i, placesKept())

    companion object {
        val VOLUME: String = MediaStore.VOLUME_EXTERNAL
        val FILES: Uri = MediaStore.Files.getContentUri(VOLUME)
        /** The number MediaStore gives the camera's folder, also before there is one: it is made from its path. */
        val CAMERA: String get() = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM), "Camera").path.lowercase(Locale.ROOT).hashCode().toString()
        fun uri(id: Long, video: Boolean): Uri =
            ContentUris.withAppendedId(if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
    }
}

/** The original, its place included where the person allows that. */
private class PhoneFile(private val c: Context, private val i: Local, private val withPlace: Boolean) : FileSource {
    override val name = i.name
    override val type = i.mime
    override val takenAt: String = Instant.ofEpochMilli(i.takenAt).toString()
    override val folder = i.folder.ifEmpty { null }
    override val deviceAssetId = i.id.toString()
    private val uri = Phone.uri(i.id, i.video).let { if (withPlace) MediaStore.setRequireOriginal(it) else it }
    /** By the file itself: with its place taken out a photo can be another size than MediaStore says. */
    override val size: Long by lazy { descriptor().use { it.statSize } }
    private fun descriptor() = try { c.contentResolver.openFileDescriptor(uri, "r") } catch (_: FileNotFoundException) { null } ?: throw FileChanged()
    override fun open(from: Long): InputStream {
        val fd = descriptor()
        if (fd.statSize < from) { fd.close(); throw FileChanged() }
        return object : FileInputStream(fd.fileDescriptor) {
            override fun close() { super.close(); fd.close() }
        }.also { it.channel.position(from) }
    }
}

/** A small picture of something on the phone; Android keeps these, so it is quick. */
data class LocalThumb(val id: Long, val video: Boolean, val px: Int = 320) {
    class Key : Keyer<LocalThumb> { override fun key(data: LocalThumb, options: Options) = "phone:${data.id}:${data.px}" }
    class Factory : Fetcher.Factory<LocalThumb> {
        override fun create(data: LocalThumb, options: Options, imageLoader: ImageLoader) = object : Fetcher {
            override suspend fun fetch(): FetchResult = ImageFetchResult(
                options.context.contentResolver.loadThumbnail(Phone.uri(data.id, data.video), Size(data.px, data.px), null).asImage(), isSampled = true, DataSource.DISK,
            )
        }
    }
}
