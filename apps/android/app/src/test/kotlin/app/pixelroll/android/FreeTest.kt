package app.pixelroll.android

import android.Manifest
import android.app.Activity
import android.content.Context
import android.os.SystemClock
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.backup.Checked
import app.pixelroll.android.backup.Free
import app.pixelroll.android.backup.Read
import app.pixelroll.android.data.Sync
import app.pixelroll.engine.Held
import app.pixelroll.engine.Stays
import java.time.Duration
import kotlinx.coroutines.delay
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
import org.robolectric.shadows.ShadowSystemClock

/** What may go from the phone. Nearly all of it is about what may not. */
@RunWith(RobolectricTestRunner::class)
class FreeTest {
    private val app get() = RuntimeEnvironment.getApplication() as App
    private val library = FakeLibrary()
    private lateinit var media: FakeMedia

    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        WorkManagerTestInitHelper.initializeTestWorkManager(app as Context, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION)
        app.db.belongTo("${library.url} usr_1 org_1")
        app.prefs.run { server = this@FreeTest.library.url; held = Held("t"); org = "org_1"; this.library = "lib_1"; wifiOnly = false; folders = setOf("Camera"); backup = true }
        media.put(Shot(1)); media.put(Shot(2))
        runBlocking { Backup.run(app, asked = false) }
        assertEquals("sent, and safe", 2, app.db.safeHere(Long.MAX_VALUE).size)
    }
    @After fun stop() { Free.pause = { delay(it) }; library.close(); app.db.close() }

    private fun check(): Checked = runBlocking {
        val (read, stay) = Free.read(app, app.db.safeHere(Long.MAX_VALUE))
        Free.prove(app, read).let { c -> Checked(c.go, (stay.keys + c.stay.keys).associateWith { (stay[it] ?: 0) + (c.stay[it] ?: 0) }, c.at) }
    }
    private fun nothing(why: Stays) = check().let { assertEquals(emptyList<Long>(), it.go.map { r -> r.file.id }); assertEquals(mapOf(why to 2), it.stay) }

    @Test fun `what is proven, and is the same file, may go`() {
        val c = check()
        assertEquals(listOf(1L, 2L), c.go.map { it.file.id })
        assertEquals(emptyMap<Stays, Int>(), c.stay)
    }

    // The server cannot be asked, or cannot say

    @Test fun `nothing goes when the server is not reached`() { library.close(); nothing(Stays.UNKNOWN) }
    @Test fun `nothing goes when the server fails, has no such question, or limits it`() { for (code in listOf(500, 502, 404, 405, 401)) { library.proveCode = code; nothing(Stays.UNKNOWN) } }
    @Test fun `nothing goes when a storage does not answer, when a copy could not be checked, and for any reason this app does not know`() {
        for (why in listOf("unreachable", "unchecked", "encrypted", "a_new_word")) { library.proof = { """{"assetId":"${it.id}","proven":false,"why":"$why"}""" }; nothing(Stays.UNKNOWN) }
    }
    @Test fun `nothing goes on an answer that is cut short`() {
        library.proof = { """{"assetId":"${it.id}"}""" }; nothing(Stays.UNKNOWN)
        library.proof = { """{"assetId":"${it.id}","proven":true}""" }; nothing(Stays.NOT_THERE)
        library.proof = { """{"assetId":"${it.id}","proven":true,"libraryId":"lib_1"}""" }; nothing(Stays.UNKNOWN)
        library.proof = { "{" }; nothing(Stays.UNKNOWN)
    }

    // It can, and says no

    @Test fun `a photo that lacks a copy stays, and the other may go`() {
        val yes = library.proof
        val first = library.photos.keys.first()
        library.proof = { if (it.id == first) """{"assetId":"${it.id}","proven":false,"why":"copies_missing","copies":{"good":1,"wanted":2}}""" else yes(it) }
        val c = check()
        assertEquals(1, c.go.size)
        assertFalse(c.go.single().file.assetId == first)
        assertEquals(mapOf(Stays.COPIES to 1), c.stay)
    }
    @Test fun `what is in the trash, or gone from the library, stays`() {
        library.proof = { """{"assetId":"${it.id}","proven":false,"why":"trashed"}""" }; nothing(Stays.NOT_THERE)
        library.proof = { null }; nothing(Stays.NOT_THERE)
    }

    // Another file, library or account

    @Test fun `a file that changed since it was sent stays, also when the phone says nothing of it`() {
        // The same length and the same date.
        media.shots[1] = Shot(1, bytes = "photo X".toByteArray())
        val c = check()
        assertEquals(listOf(2L), c.go.map { it.file.id })
        assertEquals(mapOf(Stays.CHANGED to 1), c.stay)
    }
    @Test fun `a photo whose checksum or size is another in the library stays`() {
        library.proof = { """{"assetId":"${it.id}","proven":true,"libraryId":"lib_1","sizeBytes":7,"checksum":"${"0".repeat(40)}"}""" }; nothing(Stays.CHANGED)
        library.proof = { """{"assetId":"${it.id}","proven":true,"libraryId":"lib_1","sizeBytes":8,"checksum":"${it.sum}"}""" }; nothing(Stays.CHANGED)
    }
    @Test fun `a photo in another library stays`() {
        library.proof = { """{"assetId":"${it.id}","proven":true,"libraryId":"lib_2","sizeBytes":7,"checksum":"${it.sum}"}""" }
        nothing(Stays.NOT_THERE)
    }
    @Test fun `nothing goes when somebody signs in to another library while it is asked`() {
        val yes = library.proof
        library.proof = { app.prefs.library = "lib_2"; yes(it) }
        nothing(Stays.NOT_THERE)
    }
    @Test fun `nothing goes when somebody signs out while it is asked`() {
        val yes = library.proof
        library.proof = { app.prefs.held = null; yes(it) }
        nothing(Stays.NOT_THERE)
    }
    @Test fun `without the right to see where photos were taken nothing goes, and the server is not asked`() {
        shadowOf(app).denyPermissions(Manifest.permission.ACCESS_MEDIA_LOCATION)
        nothing(Stays.PLACE)
        assertEquals(emptyList<Int>(), library.asked)
    }

    // Between the answer and Android's question

    @Test fun `a file that changed or went after it was read is not asked about`() {
        val c = check()
        media.put(Shot(1, modified = 2000))
        assertEquals(listOf(2L), Free.asRead(app, c.go).map { it.file.id })
        media.shots.remove(2)
        assertEquals(emptyList<Long>(), Free.asRead(app, c.go).map { it.file.id })
    }
    @Test fun `an answer is old after a minute and a half`() {
        val c = check()
        assertFalse(c.old())
        ShadowSystemClock.advanceBy(Duration.ofSeconds(91))
        assertTrue("${SystemClock.elapsedRealtime()}", c.old())
    }

    // After it

    @Test fun `what went from the phone is still in the library and on the wall, is not sent again, and was not deleted`() {
        val c = check()
        media.shots.remove(1); media.generation++
        assertEquals(listOf(1L), Free.gone(app, c.go).map { it.file.id })
        assertEquals("both on the wall", 2, app.db.wall().size)
        assertEquals("both in the library", listOf(true, true), app.db.wall().map { it.assetId != null })
        assertEquals("none only here", 0, app.db.counts(setOf("Camera")).run { onlyHere + out })
        // The file comes back, under another number.
        val was = library.came.size
        media.put(Shot(7, bytes = "photo 1".toByteArray()))
        runBlocking { Backup.run(app, asked = false) }
        assertEquals("it is not held for one somebody deleted", 0, app.db.counts(setOf("Camera")).out)
        assertEquals(2, app.db.wall().size)
        assertTrue(library.came.size <= was + 1)
    }
    @Suppress("DEPRECATION") // As the answer comes in MainActivity.
    @Test fun `what went while the app was dead is looked up when it is back, and was not deleted either`() {
        assertEquals(2, check().go.size)
        media.shots.clear(); media.generation++
        // The page that asked is gone; Android gives the answer to the one it started in its place.
        val page = Robolectric.buildActivity(MainActivity::class.java).create().get()
        shadowOf(page).callOnActivityResult(1300, Activity.RESULT_CANCELED, null)
        val end = System.currentTimeMillis() + 10_000
        while (app.db.safeHere(Long.MAX_VALUE).isNotEmpty() && System.currentTimeMillis() < end) Thread.sleep(20)
        assertEquals(0, app.db.safeHere(Long.MAX_VALUE).size)
        val was = library.came.size
        runBlocking { Backup.run(app, asked = false); Sync.run(app.api, "org_1", app.db) }
        assertEquals("both on the wall", 2, app.db.wall().size)
        assertEquals("and not deleted by somebody", 0, app.db.counts(setOf("Camera")).out)
        assertEquals(was, library.came.size)
    }
    @Test fun `many are asked about twenty at a time`() {
        for (n in 3L..45) media.put(Shot(n))
        runBlocking { Backup.run(app, asked = false) }
        assertEquals(45, check().go.size)
        assertEquals(listOf(5, 20, 20), library.asked.sorted())
    }

    // The server wants to be asked more slowly

    /** Waiting takes no time here, and the clock goes on by it. */
    private fun quick() { Free.pause = { ShadowSystemClock.advanceBy(Duration.ofMillis(it)) } }
    private fun thousand(): List<Read> {
        for (n in 3L..1000) media.put(Shot(n))
        runBlocking { Backup.run(app, asked = false) }
        return runBlocking { Free.read(app, app.db.safeHere(Long.MAX_VALUE)) }.first.also { assertEquals(1000, it.size) }
    }

    @Test fun `two rounds of 500 straight after each other are all proven, with the server's own limit`() {
        val all = thousand()
        quick()
        library.limit = 30.0
        for (round in all.chunked(500)) {
            val c = runBlocking { Free.prove(app, round) }
            assertEquals(500, c.go.size)
            assertEquals(emptyMap<Stays, Int>(), c.stay)
            assertEquals(0, c.later.size)
            assertFalse("there is time to answer Android", c.left() < 40_000)
        }
    }
    @Test fun `what there is no time for is next, and is not said to be wrong`() {
        val all = thousand()
        quick()
        library.limit = 30.0
        // Most of this minute's questions are asked already.
        runBlocking { Free.prove(app, all.take(500)) }
        val c = runBlocking { Free.prove(app, all) }
        assertEquals(emptyMap<Stays, Int>(), c.stay)
        assertEquals("none is lost", 1000, c.go.size + c.later.size)
        assertTrue("${c.go.size}", c.go.size in 400..900)
        assertFalse(c.old())
        // Nothing at all is let through: nothing goes, and nothing is held against a photo.
        library.limit = 0.5
        val none = runBlocking { Free.prove(app, all.take(40)) }
        assertEquals(Triple(0, emptyMap<Stays, Int>(), 40), Triple(none.go.size, none.stay, none.later.size))
    }
}
