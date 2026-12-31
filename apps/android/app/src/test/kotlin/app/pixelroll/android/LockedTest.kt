package app.pixelroll.android

import android.Manifest
import android.content.Context
import android.net.Uri
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.MayGo
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Sync
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.mayGo
import app.pixelroll.android.ui.AsksAndroid
import app.pixelroll.android.ui.takeOff
import app.pixelroll.engine.Held
import app.pixelroll.engine.Search
import java.security.MessageDigest
import java.time.ZoneId
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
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
import org.robolectric.shadows.ShadowLooper

/** What is locked shows nowhere else, and there is a good copy of it at every moment. */
@RunWith(RobolectricTestRunner::class)
class LockedTest {
    private val app get() = RuntimeEnvironment.getApplication() as App
    private val library = FakeLibrary()
    private lateinit var media: FakeMedia

    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        WorkManagerTestInitHelper.initializeTestWorkManager(app as Context, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION)
        app.db.belongTo("${library.url} usr_1 org_1")
        app.prefs.run { server = this@LockedTest.library.url; held = Held("t"); org = "org_1"; this.library = "lib_1"; hasStorage = true; wifiOnly = false; folders = setOf("Camera"); backup = true }
        media.put(Shot(1, name = "IMG_1.jpg", modified = 1_700_000_000)); media.put(Shot(2))
    }
    @After fun stop() { library.close(); app.db.close() }

    private fun sum(id: Long) = MessageDigest.getInstance("SHA-1").digest("photo $id".toByteArray()).joinToString("") { "%02x".format(it) }
    private fun ast(id: Long) = "ast_${sum(id)}"
    private fun back() = runBlocking { Backup.run(app, asked = false) }
    /** Off the main thread, as the app does it: what was refused is told there, and a test that waited on it would wait for ever. */
    private fun send(): Boolean {
        val done = CompletableDeferred<Boolean>()
        app.scope.launch(Dispatchers.IO) { try { done.complete(Changes.all(app)) } catch (e: Throwable) { done.completeExceptionally(e) } }
        val end = System.currentTimeMillis() + 20_000
        while (!done.isCompleted && System.currentTimeMillis() < end) { ShadowLooper.idleMainLooper(); Thread.sleep(5) }
        assertTrue("it ends", done.isCompleted)
        return runBlocking { done.await() }
    }
    private fun wall() = app.db.wall().map { it.assetId ?: "l${it.localId}" }.toSet()
    private fun locked() = app.db.locked().map { it.assetId ?: "l${it.localId}" }.toSet()
    private fun lock(id: Long) = app.db.lock(emptyList(), listOf(ast(id)), true)

    /** Android, that is asked: `yes` takes the files away as it would. */
    private inner class Asked(val yes: Boolean) : AsksAndroid {
        val of = ArrayList<Long>()
        override fun ask(files: List<Uri>, then: () -> Unit) {
            of += files.map { it.lastPathSegment!!.toLong() }
            if (yes) { for (f in files) media.shots.remove(f.lastPathSegment!!.toLong()); media.generation++ }
            then()
        }
        override fun takeBack() = Unit
    }
    private fun off(android: AsksAndroid, some: Set<String>? = null) {
        takeOff(app, android, some)
        val end = System.currentTimeMillis() + 20_000
        while (app.taking.value != null && System.currentTimeMillis() < end) { ShadowLooper.idleMainLooper(); Thread.sleep(10) }
        assertEquals(null, app.taking.value)
    }

    @Test fun `a locked photo is on no other page, on the phone alone and in the library`() {
        Backup.look(app)
        app.db.lock(listOf(1L), emptyList(), true)
        assertEquals(setOf("l2"), wall())
        assertEquals(setOf("l1"), locked())
        assertEquals("it is not found either", listOf("l2"), app.db.find(Search(kind = Search.Kind.PHOTOS), emptyList(), ZoneId.systemDefault(), emptyList()).map { it.key })
        assertEquals("no folder is shown by it", 2L, Phone(app).folders(app.db.lockedHere().map { it.id }.toSet()).single().cover)
        // It is backed up as any other, and is locked in the library too.
        back(); send()
        assertEquals("locked", library.photos[ast(1)]!!.visibility)
        assertEquals("timeline", library.photos[ast(2)]!!.visibility)
        assertEquals(setOf(ast(2)), wall())
        assertEquals(setOf(ast(1)), locked())
        assertTrue(app.db.isLocked(Tile(ast(1), 0, false, 0, 0, true)))
        // Signed out, the wall is the phone's alone.
        app.db.leave()
        assertEquals(setOf("l2"), wall())
        assertEquals(setOf("l1"), locked())
        // Somebody else signs in: it is not theirs to see either.
        app.db.belongTo("another")
        Backup.lookAtAll(app)
        assertEquals(setOf("l2"), wall())
        assertEquals(setOf("l1"), locked())
    }

    @Test fun `what was locked elsewhere is locked here, also while the library is read anew`() {
        back()
        library.photos[ast(1)]!!.visibility = "locked"
        library.reset = true
        runBlocking { Sync.run(app.api, "org_1", app.db) }
        assertEquals(setOf(ast(2)), wall())
        assertEquals(setOf(ast(1)), locked())
        app.db.forgetLibrary()
        assertEquals("its file is not on the wall in between", setOf("l2"), wall())
    }

    @Test fun `a photo that came into the library by another way stays locked, and the library is told`() {
        Backup.look(app)
        app.db.lock(listOf(1L), emptyList(), true)
        app.db.hashed(app.db.local(1)!!, sum(1))
        library.photos[ast(1)] = FakeLibrary.Photo(ast(1), sum(1))
        app.prefs.backup = false
        runBlocking { Sync.run(app.api, "org_1", app.db) }
        assertEquals(setOf("l2"), wall())
        assertEquals(setOf(ast(1)), locked())
        send()
        assertEquals("locked", library.photos[ast(1)]!!.visibility)
    }

    @Test fun `somebody else's photo cannot be locked, and is where it was`() {
        back()
        library.theirs += ast(1)
        lock(1); send()
        assertEquals(setOf(ast(1), ast(2)), wall())
        val android = Asked(yes = true)
        off(android)
        assertEquals("and nothing of it is taken", emptyList<Long>(), android.of)
        assertEquals(2, media.shots.size)
    }

    // Off the phone, and back

    @Test fun `only a photo whose copies are proven leaves the gallery, and only that was locked`() {
        back(); lock(1); lock(2)
        val yes = library.proof
        library.proof = { if (it.id == ast(1)) """{"assetId":"${it.id}","proven":false,"why":"copies_missing","copies":{"good":1,"wanted":2}}""" else yes(it) }
        val android = Asked(yes = true)
        off(android)
        assertEquals(listOf(2L), android.of)
        assertEquals("the other is still a file", setOf(1L), media.shots.keys.toSet())
        assertEquals("both are in Locked", setOf(ast(1), ast(2)), locked())
        assertEquals("other apps still show one", listOf(1L), app.db.lockedHere().map { it.id })
    }
    @Test fun `nothing leaves without a backup, without a network, when the storages cannot say, or on a no`() {
        Backup.look(app)
        app.db.lock(listOf(1L), emptyList(), true)
        Asked(yes = true).let { off(it); assertEquals("not backed up", emptyList<Long>(), it.of) }
        back(); send()
        library.proveCode = 502
        Asked(yes = true).let { off(it); assertEquals("nobody can say", emptyList<Long>(), it.of) }
        library.proveCode = 200
        Asked(yes = false).let { off(it); assertEquals(listOf(1L), it.of) }
        assertEquals("a no", 2, media.shots.size)
        lock(2)
        library.close()
        Asked(yes = true).let { off(it); assertEquals("no network", emptyList<Long>(), it.of) }
        assertEquals(2, media.shots.size)
    }

    @Test fun `taken out, the file is back as it was, and is one photo with the library's`() {
        back(); lock(1); send()
        off(Asked(yes = true))
        assertEquals(setOf(2L), media.shots.keys.toSet())
        val came = library.came.size
        app.db.lock(emptyList(), listOf(ast(1)), false)
        assertEquals("on the wall at once", setOf(ast(1), ast(2)), wall())
        assertTrue(send())
        val file = media.shots.values.single { it.id != 2L }
        assertEquals(listOf("IMG_1.jpg", "DCIM/Camera/", "photo 1"), listOf(file.name, file.path, String(file.bytes)))
        assertEquals("one photo, not two", setOf(ast(1), ast(2)), wall())
        assertEquals(2, app.db.wall().size)
        assertEquals(emptyList<Any>(), app.db.toPutBack())
        back()
        assertEquals("and not sent again", came, library.came.size)
    }
    @Test fun `without a network it comes later, and half a file or another is no file`() {
        back(); lock(1); send()
        off(Asked(yes = true))
        app.db.lock(emptyList(), listOf(ast(1)), false)
        library.spoils = { null }
        assertFalse(send())
        library.spoils = { it.copyOf(3) }
        assertFalse(send())
        assertEquals("nothing is left of it", setOf(2L), media.shots.keys.toSet())
        assertEquals("on the wall all the same", setOf(ast(1), ast(2)), wall())
        library.spoils = { it }
        assertTrue(send())
        assertEquals(2, media.shots.size)
    }
    @Test fun `another app's folder is shut, and then it is in one of ours`() {
        media.put(Shot(1, name = "IMG_1.jpg", path = "Android/media/chat/"))
        back(); lock(1); send()
        off(Asked(yes = true))
        app.db.lock(emptyList(), listOf(ast(1)), false)
        assertTrue(send())
        assertEquals("Pictures/PixelRoll/", media.shots.values.single { it.id != 2L }.path)
    }
    @Test fun `the test version on its own server takes nothing off a phone`() {
        assertEquals(MayGo.YES, mayGo(app))
        app.prefs.server = BuildConfig.SERVER
        assertEquals(MayGo.TEST, mayGo(app))
        app.prefs.held = null
        assertEquals(MayGo.SIGNED_OUT, mayGo(app))
    }
}
