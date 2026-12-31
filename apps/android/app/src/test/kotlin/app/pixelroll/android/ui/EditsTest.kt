package app.pixelroll.android.ui

import android.Manifest
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.ColorSpace
import androidx.exifinterface.media.ExifInterface
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.App
import app.pixelroll.android.FakeKeystore
import app.pixelroll.android.FakeMedia
import app.pixelroll.android.Shot
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Tile
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Copies
import app.pixelroll.engine.Held
import app.pixelroll.engine.OfEdit
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.Search
import app.pixelroll.engine.Toner
import app.pixelroll.engine.json
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.ZoneId
import kotlin.math.abs
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.GraphicsMode

/** An edit can be changed and taken back, and the original is never touched. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class EditsTest {
    private val app get() = RuntimeEnvironment.getApplication() as App
    private lateinit var media: FakeMedia

    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION)
    }
    @After fun stop() = app.db.close()

    /** Every point another colour, so that a turn cannot be taken for none. */
    private fun picture(w: Int, h: Int, colours: ColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)): Bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888, false, colours).also { b ->
        // Not by their bytes: those lie another way round here than on a phone.
        b.setPixels(IntArray(w * h) { Color.rgb((it % w) * 255 / (w - 1), (it / w) * 255 / (h - 1), ((it % w) * 7 + (it / w) * 13) % 256) }, 0, w, 0, 0, w, h)
    }
    private fun jpeg(b: Bitmap): ByteArray {
        val f = File.createTempFile("photo", ".jpg")
        f.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 95, it) }
        ExifInterface(f).apply { setLatLong(27.7172, 85.324); setAttribute(ExifInterface.TAG_MODEL, "X-T5"); setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, "2026:12:24 10:00:00"); saveAttributes() }
        return f.readBytes().also { f.delete() }
    }

    @Test fun `the picture that is kept has all of its points, in its own colours, whatever strip they are in`() {
        val from = picture(90, 700, ColorSpace.get(ColorSpace.Named.DISPLAY_P3))
        val e = PhotoEdit(adjust = mapOf("contrast" to 40.0, "sharpness" to 70.0))
        val made = Darkroom.make(from, e)
        assertEquals(listOf(90, 700), listOf(made.width, made.height))
        assertEquals(ColorSpace.get(ColorSpace.Named.DISPLAY_P3), made.colorSpace)
        val whole = from.points()
        val want = ByteArray(whole.size)
        val toner = Toner(e)
        for (y in 0 until 700) toner.row(whole, 90, 700, y, Toner.step(90, 700), want, y * 90 * 4)
        assertArrayEquals(want, made.points())
    }
    @Test fun `a quarter turn, a mirror and a part of it are what the format says`() {
        val from = picture(40, 30)
        val e = PhotoEdit(crop = PhotoEdit.Crop(0.25, 0.5, 0.5, 0.25, quarters = 1, mirror = true))
        val made = Darkroom.make(from, e)
        assertEquals(listOf(15, 10), listOf(made.width, made.height))
        for (x in 0 until 15) for (y in 0 until 10) {
            val (u, v) = PhotoEdit.source(PhotoEdit.Size(40.0, 30.0), e.crop, (x + 0.5) / 15, (y + 0.5) / 10)
            val a = made.getPixel(x, y)
            val b = from.getPixel((u * 40).toInt().coerceIn(0, 39), (v * 30).toInt().coerceIn(0, 29))
            // Between two points where the part does not begin at one.
            assertTrue("at $x, $y, from ${u * 40}, ${v * 30}: ${Integer.toHexString(a)}, not ${Integer.toHexString(b)}", abs(Color.red(a) - Color.red(b)) < 14 && abs(Color.green(a) - Color.green(b)) < 14)
        }
    }
    @Test fun `the corners get darker and the middle stays`() {
        val from = Bitmap.createBitmap(60, 60, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(200, 200, 200)) }
        val made = Darkroom.make(from, PhotoEdit(adjust = mapOf("vignette" to 100.0)))
        assertEquals(200.0, Color.red(made.getPixel(30, 30)).toDouble(), 2.0)
        assertEquals(200 * 0.3, Color.red(made.getPixel(0, 0)).toDouble(), 6.0)
    }

    private fun wall() = app.db.wall().map { it.key }
    private fun done(of: Tile, e: PhotoEdit): Tile { val first = app.db.editOf(of)?.let(app.db::first) ?: of; return Edits.done(app, first, e).also { it.settle() }.tile }

    @Test fun `one photo on the wall, changed again and taken back, with the original as it was`() {
        val bytes = jpeg(picture(80, 60))
        media.put(Shot(1, bytes = bytes)); media.put(Shot(2))
        Backup.look(app)
        val first = app.db.wall().single { it.localId == 1L }
        val made = done(first, PhotoEdit(adjust = mapOf("saturation" to -100.0), crop = PhotoEdit.Crop(quarters = 1)))
        assertEquals("it stands for the original", setOf("l2", made.key), wall().toSet())
        assertTrue(made.localId != 1L)
        val file = media.shots[made.localId]!!
        assertEquals("1-edited.jpg", file.name)
        BitmapFactory.decodeByteArray(file.bytes, 0, file.bytes.size).let { assertEquals(listOf(60, 80), listOf(it.width, it.height)); val p = it.getPixel(5, 70); assertEquals(Color.red(p).toDouble(), Color.blue(p).toDouble(), 6.0) }
        val said = ExifInterface(ByteArrayInputStream(file.bytes))
        assertEquals(listOf("X-T5", "2026:12:24 10:00:00"), listOf(said.getAttribute(ExifInterface.TAG_MODEL), said.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)))
        assertEquals(27.7172, said.latLong!![0], 0.001)

        // Opened again it is the original, with what was done to it.
        val e = app.db.editOf(made)!!
        assertEquals("l1", app.db.first(e)!!.key)
        assertEquals(PhotoEdit(adjust = mapOf("saturation" to -100.0), crop = PhotoEdit.Crop(quarters = 1)), PhotoEdit.read(json.parseToJsonElement(e.edit), PhotoEdit.Size(80.0, 60.0)))
        val again = done(made, PhotoEdit(adjust = mapOf("warmth" to 30.0)))
        assertEquals("only what PixelRoll made is replaced", setOf(1L, 2L, again.localId), media.shots.keys.toSet())
        assertEquals(setOf("l2", again.key), wall().toSet())
        assertEquals(listOf(again.key, "l1"), app.db.withFirst(listOf(again)).map { it.key })
        assertEquals("a photo without an edit is itself alone", 1, app.db.withFirst(app.db.wall().filter { it.localId == 2L }).size)

        done(again, PhotoEdit())
        assertEquals(setOf(1L, 2L), media.shots.keys.toSet())
        assertEquals(setOf("l1", "l2"), wall().toSet())
        assertEquals(null, app.db.editOf(first))
        assertArrayEquals("the original was never touched", bytes, media.shots[1]!!.bytes)
    }

    @Test fun `in the library the picture lies beside its original, and both are one photo`() {
        app.db.belongTo("me")
        app.prefs.run { held = Held("t"); org = "org_1"; library = "lib_1" }
        media.put(Shot(1, bytes = jpeg(picture(80, 60)), name = "Ridge.jpg"))
        Backup.look(app)
        val (sum, size) = "sum1" to app.db.local(1)!!.size
        fun there(edit: OfEdit? = null) = Asset("ast_1", "lib_1", "usr_1", "image", "image/jpeg", size, originalName = "Ridge.jpg", takenAt = "2026-12-24T10:00:00Z", width = 80, height = 60, checksum = sum, replicaState = "ok", copies = Copies(1, 1), edit = edit)
        app.db.local(1)!!.let { app.db.hashed(it, sum); app.db.sent(it.copy(sha1 = sum), there()) }
        val made = done(app.db.wall().single(), PhotoEdit(look = PhotoEdit.Look("soft", 100.0)))
        assertEquals("ast_1" to made.localId, app.db.wall().single().let { it.assetId to it.localId })
        val first = app.db.toSend()!!
        assertEquals(listOf(made.localId, 0), listOf(first.made, first.base))
        assertTrue(app.db.kept(first, there(OfEdit(1, "2026-12-24T11:00:00Z"))))
        assertEquals(null, app.db.toSend())
        assertEquals("the phone has that very picture", "ast_1" to made.localId, app.db.wall().single().let { it.assetId to it.localId })
        assertEquals("what the original is called finds it", listOf("ast_1"), app.db.find(Search(words = "ridge.jpg"), emptyList(), ZoneId.of("UTC"), emptyList()).map { it.key })
        // Room was made on the phone: both are only in the library now.
        for (id in listOf(1L, made.localId)) { media.shots.remove(id); app.db.gone(id) }
        assertEquals(listOf("ast_1"), wall())
        assertTrue(app.db.wall().single().editedThere)

        // The original comes back, and it is edited further here.
        media.put(Shot(1, bytes = jpeg(picture(80, 60)), name = "Ridge.jpg")); Backup.lookAtAll(app); app.db.back(listOf(app.db.local(1)!!.copy(sha1 = sum, assetId = "ast_1")))
        val again = done(app.db.wall().single(), PhotoEdit(look = PhotoEdit.Look("clear", 100.0)))
        assertEquals("ast_1" to again.localId, app.db.wall().single().let { it.assetId to it.localId })
        val second = app.db.toSend()!!
        assertEquals("it goes on from the one that is there", listOf(again.localId, 1), listOf(second.made, second.base))
        assertTrue(app.db.kept(second, there(OfEdit(2, "2026-12-24T12:00:00Z"))))
        assertEquals(emptyList<Long>(), app.db.old().map { it.made })
        assertEquals("one photo is all there is to delete", listOf("ast_1"), app.db.withFirst(app.db.wall()).map { it.key })
        assertEquals("with both of its files", setOf(1L, again.localId), app.db.filesOf(app.db.wall()).map { it.id }.toSet())

        // On the web it is edited once more, and that is what is shown.
        app.db.keep(listOf(there(OfEdit(3, "2026-12-24T13:00:00Z"))))
        assertEquals(listOf("ast_1"), wall())
        assertTrue(app.db.wall().single().editedThere)
        assertEquals(listOf(again.localId), app.db.old().map { it.made })
    }
    @Test fun `an edit that is copied goes onto others, the part that stays only when that is asked for, and comes off all of them`() = runBlocking<Unit> {
        for (id in 1L..3L) media.put(Shot(id, bytes = jpeg(picture(80, 60))))
        Backup.look(app)
        fun tile(id: Long) = app.db.wall().single { it.localId == id }
        val copied = PhotoEdit(adjust = mapOf("contrast" to 30.0), look = PhotoEdit.Look("petrol", 50.0), crop = PhotoEdit.Crop(quarters = 1))
        val own = done(tile(2), PhotoEdit(adjust = mapOf("tint" to 9.0), crop = PhotoEdit.Crop(mirror = true)))
        val before = own.key
        val (first, was) = Edits.paste(app, own, copied, crop = false)!!
        assertEquals("l2", first.key)
        val now = app.db.wall().single { it.key !in setOf("l1", "l3") }
        assertEquals(copied.copy(crop = PhotoEdit.Crop(mirror = true)), Edits.of(app, now))
        assertTrue(now.key != before)
        Edits.paste(app, tile(3), copied, crop = true)!!
        assertEquals(3, wall().size)
        assertEquals(setOf(copied), app.db.wall().mapNotNull { Edits.of(app, it) }.filter { it.crop?.quarters == 1 }.toSet())
        assertTrue(Edits.put(app, first, was))
        assertEquals("as it was before", PhotoEdit(adjust = mapOf("tint" to 9.0), crop = PhotoEdit.Crop(mirror = true)), Edits.of(app, app.db.wall().single { it.key !in setOf("l1") && Edits.of(app, it)?.crop?.mirror == true }))
    }
    @Test fun `a file that has its number later is not taken for it`() {
        media.put(Shot(1, bytes = jpeg(picture(80, 60))))
        Backup.look(app)
        val made = done(app.db.wall().single(), PhotoEdit(adjust = mapOf("tint" to 20.0)))
        media.put(Shot(made.localId, bytes = ByteArrayOutputStream().also { it.write(ByteArray(9)) }.toByteArray(), modified = 5000))
        Backup.look(app)
        assertEquals("both are there, and nothing is hidden", setOf("l1", made.key), wall().toSet())
    }
}
