package app.pixelroll.android.ui

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.Gainmap
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.Shader
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import androidx.exifinterface.media.ExifInterface
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Db
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Remade
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.EditWords
import app.pixelroll.android.wall.Editor
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.shades
import app.pixelroll.engine.Asset
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.Toner
import app.pixelroll.engine.json
import app.pixelroll.engine.way
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.nio.ByteBuffer
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.stream.IntStream
import kotlin.math.hypot
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import okhttp3.Request

/** What the editor is opened with: the original, and what was done to it. @param seen the picture that was made of it is what is looked at */
private class Before(val first: Tile, val edit: PhotoEdit, val seen: Boolean)

private suspend fun before(shell: Shell, first: Tile, edit: JsonElement, looks: Tile): Before {
    // Only the original itself says how large it is, where the phone does not have it.
    if (first.ratio <= 0) shell.app.say(Say(shell.app.getString(R.string.edit_opening)))
    val (whole, picture) = shaped(shell.app, first)
    if (picture != null) withContext(Dispatchers.Main) { shell.pictures.put(whole, picture) }
    return Before(whole, PhotoEdit.read(edit, PhotoEdit.Size(whole.ratio * 1000.0, 1000.0)) ?: PhotoEdit(), whole.key != looks.key || whole.localId != looks.localId || whole.look != looks.look)
}

/** The editor over the photo that is looked at. The original stays as it is; the picture that is made of it stands for it on the wall, and can be changed or taken back. */
@Composable
fun Editing(shell: Shell, edge: Edges) {
    val shot = shell.edits ?: return
    val app = shell.app
    val t = shot.of as? Tile ?: return
    val before by produceState<Before?>(null, shot) {
        value = withContext(Dispatchers.IO) {
            val e = app.db.editOf(t)
            val first = e?.let(app.db::first)
            if (e != null && first != null) before(shell, first, json.parseToJsonElement(e.edit), t)
            // Done on another phone or on the web.
            else if (t.editedThere) try { Edits.there(app, t)?.let { (a, edit) -> before(shell, app.db.first(a), edit, t) } } catch (x: IOException) { app.say(Say(app.getString(wordsFor(x)))); null }
            // Without its original, the picture is a photo like any other.
            else Before(t, PhotoEdit(), false)
        }
        if (value == null) { shell.edits = null; shell.leaves = null }
    }
    val b = before ?: return
    val words = EditWords(
        stringResource(R.string.cancel), stringResource(R.string.done), stringResource(R.string.undo_all),
        listOf(R.string.adjust, R.string.looks, R.string.crop).map { stringResource(it) }, stringResource(R.string.edit_auto), stringResource(R.string.more),
        SLIDER_WORDS.mapValues { stringResource(it.value) },
        listOf(R.string.look_original, R.string.look_clear, R.string.look_petrol, R.string.look_late_sun, R.string.look_soft, R.string.look_black).map { stringResource(it) },
        stringResource(R.string.strength), listOf(R.string.free, R.string.as_taken, R.string.square, R.string.four_three, R.string.sixteen_nine).map { stringResource(it) },
        stringResource(R.string.straighten), stringResource(R.string.rotate), stringResource(R.string.flip), stringResource(R.string.edit_newer),
    )
    val shown = remember(b) { shotsOf(listOf(b.first))[0] }
    Editor(shown, shell.pictures, rememberTones(), words, edge.top + 6.dp, edge.bottom + 14.dp, b.edit, b.seen, remember(shot) { { leave -> shell.leaves = { leave { } } } }, { shell.edits = null; shell.leaves = null }) { e ->
        app.scope.launch {
            if (!e.none) app.say(Say(app.getString(R.string.edit_saving)))
            val now = withContext(Dispatchers.IO) { try { Edits.done(app, b.first, e) } catch (_: IOException) { null } catch (_: OutOfMemoryError) { null } }
            if (now != null) {
                // Before the wall behind it hears of it, so that the viewer stays where it is.
                now.picture?.let { shell.pictures.put(now.tile, it) }
                if (shell.view.open && shell.view.shot?.key == shot.key) shell.view.swap(shotsOf(listOf(now.tile))[0])
                withContext(Dispatchers.IO) { now.settle() }
                Changes.soon(app)
                shell.feel(Feel.DONE)
            }
            app.say(Say(app.getString(if (now == null) R.string.went_wrong else if (e.none) R.string.edit_undone else if (now.smaller) R.string.edit_saved_smaller else R.string.edit_saved)))
        }
    }
}
private val SLIDER_WORDS = mapOf(
    "brightness" to R.string.brightness, "contrast" to R.string.contrast, "highlights" to R.string.highlights, "shadows" to R.string.shadows, "blackPoint" to R.string.black_point, "saturation" to R.string.saturation,
    "vibrance" to R.string.vibrance, "warmth" to R.string.warmth, "tint" to R.string.tint, "sharpness" to R.string.sharpness, "noise" to R.string.noise, "vignette" to R.string.vignette,
)

/** @param tile what is on the wall now @param settle writes it down and clears away what was made before */
class Made(val tile: Tile, val smaller: Boolean, val picture: ImageBitmap?, val settle: () -> Unit)

object Edits {
    /** What a photo says about itself and is still true of it. */
    private val SAME = listOf(
        ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME_DIGITIZED, ExifInterface.TAG_DATETIME, ExifInterface.TAG_SUBSEC_TIME_ORIGINAL, "OffsetTimeOriginal", "OffsetTimeDigitized", "OffsetTime",
        ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL, ExifInterface.TAG_F_NUMBER, ExifInterface.TAG_EXPOSURE_TIME, ExifInterface.TAG_FOCAL_LENGTH, "PhotographicSensitivity", "ISOSpeedRatings",
        ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_GPS_LATITUDE_REF, ExifInterface.TAG_GPS_LONGITUDE, ExifInterface.TAG_GPS_LONGITUDE_REF, ExifInterface.TAG_GPS_ALTITUDE, ExifInterface.TAG_GPS_ALTITUDE_REF,
    )

    /** The picture of this edit in place of the one before it, or with none the original again. */
    fun done(app: App, first: Tile, e: PhotoEdit): Made {
        val old = app.db.editOf(first)
        val kept = first.assetId?.let(app.db::asset)
        if (e.none) return Made(first, false, null) { old?.let { Remade.clear(app, it) }; kept?.edit?.let { app.db.wait(Db.UNEDIT, listOf(kept.id), "${it.revision}") } }
        val (to, small, picture) = save(app, first, e)
        val id = to.lastPathSegment!!.toLong()
        val (size, modified) = app.contentResolver.query(to, arrayOf(MediaStore.Images.Media.SIZE, MediaStore.Images.Media.DATE_MODIFIED), null, null, null)?.use { q -> if (q.moveToFirst()) q.getLong(0) to q.getLong(1) else null } ?: throw FileNotFoundException()
        val made = PhotoEdit.out(PhotoEdit.Size(first.ratio * 1000.0, 1000.0), e.crop)
        val look = Tile(kept?.id, id, false, first.takenAt, 0, kept != null && first.safe, if (kept == null) 0 else first.stack, favourite = first.favourite, ratio = (made.width / made.height).toFloat(), look = if (kept == null) "" else "m$id")
        return Made(look, small, picture) {
            // First that it stands for the original, and then that it is there: nothing is on the wall twice.
            app.db.edited(id, size, modified, first, e.json().toString(), kept?.edit?.revision ?: 0)
            Backup.look(app)
            if (kept == null && first.favourite) app.db.mark(listOf(id), favourite = true)
            if (kept?.visibility == "locked") app.db.lock(listOf(id), emptyList(), true)
            old?.let { Remade.clear(app, it) }
        }
    }
    /** What was done to it, or nothing. Of an edit that was not made on this phone the library is asked. */
    suspend fun of(app: App, t: Tile): PhotoEdit? {
        val e = app.db.editOf(t)
        val (first, edit) = if (e != null) (app.db.first(e) ?: t) to json.parseToJsonElement(e.edit) else if (t.editedThere) there(app, t)?.let { (a, edit) -> app.db.first(a) to edit } ?: return null else return null
        return PhotoEdit.read(edit, PhotoEdit.Size(shaped(app, first).first.ratio * 1000.0, 1000.0))?.takeUnless { it.none }
    }
    /** The photo and what was done to it, as the library has them now. */
    suspend fun there(app: App, t: Tile): Pair<Asset, JsonElement>? {
        val org = app.prefs.org ?: return null
        val saved = app.api.savedEdit(org, t.assetId ?: return null) ?: return null
        var a = app.db.asset(t.assetId)
        if (a?.edit?.updatedAt != saved.updatedAt) { a = app.api.asset(org, t.assetId); app.db.keep(listOf(a)); app.db.tell() }
        return a?.let { it to saved.edit }
    }
    /** As when it is done by hand, without anybody looking on. */
    fun put(app: App, first: Tile, e: PhotoEdit): Boolean = try { done(app, first, e).settle(); true } catch (_: IOException) { false } catch (_: OutOfMemoryError) { false }
    /**
     * Light, colour and the look of another photo's edit; the part that stays only if that was asked for.
     * @return the original and what was done to it before, or null when it did not work
     */
    suspend fun paste(app: App, t: Tile, e: PhotoEdit, crop: Boolean): Pair<Tile, PhotoEdit>? {
        val (first, was) = try {
            val was = of(app, t) ?: PhotoEdit()
            shaped(app, app.db.editOf(t)?.let(app.db::first) ?: t.assetId?.takeIf { t.editedThere }?.let(app.db::asset)?.let(app.db::first) ?: t).first to was
        } catch (_: IOException) { return null }
        val now = was.copy(version = e.version, adjust = e.adjust, look = e.look).let { if (crop) it.with(PhotoEdit.fit(PhotoEdit.Size(first.ratio * 1000.0, 1000.0), e.crop ?: PhotoEdit.Crop())) else it }
        return if (now == was || put(app, first, now)) first to was else null
    }

    private fun save(app: App, t: Tile, e: PhotoEdit): Triple<Uri, Boolean, ImageBitmap> {
        val files = app.contentResolver
        val kept = File.createTempFile("edit", null, app.cacheDir)
        val whole = File.createTempFile("edited", ".jpg", app.cacheDir)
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
            var small = false
            val made = Darkroom.make(Darkroom.read(kept, room(app)) { small = true }, e)
            whole.outputStream().use { if (!made.compress(Bitmap.CompressFormat.JPEG, 95, it)) throw IOException("not written") }
            tell(kept, whole, t.takenAt)
            val (folder, name) = here?.let { place(app, it) } ?: ("DCIM/Camera/" to "PixelRoll-${t.takenAt}")
            val about = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, name.substringBeforeLast('.') + "-edited.jpg")
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                put(MediaStore.Images.Media.RELATIVE_PATH, folder)
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val to = files.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, about) ?: throw IOException("no room")
            try {
                (files.openOutputStream(to) ?: throw FileNotFoundException()).use { out -> whole.inputStream().use { it.copyTo(out) } }
                files.update(to, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
            } catch (x: IOException) {
                files.delete(to, null, null)
                throw x
            }
            val k = minOf(1f, Pictured.LARGE.toFloat() / maxOf(made.width, made.height))
            return Triple(to, small, made.scale((made.width * k).toInt().coerceAtLeast(1), (made.height * k).toInt().coerceAtLeast(1)).asImageBitmap())
        } finally { kept.delete(); whole.delete() }
    }
    /** How many points there is memory for, twice: the photo and what is made of it. Every phone has it for 50 million. */
    private fun room(app: App): Long {
        val m = android.app.ActivityManager.MemoryInfo().also { app.getSystemService(android.app.ActivityManager::class.java).getMemoryInfo(it) }
        return maxOf(50_000_000L, (m.availMem - m.threshold) / 2 / 8)
    }

    /** The folder it is in, where an app may put photos, and its name. */
    private fun place(app: App, id: Long): Pair<String, String>? =
        app.contentResolver.query(Phone.uri(id, false), arrayOf(MediaStore.Images.Media.RELATIVE_PATH, MediaStore.Images.Media.DISPLAY_NAME), null, null, null)?.use { q ->
            if (!q.moveToFirst()) return@use null
            val folder = q.getString(0).orEmpty()
            (if (folder.startsWith("DCIM/") || folder.startsWith("Pictures/")) folder else "Pictures/PixelRoll/") to (q.getString(1) ?: "$id")
        }

    /** Its time, its place and its camera come along, so that it stands beside the first one. */
    private fun tell(from: File, to: File, takenAt: Long) {
        val was = try { ExifInterface(from) } catch (_: IOException) { null }
        val now = ExifInterface(to)
        for (tag in SAME) was?.getAttribute(tag)?.let { now.setAttribute(tag, it) }
        if (now.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) == null) {
            val at = Instant.ofEpochMilli(takenAt).atZone(ZoneId.systemDefault())
            now.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, at.format(DateTimeFormatter.ofPattern("yyyy:MM:dd HH:mm:ss")))
            now.setAttribute("OffsetTimeOriginal", at.format(DateTimeFormatter.ofPattern("xxx")))
        }
        now.saveAttributes()
    }
}

/** Makes the picture that is kept: all of its points, in its own colours, and with what makes it brighter on a screen that can. */
object Darkroom {
    /** So many rows at a time, for the memory's sake. */
    private const val ROWS = 256

    /** @param most points; a larger photo is made smaller, and `smaller` hears of it */
    fun read(f: File, most: Long, smaller: () -> Unit = {}): Bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(f.readBytes()))) { d, about, _ ->
        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        colours(about.colorSpace)?.let(d::setTargetColorSpace)
        val all = about.size.width.toDouble() * about.size.height
        if (all > most) sqrt(most / all).let { smaller(); d.setTargetSize((about.size.width * it).toInt(), (about.size.height * it).toInt()) }
    }.let { if (it.config == Bitmap.Config.ARGB_8888) it else it.copy(Bitmap.Config.ARGB_8888, false) }

    /** Null where its own can stay. Eight bits are too few for colours that are meant for a brighter light than a page's. */
    private fun colours(of: ColorSpace?): ColorSpace? = when {
        of == null -> ColorSpace.get(ColorSpace.Named.SRGB)
        of in listOf(ColorSpace.Named.SRGB, ColorSpace.Named.DISPLAY_P3, ColorSpace.Named.ADOBE_RGB).map { ColorSpace.get(it) } -> null
        of.isWideGamut -> ColorSpace.get(ColorSpace.Named.DISPLAY_P3)
        else -> ColorSpace.get(ColorSpace.Named.SRGB)
    }

    fun make(from: Bitmap, e: PhotoEdit): Bitmap {
        val size = PhotoEdit.Size(from.width.toDouble(), from.height.toDouble())
        val out = PhotoEdit.out(size, e.crop)
        val w = out.width.toInt()
        val h = out.height.toInt()
        val way = PhotoEdit.way(size, e.crop).let { Matrix().apply { setValues(floatArrayOf(it.a.toFloat(), it.b.toFloat(), it.c.toFloat(), it.d.toFloat(), it.e.toFloat(), it.f.toFloat(), 0f, 0f, 1f)) } }
        val colours = from.colorSpace ?: ColorSpace.get(ColorSpace.Named.SRGB)
        fun sheet(height: Int) = createBitmap(w, height, Bitmap.Config.ARGB_8888, false, colours)
        val made = sheet(h)
        val on = Canvas(made)
        val toner = Toner(e)
        if (toner.nothing) on.drawBitmap(from, way, SMOOTH)
        else {
            val step = Toner.step(w, h)
            val around = if (toner.around) step else 0
            val part = sheet(minOf(h, ROWS + 2 * around))
            val points = ByteArray(w * part.height * 4)
            val toned = ByteArray(w * minOf(h, ROWS) * 4)
            for (top in 0 until h step ROWS) {
                val rows = minOf(ROWS, h - top)
                val first = (top - around).coerceAtLeast(0).coerceAtMost(h - part.height)
                Canvas(part).run { drawColor(Color.BLACK); translate(0f, -first.toFloat()); drawBitmap(from, way, SMOOTH) }
                part.copyPixelsToBuffer(ByteBuffer.wrap(points))
                IntStream.range(0, rows).parallel().forEach { y -> toner.row(points, w, part.height, top - first + y, step, toned, y * w * 4) }
                val strip = sheet(rows)
                strip.copyPixelsFromBuffer(ByteBuffer.wrap(toned, 0, w * rows * 4).slice())
                on.drawBitmap(strip, 0f, top.toFloat(), OVER)
                strip.recycle()
            }
            part.recycle()
        }
        if (e["vignette"] > 0) {
            val dark = shades(out, e["vignette"])
            on.drawRect(0f, 0f, w.toFloat(), h.toFloat(), Paint().apply {
                isDither = true
                shader = RadialGradient(w / 2f, h / 2f, hypot(w.toFloat(), h.toFloat()) / 2, dark.map { it.second.toArgb() }.toIntArray(), dark.map { it.first }.toFloatArray(), Shader.TileMode.CLAMP)
            })
        }
        if (Build.VERSION.SDK_INT >= 34) from.gainmap?.let { g -> brighter(g, from, way, w, h)?.let(made::setGainmap) }
        return made
    }
    private val SMOOTH = Paint(Paint.FILTER_BITMAP_FLAG)
    private val OVER = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC) }

    /** How much brighter each part may be, turned and cut as the photo is. */
    @RequiresApi(34)
    private fun brighter(g: Gainmap, from: Bitmap, way: Matrix, w: Int, h: Int): Gainmap? {
        val was = g.gainmapContents.let { if (it.config == Bitmap.Config.HARDWARE) it.copy(Bitmap.Config.ARGB_8888, false) else it }
        val kx = was.width.toFloat() / from.width
        val ky = was.height.toFloat() / from.height
        // One that lies another way than its photo is of no use.
        if (kx <= 0 || kotlin.math.abs(kx / ky - 1) > 0.05f) return null
        val now = createBitmap((w * kx).toInt().coerceAtLeast(1), (h * ky).toInt().coerceAtLeast(1), was.config ?: Bitmap.Config.ARGB_8888)
        val m = Matrix().apply { setScale(1 / kx, 1 / ky); postConcat(way); postScale(now.width.toFloat() / w, now.height.toFloat() / h) }
        Canvas(now).drawBitmap(was, m, SMOOTH)
        return Gainmap(now).also {
            g.ratioMin.let { v -> it.setRatioMin(v[0], v[1], v[2]) }
            g.ratioMax.let { v -> it.setRatioMax(v[0], v[1], v[2]) }
            g.gamma.let { v -> it.setGamma(v[0], v[1], v[2]) }
            g.epsilonSdr.let { v -> it.setEpsilonSdr(v[0], v[1], v[2]) }
            g.epsilonHdr.let { v -> it.setEpsilonHdr(v[0], v[1], v[2]) }
            it.displayRatioForFullHdr = g.displayRatioForFullHdr
            it.minDisplayRatioForHdrTransition = g.minDisplayRatioForHdrTransition
        }
    }
}
