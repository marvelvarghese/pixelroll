package app.pixelroll.android

import android.Manifest
import android.content.Context
import android.graphics.Bitmap
import androidx.exifinterface.media.ExifInterface
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Db
import app.pixelroll.android.data.Fact
import app.pixelroll.android.data.Known
import app.pixelroll.android.data.Sync
import app.pixelroll.android.ui.albumsHere
import app.pixelroll.engine.Album
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Copies
import app.pixelroll.engine.Held
import app.pixelroll.engine.Place
import app.pixelroll.engine.Search
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.time.Month
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import kotlinx.coroutines.runBlocking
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

/** What there is to find is brought to the phone beforehand, and found there. */
@RunWith(RobolectricTestRunner::class)
class KnownTest {
    private val app get() = RuntimeEnvironment.getApplication() as App
    private val library = FakeLibrary()
    private lateinit var media: FakeMedia
    private val zone = ZoneId.of("Asia/Kolkata")
    private val months = Month.entries.map { it.getDisplayName(TextStyle.FULL_STANDALONE, Locale.ENGLISH) }

    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        WorkManagerTestInitHelper.initializeTestWorkManager(app as Context, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION)
    }
    @After fun stop() { library.close(); app.db.close() }

    private fun signIn() { app.db.belongTo("me"); app.prefs.run { server = this@KnownTest.library.url; held = Held("t"); org = "org_1"; this.library = "lib_1" } }
    private fun learn() = runBlocking { Known.run(app) }
    private fun find(s: Search) = app.db.find(s, runBlocking { albumsHere(app) }.orEmpty(), zone, months).map { it.key }.toSet()

    /** A photo as a camera writes it. */
    private fun photo(lat: Double?, lon: Double?, model: String?): ByteArray {
        val f = File.createTempFile("photo", ".jpg")
        ByteArrayOutputStream().also { Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 80, it) }.let { f.writeBytes(it.toByteArray()) }
        ExifInterface(f).apply { if (lat != null && lon != null) setLatLong(lat, lon); setAttribute(ExifInterface.TAG_MODEL, model); setAttribute(ExifInterface.TAG_MAKE, "FUJIFILM"); saveAttributes() }
        return f.readBytes().also { f.delete() }
    }

    @Test fun `without an account and a network, a photo is found by where and with what it was taken`() {
        app.prefs.server = "http://127.0.0.1:1"
        media.put(Shot(1, bytes = photo(27.7172, 85.324, "X-T5")))
        media.put(Shot(2, bytes = photo(null, null, "X-T5")))
        media.put(Shot(3, folder = "Screenshots"))
        Backup.look(app)
        learn()
        assertEquals(setOf("l1"), find(Search(words = "kathmandu")))
        assertEquals(setOf("l1"), find(Search(words = "NEPAL")))
        assertEquals(setOf("l1", "l2"), find(Search(words = "fujifilm")))
        assertEquals(setOf("l1", "l2"), find(Search(camera = "X-T5")))
        assertEquals(setOf("l3"), find(Search(words = "screen")))
        assertEquals(listOf("Nepal" to 1), app.db.places(towns = false).map { (p, _) -> p.name to p.count })
        assertEquals(setOf("l1"), find(Search(place = app.db.places(towns = true).single().first)))
        assertEquals(listOf("X-T5" to 2), app.db.cameras())
        // Each is read once, and once more when it is another file.
        assertEquals(emptyList<Any>(), app.db.toRead(10, ""))
        media.put(Shot(1, bytes = photo(38.7139, -9.1394, "X-T5"), modified = 2000))
        Backup.look(app); learn()
        assertEquals(setOf("l1"), find(Search(words = "lisbon")))
        assertEquals(emptySet<String>(), find(Search(words = "kathmandu")))
    }
    @Test fun `without the right to it the place is unknown, and is read once the right is given`() {
        shadowOf(app).denyPermissions(Manifest.permission.ACCESS_MEDIA_LOCATION)
        media.put(Shot(1, bytes = photo(null, null, "X-T5")))
        Backup.look(app); learn()
        assertEquals(emptyList<Any>(), app.db.toRead(10, ":-"))
        assertEquals("another way of reading it", 1, app.db.toRead(10, "").size)
    }

    @Test fun `what is only in the library is found by all that the library knows, with it out of reach`() {
        signIn()
        for (n in 1..3) library.photos["ast_$n"] = FakeLibrary.Photo("ast_$n", "sum$n")
        library.about["ast_1"] = """"place":{"city":"Thrissur","state":"Kerala","country":"IN","countryName":"India"},"exif":{"make":"Google","model":"Pixel 9","description":"On the roof","iso":100},"tags":[{"id":"tag_1","name":"Trips/Home"}]"""
        library.albums["alb_Wedding"] = listOf("ast_2")
        runBlocking { Sync.run(app.api, "org_1", app.db) }
        learn()
        library.close()
        for (s in listOf(Search(words = "thrissur"), Search(words = "kerala roof"), Search(words = "india"), Search(camera = "Pixel 9"), Search(tag = "Trips"), Search(tag = "Trips/Home"), Search(words = "trips"))) assertEquals("$s", setOf("ast_1"), find(s))
        assertEquals("a piece of a tag's name is another tag", emptySet<String>(), find(Search(tag = "Trip")))
        assertEquals("an album's name", setOf("ast_2"), find(Search(words = "wedding")))
        assertEquals("in no album", setOf("ast_1", "ast_3"), find(Search(loose = true)))
        assertEquals(listOf("Trips/Home" to 1), app.db.tags())
    }
    @Test fun `the feed says what changed, and only that is asked for`() {
        signIn()
        for (n in 1..3) library.photos["ast_$n"] = FakeLibrary.Photo("ast_$n", "sum$n")
        library.albums["alb_Wedding"] = listOf("ast_2")
        runBlocking { Sync.run(app.api, "org_1", app.db) }
        learn()
        assertEquals(3, library.viewed)
        library.about["ast_3"] = """"place":{"city":"Lisbon","state":"Lisbon","country":"PT"}"""
        library.says = """{"kind":"asset","id":"ast_3","op":"upsert","asset":{"id":"ast_3","libraryId":"lib_1","ownerId":"usr_1","kind":"image","mime":"image/jpeg","sizeBytes":1,"takenAt":"2026-12-24T00:00:00Z","replicaState":"ok","copies":{"verified":1,"wanted":1}}},
            {"kind":"album_asset","albumId":"alb_Wedding","assetId":"ast_3","op":"upsert"},{"kind":"album_asset","albumId":"alb_Wedding","assetId":"ast_2","op":"delete"}"""
        runBlocking { Sync.run(app.api, "org_1", app.db) }
        learn()
        assertEquals(4, library.viewed)
        assertEquals(setOf("ast_3"), find(Search(words = "lisbon")))
        assertEquals(setOf("ast_3"), find(Search(words = "wedding")))
        app.db.leave()
        assertEquals("signed out, nothing of it stays", emptySet<String>(), find(Search(words = "lisbon")))
    }

    @Test fun `fifty thousand photos are looked through on the phone, by each thing and all at once`() {
        val db = Db(app) { "lib_1" }
        val from = Instant.parse("2016-01-01T00:00:00Z")
        val kinds = listOf("image", "image", "image", "video")
        (0 until 50_000).chunked(5_000).forEach { some ->
            db.keep(some.map { n -> Asset("ast_$n", "lib_1", "usr_1", kinds[n % 4], "image/jpeg", 7, takenAt = from.plusSeconds(n * 6_000L).toString(), replicaState = "ok", copies = Copies(1, 1), originalName = "IMG_$n.jpg", favourite = n % 10 == 0) })
            db.learn(some.map { n -> if (n % 2 == 0) Fact("ast_$n", "1", "IN", "Kerala", "Thrissur", "Pixel 9", listOf("Thrissur", "Kerala", "India", "Pixel 9")) else Fact("ast_$n", "1") })
        }
        db.placed("alb_1", (0 until 50_000 step 100).mapTo(HashSet()) { "ast_$it" })
        val album = listOf(Album("alb_1", "usr_1", "Onam", "owner"))
        fun count(s: Search) = db.find(s, album, zone, months).size
        assertEquals(50_000, db.wall().size)
        assertEquals("a name", 1, count(Search(words = "IMG_4321.")))
        assertEquals("a place", 25_000, count(Search(words = "thrissur")))
        assertEquals("a camera", 25_000, count(Search(camera = "Pixel 9")))
        assertEquals("an album", 500, count(Search(words = "onam")))
        assertEquals("videos", 12_500, count(Search(kind = Search.Kind.VIDEOS)))
        // Typed, a number may also be in a name.
        assertTrue(db.find(Search(words = "march 2020"), album, zone, months).map { it.key }.containsAll(db.find(Search(year = 2020, month = 3), album, zone, months).map { it.key }))
        assertTrue(count(Search(year = 2020, month = 3)) in 440..450)
        assertEquals("all at once", db.find(Search(words = "onam", place = Place("IN", "India", "Kerala", "Thrissur"), camera = "Pixel 9", kind = Search.Kind.PHOTOS, favourites = true, year = 2020), album, zone, months).size, (0 until 50_000 step 100).count { n -> n % 4 != 3 && from.plusSeconds(n * 6_000L).atZone(zone).year == 2020 })
        val began = System.nanoTime()
        count(Search(words = "kerala onam"))
        val took = (System.nanoTime() - began) / 1_000_000
        assertTrue("$took ms", took < 5_000)
        db.close()
    }
}
