package app.pixelroll.android

import android.Manifest
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.backup.BackUpNow
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.backup.signOut
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Sync
import app.pixelroll.engine.End
import app.pixelroll.engine.Held
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities

/** The backup as a whole, with a phone and a server that are made up: what is sent, what is not, and what the app says of it. */
@RunWith(RobolectricTestRunner::class)
class BackupTest {
    private val app get() = RuntimeEnvironment.getApplication() as App
    private val library = FakeLibrary()
    private lateinit var media: FakeMedia

    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        WorkManagerTestInitHelper.initializeTestWorkManager(app as Context, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        signIn()
    }
    @After fun stop() { library.close(); app.db.close() }

    private fun signIn(at: FakeLibrary = library, who: String = "usr_1") {
        val p = app.prefs
        app.db.belongTo("${at.url} $who org_1")
        p.server = at.url
        p.held = Held("t")
        p.org = "org_1"
        p.library = "lib_1"
        p.wifiOnly = false
        p.folders = setOf("Camera")
        p.backup = true
    }
    private fun backUp(asked: Boolean = false) = runBlocking { Backup.run(app, asked) }
    private fun metered() = app.getSystemService(ConnectivityManager::class.java).let { shadowOf(it).setNetworkCapabilities(it.activeNetwork, ShadowNetworkCapabilities.newInstance()) }
    private fun onlyHere() = app.db.counts(app.prefs.folders).onlyHere
    /** Gone from the library for good, on another device. */
    private fun erase() { val id = library.photos.keys.first(); library.photos.remove(id); app.db.drop(id) }

    @Test fun `what is on the phone is sent once`() {
        media.put(Shot(1)); media.put(Shot(2))
        assertEquals(End.DONE, backUp())
        backUp()
        assertEquals(2, library.came.size)
        assertEquals(0, onlyHere())
    }

    // 1
    @Test fun `a look at everything brings back nothing that was deleted`() {
        media.put(Shot(1))
        backUp()
        erase()
        Backup.lookAtAll(app)
        backUp()
        assertEquals(1, library.came.size)
    }
    @Test fun `a look at everything keeps the time a failed one waits, and a changed file is new`() {
        media.put(Shot(1))
        Backup.lookAtAll(app)
        app.db.failed(app.db.local(1)!!, "busy", Long.MAX_VALUE - 1)
        Backup.lookAtAll(app)
        assertEquals(1, app.db.local(1)!!.tries)
        media.put(Shot(1, modified = 2000))
        Backup.lookAtAll(app)
        assertEquals(0, app.db.local(1)!!.tries)
    }

    // 2
    @Test fun `asking for a backup brings back nothing that was deleted, and it does not count as on its way`() {
        media.put(Shot(1))
        backUp()
        erase()
        assertEquals(0, onlyHere())
        backUp(asked = true)
        assertEquals(1, library.came.size)
        assertEquals("it is still seen on the phone", 1, app.db.wall().size)
    }

    // 4
    @Test fun `a photo erased while the feed was lost is seen again, and nothing says it is sent`() = runBlocking<Unit> {
        for (n in 1L..4) media.put(Shot(n))
        backUp()
        val (erased, archived, trashed) = library.photos.values.toList()
        library.photos.remove(erased.id)
        archived.visibility = "archive"
        trashed.trashed = true
        library.reset = true
        Sync.run(app.api, "org_1", app.db)
        val wall = app.db.wall()
        assertEquals("the one that is left, and the erased one on the phone", 2, wall.size)
        assertEquals(1, wall.count { it.assetId == null })
        assertEquals("known, though not on the wall", listOf("archive", "timeline"), listOf(archived, trashed).map { app.db.asset(it.id)!!.visibility })
        backUp(asked = true)
        assertEquals("nothing deleted goes again", 4, library.came.size)
    }

    // 5
    private fun stopsWhen(what: () -> Unit) = runBlocking {
        media.put(Shot(1)); media.put(Shot(2))
        library.hold = CountDownLatch(1)
        val run = async(Dispatchers.IO) { Backup.run(app, asked = true) }
        assertTrue(library.arrived.await(10, TimeUnit.SECONDS))
        what()
        withTimeoutOrNull(5000) { run.await() }
        library.hold!!.countDown()
        run.await()
        assertTrue("not both: ${library.came.size}", library.came.size <= 1)
        assertEquals(null, Backup.sending.value)
        assertTrue("nothing was noted as sent after that", app.db.local(1)?.assetId == null && app.db.local(2)?.assetId == null)
    }
    @Test fun `turning it off stops what somebody asked for`() = stopsWhen { app.prefs.backup = false }
    @Test fun `leaving a folder out stops it there`() = stopsWhen { app.prefs.folders = setOf("Other") }

    // 3
    @Test fun `whoever signs in next sees nothing of the one before, and their photos are sent`() {
        media.put(Shot(1))
        backUp()
        runBlocking { signOut(app) }
        assertEquals("nothing of the library is left", 0, app.db.counts(emptySet()).library)
        FakeLibrary().use { theirs ->
            signIn(theirs, "usr_2")
            assertEquals(listOf<String?>(null), app.db.wall().map { it.assetId }.ifEmpty { listOf(null) })
            assertEquals(End.DONE, backUp())
            assertEquals(1, theirs.came.size)
        }
    }
    @Test fun `signing out waits for the run to end, and stops what was asked for`() = runBlocking<Unit> {
        media.put(Shot(1)); media.put(Shot(2))
        library.hold = CountDownLatch(1)
        val run = async(Dispatchers.IO) { runCatching { Backup.run(app, asked = true) } }
        assertTrue(library.arrived.await(10, TimeUnit.SECONDS))
        withTimeout(10_000) { signOut(app) }
        assertTrue("the run is over", run.isCompleted || withTimeoutOrNull(500) { run.await() } != null)
        assertEquals(null, app.prefs.trouble)
        assertEquals(0, app.db.counts(emptySet()).library)
        library.hold!!.countDown()
    }
    @Test fun `the same person again has what they deleted left alone, and nothing is sent twice`() {
        media.put(Shot(1)); media.put(Shot(2))
        backUp()
        erase()
        runBlocking { signOut(app) }
        signIn()
        backUp(asked = true)
        assertEquals(2, library.came.size)
        assertEquals("one from the library, one from the phone", listOf(false, true), app.db.wall().map { it.assetId == null }.sorted())
    }

    @Test fun `what was deleted is known by its bytes, also when the phone lists it anew`() {
        media.put(Shot(1))
        backUp()
        erase()
        // Moved, or MediaStore built anew: another number, the same photo.
        media.shots.clear()
        media.put(Shot(7, bytes = Shot(1).bytes))
        Backup.lookAtAll(app)
        backUp(asked = true)
        assertEquals(1, library.came.size)
        assertEquals(0, onlyHere())
    }

    @Test fun `photos that may not be seen for a while are not forgotten`() {
        media.put(Shot(1))
        backUp()
        shadowOf(app).denyPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        Backup.look(app)
        assertEquals(library.photos.keys.first(), app.db.local(1)!!.assetId)
    }

    // 6
    @Test fun `only on Wi-Fi holds for what somebody asked for, until they say otherwise`() {
        app.prefs.wifiOnly = true
        metered()
        media.put(Shot(1))
        assertTrue(BackUpNow.wouldCost(app))
        assertEquals(End.WAIT, backUp(asked = true))
        assertEquals(0, library.came.size)
        assertEquals(End.DONE, runBlocking { Backup.run(app, asked = true, mayCost = true) })
        assertEquals(1, library.came.size)
    }
    @Test fun `asking for Wi-Fi only stops what goes over another line`() {
        metered()
        stopsWhen { app.prefs.wifiOnly = true }
    }

    @Test fun `what an earlier version knew as deleted stays deleted`() {
        app.db.close()
        app.deleteDatabase("photos")
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(app.getDatabasePath("photos").apply { parentFile!!.mkdirs() }, null).use {
            app.db.onCreate(it)
            it.execSQL("DROP TABLE removed")
            it.execSQL("DROP TABLE remote")
            it.execSQL("CREATE TABLE remote (id TEXT PRIMARY KEY, library TEXT NOT NULL, video INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL, shown INTEGER NOT NULL, safe INTEGER NOT NULL, json TEXT NOT NULL) WITHOUT ROWID")
            it.execSQL("DROP TABLE local")
            for (t in listOf("waits", "put_away", "about", "placed", "edited", "looked", "answered", "joins")) it.execSQL("DROP TABLE $t")
            it.execSQL("CREATE TABLE local (id INTEGER PRIMARY KEY, video INTEGER NOT NULL, folder_id TEXT NOT NULL, folder TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, sha1 TEXT, asset_id TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0, error TEXT)")
            it.execSQL("INSERT INTO word VALUES ('cursor:org_1', 'c9')")
            it.version = 1
            it.execSQL("INSERT INTO local (id, video, folder_id, folder, name, mime, size, modified, taken, duration, width, height, sha1, next_try, error) VALUES (1,0,'c','c','n','m',1,1,1,0,1,1,'abc',${Long.MAX_VALUE},'removed')")
        }
        assertTrue(app.db.wasRemoved(app.db.local(1)!!, "abc"))
        assertEquals("the library is read once more, for the checksums", null, app.db.word("cursor:org_1"))
    }

    // Only on the phone, because it was deleted
    private fun out() = app.db.counts(app.prefs.folders).out
    @Test fun `what is only on the phone is counted, and goes again when somebody asks for it`() {
        media.put(Shot(1)); media.put(Shot(2))
        backUp()
        assertEquals(0, out())
        erase()
        assertEquals(1, out())
        val tile = app.db.out(app.prefs.folders).single()
        app.db.sendAgain(listOf(tile.localId))
        assertEquals("on its way, and not both", listOf(0, 1), listOf(out(), onlyHere()))
        backUp()
        assertEquals(3, library.came.size)
        assertEquals(listOf(0, 0), listOf(out(), onlyHere()))
        Backup.lookAtAll(app)
        backUp()
        assertEquals("and it stays", 2, app.db.wall().count { it.assetId != null })
    }
    @Test fun `a photo added again from elsewhere is there once, and is not deleted any more`() = runBlocking<Unit> {
        media.put(Shot(1))
        backUp()
        val sum = library.photos.values.single().sum
        erase()
        library.photos["ast_new"] = FakeLibrary.Photo("ast_new", sum)
        library.reset = true
        Sync.run(app.api, "org_1", app.db)
        assertEquals(listOf<String?>("ast_new"), app.db.wall().map { it.assetId })
        assertEquals(1L, app.db.localOf("ast_new")!!.id)
        assertEquals(0, out())
        app.db.drop("ast_new")
        assertEquals("deleted once more, it is out once more", 1, out())
    }
    @Test fun `the same photo in somebody else's library is not one that was sent`() = runBlocking<Unit> {
        media.put(Shot(1))
        backUp()
        val sum = library.photos.values.single().sum
        erase()
        library.photos["ast_theirs"] = FakeLibrary.Photo("ast_theirs", sum, library = "lib_2")
        library.reset = true
        Sync.run(app.api, "org_1", app.db)
        assertEquals(null, app.db.local(1)!!.assetId)
        assertEquals(1, out())
    }

    // One answer that cannot be read
    @Test fun `a photo that cannot be read is left out, and the rest of the library is there`() = runBlocking<Unit> {
        for (n in 1L..3) media.put(Shot(n))
        backUp()
        val (odd, hidden) = library.photos.values.toList()
        library.odd += odd.id
        // Sent, not on the wall, and not to be read either.
        library.odd += hidden.id
        hidden.visibility = "locked"
        library.reset = true
        Sync.run(app.api, "org_1", app.db)
        assertEquals("nothing is missing from the wall", 3, app.db.wall().size)
        assertEquals("and none of them counts as deleted", listOf(0, 3), listOf(onlyHere(), (1L..3).count { app.db.local(it)!!.assetId != null }))
        assertTrue(app.db.word("cursor:org_1") != null)
    }
    @Test fun `a change that cannot be read is no word of a photo being deleted, and what follows it counts`() = runBlocking<Unit> {
        media.put(Shot(1)); media.put(Shot(2))
        backUp()
        val (one, two) = library.photos.keys.toList()
        library.says = """{"kind":"asset","id":"$one","op":"upsert","asset":{"id":"$one","takenAt":7}},{"kind":"asset","id":"$two","op":"delete"}"""
        Sync.run(app.api, "org_1", app.db)
        assertEquals(listOf(one), app.db.wall().mapNotNull { it.assetId })
        assertTrue(app.db.asset(one) != null)
    }
    @Test fun `it is known when the library was last read, also when it never was`() = runBlocking<Unit> {
        assertEquals(null, Sync.last(app.db))
        library.out = true
        assertTrue(runCatching { Sync.run(app.api, "org_1", app.db) }.isFailure)
        val first = Sync.last(app.db)!!
        app.db.word("read", "5")
        assertTrue(runCatching { Sync.run(app.api, "org_1", app.db) }.isFailure)
        assertEquals("a failure is no reading", 5L, Sync.last(app.db))
        library.out = false
        Sync.run(app.api, "org_1", app.db)
        assertTrue(Sync.last(app.db)!! >= first)
    }

    @Test fun `a session that is over is told of, also when there is nothing to send`() {
        media.put(Shot(1))
        backUp()
        library.out = true
        assertEquals(End.SIGNED_OUT, backUp())
        assertEquals("signin", app.prefs.trouble)
        library.out = false
        assertEquals(End.DONE, backUp())
        assertEquals(null, app.prefs.trouble)
    }

    // What it waits for
    @Test fun `it says what photos are waiting for, and nothing when nothing is in the way`() {
        val m = app.getSystemService(ConnectivityManager::class.java)
        val battery = shadowOf(app.getSystemService(android.os.BatteryManager::class.java))
        fun network(vararg has: Int) = shadowOf(m).setNetworkCapabilities(m.activeNetwork, ShadowNetworkCapabilities.newInstance().also { n -> has.forEach { shadowOf(n).addCapability(it) } })
        val (free, checked) = NetworkCapabilities.NET_CAPABILITY_NOT_METERED to NetworkCapabilities.NET_CAPABILITY_VALIDATED
        app.prefs.wifiOnly = true
        network(free)
        assertEquals("nothing to send", null, Backup.hold(app))
        app.db.seen(listOf(Local(1, true, "Camera", "Camera", "1.mp4", "video/mp4", Backup.LARGE + 1, 1, 1000, 0, 1, 1)), all = false)
        assertEquals(Backup.Hold.INTERNET, Backup.hold(app))
        network()
        assertEquals(Backup.Hold.WIFI, Backup.hold(app))
        network(free, checked)
        battery.setIsCharging(false)
        assertEquals(Backup.Hold.CHARGER, Backup.hold(app))
        battery.setIsCharging(true)
        assertEquals(null, Backup.hold(app))
        shadowOf(m).setDefaultNetworkActive(false)
        shadowOf(m).setActiveNetworkInfo(null)
        assertEquals(Backup.Hold.NETWORK, Backup.hold(app))
        app.prefs.backup = false
        assertEquals(null, Backup.hold(app))
    }

    @Test fun `what was deleted while the file was not on the phone stays out when the file comes back`() = runBlocking<Unit> {
        media.put(Shot(1))
        backUp()
        val was = library.photos.values.single()
        erase()
        // Added again from elsewhere: it is in the library, and the file leaves the phone.
        library.photos["ast_new"] = FakeLibrary.Photo("ast_new", was.sum)
        library.reset = true
        Sync.run(app.api, "org_1", app.db)
        media.shots.clear()
        Backup.lookAtAll(app)
        assertEquals(null, app.db.local(1))
        library.photos.remove("ast_new")
        app.db.drop("ast_new")
        media.put(Shot(8))
        media.shots[8] = Shot(8, bytes = Shot(1).bytes)
        Backup.lookAtAll(app)
        backUp()
        assertEquals(listOf(1, 1), listOf(library.came.size, out()))
    }
    @Test fun `the same when it was only ever sent once, and was gone from the phone before`() {
        media.put(Shot(1))
        backUp()
        media.shots.clear()
        Backup.lookAtAll(app)
        erase()
        media.put(Shot(9, bytes = Shot(1).bytes))
        Backup.lookAtAll(app)
        backUp()
        assertEquals(listOf(1, 1), listOf(library.came.size, out()))
    }
    @Test fun `a photo this phone never had says nothing of a file that comes one day`() = runBlocking<Unit> {
        val sum = java.security.MessageDigest.getInstance("SHA-1").digest(Shot(1).bytes).joinToString("") { "%02x".format(it) }
        library.photos["ast_web"] = FakeLibrary.Photo("ast_web", sum)
        Sync.run(app.api, "org_1", app.db)
        library.photos.remove("ast_web")
        app.db.drop("ast_web")
        media.put(Shot(1))
        backUp()
        assertEquals(1, library.came.size)
    }
}
