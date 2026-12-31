package app.pixelroll.android

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Fact
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Looked
import app.pixelroll.android.data.Looking
import app.pixelroll.android.ui.Cleaning
import app.pixelroll.android.ui.journeys
import app.pixelroll.engine.Held
import app.pixelroll.engine.Point
import app.pixelroll.engine.Several
import app.pixelroll.engine.Town
import app.pixelroll.engine.Towns
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.time.LocalDate
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.GraphicsMode

/** What Cleanup offers and what goes with it, and the albums of journeys. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CleanupTest {
    private val app get() = RuntimeEnvironment.getApplication() as App
    private val library = FakeLibrary()
    private lateinit var media: FakeMedia
    private val day = 86_400_000L

    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        WorkManagerTestInitHelper.initializeTestWorkManager(app as Context, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION, Manifest.permission.POST_NOTIFICATIONS)
        app.db.belongTo("${library.url} usr_1 org_1")
        app.prefs.run { server = this@CleanupTest.library.url; held = Held("t"); org = "org_1"; this.library = "lib_1"; hasStorage = true; wifiOnly = false; folders = setOf("Camera"); backup = true }
    }
    @After fun stop() { library.close(); app.db.close() }

    private fun sum(b: ByteArray) = MessageDigest.getInstance("SHA-1").digest(b).joinToString("") { "%02x".format(it) }
    private fun back() = runBlocking { Backup.run(app, asked = false) }
    private fun offered() = Cleaning.find(app)!!
    private fun local(id: Long, at: Long = id * 100_000, folder: String = "Camera", size: Long = id, modified: Long = 1) = Local(id, false, "Camera", folder, "$id.jpg", "image/jpeg", size, modified, at, 0, 40, 30)

    @Test fun `of two files that are one photo in the library, one goes and the photo stays`() {
        val same = "the same".toByteArray()
        media.put(Shot(1, bytes = same)); media.put(Shot(2, folder = "Download", bytes = same)); media.put(Shot(3))
        app.prefs.folders = setOf("Camera", "Download")
        back()
        assertEquals("both are the one", listOf("ast_${sum(same)}"), listOf(1L, 2L).mapNotNull { app.db.local(it)?.assetId }.distinct())
        assertEquals("the camera's stays", listOf(Several("l1", listOf("l2"))), offered().copies)
        assertEquals(emptyList<String>(), app.db.goWith(listOf(app.db.local(2)!!)))
        assertEquals(listOf("ast_${sum(same)}"), app.db.goWith(listOf(app.db.local(1)!!, app.db.local(2)!!)))
        assertEquals(1, app.db.goWith(listOf(app.db.local(3)!!)).size)
    }
    @Test fun `a file that is not in the library yet, and is the same as one that goes, keeps the photo there`() {
        app.db.seen(listOf(local(1, size = 7), local(2, size = 7)), all = false)
        media.put(Shot(1, bytes = "7 bytes".toByteArray(), modified = 1))
        back()
        val sent = app.db.local(1)!!
        assertTrue(sent.assetId != null)
        app.db.seen(listOf(local(2, size = 7)), all = false)
        app.db.hashed(local(2, size = 7), sent.sha1!!)
        assertEquals("otherwise it would never be backed up again", emptyList<String>(), app.db.goWith(listOf(sent)))
    }

    @Test fun `what somebody likes, edited, put into an album or said to keep is not offered, until the file is another`() {
        val all = (1L..6L).map { local(it) }
        app.db.seen(all, all = false)
        app.db.lookedAt(all.map { Looked(it, null, 0.1) })
        assertEquals((1..6).map { "l$it" }, offered().blurry.sorted())
        app.db.mark(listOf(1), favourite = true)
        app.db.edited(2, 2, 1, app.db.wall().first { it.localId == 3L }, "{}", 0)
        app.db.lock(listOf(4L), emptyList(), true)
        app.db.stays(listOf(5), true)
        assertEquals(listOf("l6"), offered().blurry)
        app.db.stays(listOf(5), false)
        assertEquals(listOf("l5", "l6"), offered().blurry.sorted())
        app.db.stays(listOf(5), true)
        app.db.seen(listOf(local(5, modified = 2)), all = false)
        app.db.lookedAt(listOf(Looked(local(5, modified = 2), null, 0.1)))
        assertEquals("another file by the same number", listOf("l5", "l6"), offered().blurry.sorted())
    }

    /** Leaves of a tree, or with `soft` what is left of anything far out of focus: slow waves of light. */
    private fun jpeg(seed: Int, soft: Boolean = false, quality: Int = 92): ByteArray {
        val b = Bitmap.createBitmap(800, 600, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.drawColor(Color.rgb(90, 110, 100))
        var r = seed * 7919L + 13
        fun next(n: Int): Int { r = (r * 48271) % 2147483647; return (r % n).toInt() }
        val p = Paint().apply { isAntiAlias = true }
        repeat(220) { p.color = Color.rgb(next(256), next(256), next(256)); val (x, y) = next(800).toFloat() to next(600).toFloat(); c.drawRect(x, y, x + 20 + next(60), y + 20 + next(60), p) }
        if (soft) b.setPixels(IntArray(800 * 600) { val v = (128 + 45 * sin(it % 800 / 25.0) + 45 * cos(it / 800 / 25.0)).toInt(); Color.rgb(v, v, v) }, 0, 800, 0, 0, 800, 600)
        return ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
    }
    @Test fun `it looks into each picture once, and finds the blurry one, the near copy and the exact one`() {
        // A second apart each, as FakeMedia has it.
        media.put(Shot(1, bytes = jpeg(1)))
        media.put(Shot(2, bytes = jpeg(1, quality = 70)))
        media.put(Shot(3, bytes = jpeg(2, soft = true)))
        media.put(Shot(200, bytes = jpeg(3)))
        media.put(Shot(400, folder = "Download", bytes = jpeg(3)))
        media.put(Shot(500, bytes = "no picture".toByteArray()))
        Backup.look(app)
        assertTrue(runBlocking { Looking.run(app) })
        assertEquals(0, app.db.leftToLook())
        val o = offered()
        assertEquals(listOf(Several("l200", listOf("l400"))), o.copies)
        assertEquals(listOf(Several("l1", listOf("l2"))), o.alike)
        assertEquals(listOf("l3"), o.blurry)
        assertEquals(null, Looking.left.value)
        // Nothing of it was sent anywhere, and nothing went.
        assertEquals(emptyList<String>(), library.came)
        assertEquals(6, media.shots.size)
    }

    @Test fun `it says so once a week at most, only when it is worth it, and never when that is off`() {
        val notes = shadowOf(app.getSystemService(NotificationManager::class.java))
        val now = System.currentTimeMillis()
        fun blurry(ids: LongRange) = ids.map { local(it) }.let { app.db.seen(it, all = false); app.db.lookedAt(it.map { l -> Looked(l, null, 0.1) }) }
        blurry(1L..19L)
        assertFalse(Looking.nudge(app, now))
        blurry(20L..25L)
        app.prefs.nudges = false
        assertFalse(Looking.nudge(app, now))
        app.prefs.nudges = true
        assertTrue(Looking.nudge(app, now))
        assertEquals(1, notes.size())
        assertFalse(Looking.nudge(app, now + 6 * day))
        assertTrue(Looking.nudge(app, now + 7 * day))
    }

    /** A month at home, and three days in Munnar with six photos each; two that nobody knows the place of. */
    private fun journey(id: (Int) -> Long, learn: (Local, Fact) -> Unit): List<Local> {
        val first = LocalDate.of(2026, 10, 1).toEpochDay()
        val home = (0 until 30).map { it to first + it }
        val away = (30 until 48).map { it to first + 30 + (it - 30) / 6 }
        return (home + away).map { (n, d) ->
            local(id(n), d * day + n * 60_000, size = 100L + n).also { l ->
                val at = if (n < 30) Triple("Thrissur", 10.5167, 76.2167) else Triple("Munnar", 10.0892, 77.0597)
                learn(l, Fact("l${l.id}", "${l.size}:1", "IN", "Kerala", at.first, at = Point(at.second, at.third), day = d.toInt()))
            }
        }
    }
    @Test fun `a journey is offered once somebody is back, and a no is remembered`() {
        app.db.seen(journey({ it + 1L }) { _, f -> app.db.learn(listOf(f)) }, all = false)
        val back = LocalDate.of(2026, 11, 20)
        assertEquals(emptyList<Any>(), journeys(app, LocalDate.of(2026, 11, 3)))
        val t = journeys(app, back).single()
        assertEquals("Munnar" to 18, t.town to t.photos.size)
        app.db.answer(t.firstDay, t.lastDay, true)
        assertEquals(emptyList<Any>(), journeys(app, back))
        app.db.answer(t.firstDay, t.lastDay, false)
        assertEquals(1, journeys(app, back).size)
        app.prefs.org = null
        assertEquals("without a library there is no album to make", emptyList<Any>(), journeys(app, back))
    }
    @Test fun `of a photo that only the library has, the town is near enough`() {
        val at = Towns.here.where(Town("Munnar", "Kerala", "IN"))!!
        assertTrue(at.kilometres(Point(10.0892, 77.0597)) < 10)
        assertEquals(null, Towns.here.where(Town("Nowhere at all", null, "IN")))
    }

    @Test fun `an album made without a network is made later, with those that are backed up later still`() {
        media.put(Shot(1))
        back()
        media.put(Shot(2, folder = "Trip"))
        Backup.look(app)
        val here = app.db.wall()
        app.db.makeAlbum("Munnar", here)
        assertEquals(listOf("Munnar"), app.db.newAlbums().map { it.value })
        app.prefs.server = "http://127.0.0.1:1"
        assertFalse(runBlocking { Changes.send(app) })
        assertEquals("it still waits", 1, app.db.newAlbums().size)
        app.prefs.server = library.url
        assertTrue(runBlocking { Changes.send(app) })
        assertEquals(emptyList<Any>(), app.db.newAlbums())
        assertEquals(listOf(app.db.local(1)!!.assetId), library.albums["alb_Munnar"])
        app.prefs.folders = setOf("Camera", "Trip")
        back()
        assertTrue(runBlocking { Changes.send(app) })
        assertEquals(listOf(1L, 2L).map { app.db.local(it)!!.assetId }, library.albums["alb_Munnar"])
        assertEquals("once", emptyList<Any>(), app.db.waits())
    }
    @Test fun `one that was made although the answer never came is not made twice`() {
        library.albums["alb_Munnar"] = emptyList()
        app.db.makeAlbum("Munnar", emptyList())
        assertTrue(runBlocking { Changes.send(app) })
        assertEquals(1, library.albums.size)
    }
}
