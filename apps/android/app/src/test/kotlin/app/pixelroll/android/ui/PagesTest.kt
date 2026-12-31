package app.pixelroll.android.ui

import android.Manifest
import android.content.ComponentName
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.FakeKeystore
import app.pixelroll.android.FakeLibrary
import app.pixelroll.android.FakeMedia
import app.pixelroll.android.Shot
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Fact
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Looked
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.tileOf
import app.pixelroll.android.wall.Bar
import app.pixelroll.android.wall.EditWords
import app.pixelroll.android.wall.Editor
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Menu
import app.pixelroll.android.wall.Pictures
import app.pixelroll.android.wall.Reach
import app.pixelroll.android.wall.Shot as WallShot
import app.pixelroll.android.wall.Tab
import app.pixelroll.android.wall.Tones
import app.pixelroll.android.wall.WallState
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Copies
import app.pixelroll.engine.End
import app.pixelroll.engine.Held
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.Point
import app.pixelroll.engine.Stack
import java.time.Duration
import java.util.Collections
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowSystemClock
import org.robolectric.annotation.GraphicsMode

/** What is chosen on a page is seen on it at once. */
@RunWith(RobolectricTestRunner::class)
class PagesTest {
    /** The empty page that the test draws on is no part of the app. */
    @get:Rule(order = 0) val empty = object : ExternalResource() {
        override fun before() { shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java)) }
        // After the page is gone: it reads while it is there.
        override fun after() = app.db.close()
    }
    @get:Rule(order = 1) val page = createComposeRule()
    private val app get() = RuntimeEnvironment.getApplication() as App

    private lateinit var media: FakeMedia
    @Before fun start() {
        FakeKeystore.install()
        media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        media.put(Shot(1)); media.put(Shot(2, folder = "Screenshots"))
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        app.prefs.run { server = "http://127.0.0.1:1"; held = Held("t"); org = "org_1"; library = "lib_1"; hasStorage = true }
    }

    /** A page as the app shows it, with the photo, the menu and the words over it, read as a screen reader reads it. */
    private fun shown(content: @Composable (Shell) -> Unit) = page.setContent {
        CompositionLocalProvider(LocalReads provides true) {
            val shell = rememberShell(app)
            CompositionLocalProvider(LocalShell provides shell) { Box(Modifier.fillMaxSize()) { content(shell); Large(shell); Menu(shell.menu) { shell.menu = null } } }
        }
    }
    private fun there(words: String) = page.waitUntil(10_000) { page.onAllNodes(hasText(words)).fetchSemanticsNodes().isNotEmpty() }
    private fun switch(words: String) = page.onNode(isToggleable() and hasText(words, substring = true)).performScrollTo()
    private fun turns(words: String, on: Boolean) {
        switch(words).run { if (on) assertIsOff() else assertIsOn() }
        switch(words).performClick()
        page.waitForIdle()
        switch(words).run { if (on) assertIsOn() else assertIsOff() }
    }

    @Test fun `the first backup can be started, and a folder left out is seen to be`() {
        var done = false
        page.setContent { FirstBackup(app) { done = true } }
        there("Camera")
        page.onNodeWithText("Start").assertIsEnabled()
        turns("Camera", on = false)
        page.onNodeWithText("Start").assertIsNotEnabled()
        turns("Screenshots", on = true)
        turns("Only on Wi-Fi", on = false)
        page.onNodeWithText("Start").assertIsEnabled().performClick()
        assertTrue(done && app.prefs.backup)
        assertEquals(setOf("Screenshots"), app.prefs.folders)
    }

    @Test fun `every switch on Backup shows what was chosen, and it can be turned off and on`() {
        app.prefs.folders = setOf("Camera")
        app.prefs.backup = true
        page.setContent { BackupPage(app, { }) { } }
        there("Screenshots")
        turns("Screenshots", on = true)
        turns("Camera", on = false)
        turns("Only on Wi-Fi", on = false)
        turns("charging", on = false)
        page.onNodeWithText("Turn off").performScrollTo().performClick()
        there("Turn on")
        page.onNodeWithText("Turn on").performClick()
        there("Back up now")
        assertTrue(app.prefs.backup)
    }

    private fun tile(n: Int) = Tile("ast_$n", n.toLong(), false, 1_000_000_000_000 - n * 1000L, 0, true)
    private fun photos() = page.onAllNodes(hasContentDescription("Photo", substring = true))
    private fun photos(n: Int) = page.waitUntil(10_000) { photos().fetchSemanticsNodes().size == n }
    @Test fun `photos are picked by a drawn finger also while others arrive`() {
        var tiles by mutableStateOf((1..8).map { tile(it) })
        lateinit var wall: WallState
        shown { shell -> wall = shell.wall("wall"); Photos(shell, "wall", tiles, 60.dp, 60.dp) }
        photos(8)
        val at = photos().fetchSemanticsNodes().map { it.boundsInRoot.center }
        page.onNodeWithTag("wall").performTouchInput { down(at[0]) }
        page.mainClock.advanceTimeBy(1000)
        page.runOnIdle { assertEquals(setOf("ast_1"), wall.picked) }
        tiles = listOf(tile(0)) + tiles
        page.waitForIdle()
        page.onNodeWithTag("wall").performTouchInput { moveTo(at[2]) }
        page.runOnIdle { assertEquals("nothing moved under the finger", setOf("ast_1", "ast_2", "ast_3"), wall.picked) }
        page.onNodeWithTag("wall").performTouchInput { up() }
        photos(9)
        page.runOnIdle { assertEquals(setOf("ast_1", "ast_2", "ast_3"), wall.picked) }
    }

    @Test fun `on the wall itself a photo that is held goes on picking, though the card from the left can be drawn in there`() {
        app.db.seen((1L..6L).map { Local(it, false, "Camera", "Camera", "$it.jpg", "image/jpeg", 7, it, it * 1000, 0, 1, 1) }, all = false)
        shown { WallPage(it, null, { }) { } }
        photos(6)
        val at = photos().fetchSemanticsNodes().map { it.boundsInRoot.center }
        page.onRoot().performTouchInput { down(at[0]) }
        page.mainClock.advanceTimeBy(1000)
        there("1 selected")
        page.onRoot().performTouchInput { moveTo(at[1]) }
        there("2 selected")
        page.onRoot().performTouchInput { up() }
        there("2 selected")
    }

    @Test fun `a photo that is picked stays picked when it has been backed up`() {
        val l = Local(1, false, "Camera", "Camera", "1.jpg", "image/jpeg", 7, 1, 1000, 0, 1, 1)
        app.db.seen(listOf(l), all = false)
        shown { WallPage(it, null, { }) { } }
        page.waitUntil(10_000) { page.onAllNodes(hasContentDescription("Photo", substring = true)).fetchSemanticsNodes().size == 1 }
        page.onNode(hasContentDescription("Photo", substring = true)).performSemanticsAction(SemanticsActions.OnLongClick)
        there("1 selected")
        app.db.sent(l, Asset("ast_1", "lib_1", "usr_1", "image", "image/jpeg", 7, takenAt = "2026-12-24T00:00:00Z", replicaState = "ok", copies = Copies(1, 1)))
        page.mainClock.advanceTimeBy(2000)
        page.waitUntil(10_000) { page.onAllNodes(hasContentDescription("Only on this phone", substring = true)).fetchSemanticsNodes().isEmpty() }
        page.waitForIdle()
        there("1 selected")
    }

    @Test fun `what was deleted from the library is told of on Backup, and goes again when somebody picks it`() {
        app.prefs.folders = setOf("Camera")
        app.prefs.backup = true
        val l = Local(1, false, "Camera", "Camera", "1.jpg", "image/jpeg", 7, 1000, 1000, 0, 1, 1)
        app.db.seen(listOf(l), all = false)
        app.db.hashed(l, "sum")
        app.db.sent(l, Asset("ast_1", "lib_1", "usr_1", "image", "image/jpeg", 7, takenAt = "2026-12-24T00:00:00Z", replicaState = "ok", copies = Copies(1, 1)))
        app.db.drop("ast_1")
        app.db.tell()
        var at by mutableStateOf("backup")
        shown { if (at == "out") OutPage(it) { } else BackupPage(app, { }) { at = it } }
        there("1 only on this phone")
        page.onNodeWithText("1 only on this phone").performClick()
        there("Deleted from your library")
        page.waitUntil(10_000) { page.onAllNodes(hasContentDescription("Photo", substring = true)).fetchSemanticsNodes().size == 1 }
        page.onNode(hasContentDescription("Photo", substring = true)).performSemanticsAction(SemanticsActions.OnLongClick)
        there("1 selected")
        page.onNode(hasContentDescription("Back up again") or hasText("Back up again")).performClick()
        there("Nothing here")
        assertEquals(1, app.db.counts(app.prefs.folders).onlyHere)
    }

    @Test fun `another phone is ended after a question, and this one is not offered`() {
        val ended = mutableListOf<String>()
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.url.encodedPath
                    if (request.method == "DELETE") { ended += path.substringAfterLast('/'); return MockResponse(body = """{"data":{}}""") }
                    if (path.endsWith("/deletion")) return MockResponse(404, body = """{"error":{"code":"not_found","message":"none"}}""")
                    val all = listOf("dev_1" to "This Pixel", "dev_2" to "Old phone").filter { it.first !in ended }
                    return MockResponse(body = """{"data":[${all.joinToString(",") { (id, name) -> """{"id":"$id","name":"$name","kind":"android","current":${id == "dev_1"},"createdAt":"2026-12-01T00:00:00Z","lastUsedAt":"2026-12-20T00:00:00Z"}""" }}]}""")
                }
            }
            server.start()
            app.prefs.server = server.url("/").toString()
            page.setContent { AccountPage(app) { } }
            there("Old phone")
            there("This phone")
            page.onAllNodes(hasText("Delete account")).assertCountEquals(0)
            page.onNode(hasContentDescription("Sign out Old phone")).performClick()
            assertEquals("asked first", emptyList<String>(), ended)
            there("Sign out Old phone?")
            page.onNode(hasText("Sign out") and hasClickAction() and !hasContentDescription("Sign out Old phone")).performClick()
            page.waitUntil(10_000) { page.onAllNodes(hasText("Old phone")).fetchSemanticsNodes().isEmpty() }
            assertEquals(listOf("dev_2"), ended)
        }
    }

    @Test fun `search finds what was typed and picked, all of it at once, with no server in reach`() {
        fun said(n: Int, town: Boolean, camera: String): Fact = if (town) Fact("ast_$n", "1", "NP", "Bagmati Province", "Kathmandu", camera, listOf("Kathmandu", "Bagmati Province", "Nepal", camera)) else Fact("ast_$n", "1", camera = camera, words = listOf(camera))
        app.db.keep((1..3).map { n -> Asset("ast_$n", "lib_1", "usr_1", "image", "image/jpeg", 1, originalName = "IMG_$n.jpg", takenAt = "2026-12-2${n}T00:00:00Z", replicaState = "ok", copies = Copies(1, 1)) })
        app.db.learn(listOf(said(1, true, "Pixel 8"), said(2, true, "X-T5"), said(3, false, "Pixel 8")))
        lateinit var shell: Shell
        shown { shell = it; SearchPage(it) }
        there("Nepal")
        page.onNodeWithText("Place").performClick()
        there("Kathmandu")
        there("Bagmati Province, Nepal")
        page.onNodeWithText("Kathmandu").performClick()
        fun found(n: Int) = page.waitUntil(10_000) { page.onAllNodes(hasContentDescription("Photo", substring = true)).fetchSemanticsNodes().size == n }
        found(2)
        page.onNodeWithText("Camera").performClick()
        there("Pixel 8")
        page.onNodeWithText("Pixel 8").performClick()
        found(1)
        page.runOnIdle { shell.asked = "img_1" }
        page.waitForIdle()
        found(1)
        page.runOnIdle { shell.asked = "nothing" }
        there("No photos found")
    }

    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun `an edit is made with Auto, sliders, a look and the part that stays, and each can be set back`() {
        val words = EditWords("Cancel", "Done", "Undo all", listOf("Adjust", "Looks", "Crop"), "Auto", "More", PhotoEdit.SLIDERS.keys.associateWith { it }, listOf("Original") + PhotoEdit.LOOKS.keys, "Strength", listOf("Free", "As taken", "Square", "4:3", "16:9"), "Straighten", "Rotate", "Flip", "Newer")
        val picture = ImageBitmap(8, 6)
        val pictures = object : Pictures { override fun get(shot: WallShot, px: Int) = picture }
        val tones = object : Tones {
            override fun draw(on: DrawScope, image: ImageBitmap, e: PhotoEdit) = Unit
            override suspend fun auto(image: ImageBitmap) = mapOf("brightness" to 12.0, "shadows" to 20.0)
        }
        var made: PhotoEdit? = null
        val shot = WallShot("l1", 0, 0, false, 0, false, 4f / 3, null)
        page.setContent { Editor(shot, pictures, tones, words, 0.dp, 0.dp, close = {}) { made = it } }
        fun press(what: String) { page.onNode(hasContentDescription(what) and hasClickAction()).performSemanticsAction(SemanticsActions.OnClick); page.waitForIdle() }
        fun dial(what: String, v: Float) { page.onNode(hasContentDescription(what) and !hasClickAction()).performSemanticsAction(SemanticsActions.SetProgress) { it(v) }; page.waitForIdle() }
        page.onNodeWithText("Done").assertIsNotEnabled()
        page.onAllNodes(hasContentDescription("shadows")).assertCountEquals(0)
        press("Auto")
        // It moved one that is behind More, so those are there now.
        press("contrast"); dial("contrast", 40f)
        press("brightness"); dial("brightness", 0f)
        page.onNodeWithText("Looks").performSemanticsAction(SemanticsActions.OnClick)
        page.waitForIdle()
        page.onNodeWithText("petrol").performSemanticsAction(SemanticsActions.OnClick)
        page.waitForIdle()
        dial("Strength", 60f)
        page.onNodeWithText("Crop").performSemanticsAction(SemanticsActions.OnClick)
        page.waitForIdle()
        page.onNodeWithText("Square").performSemanticsAction(SemanticsActions.OnClick)
        press("Rotate")
        dial("Straighten", 10f)
        dial("Straighten", 0f)
        page.onNodeWithText("Done").assertIsEnabled().performSemanticsAction(SemanticsActions.OnClick)
        page.waitUntil(10_000) { made != null }
        assertEquals(mapOf("shadows" to 20.0, "contrast" to 40.0), made!!.adjust)
        assertEquals(PhotoEdit.Look("petrol", 60.0), made!!.look)
        val c = made!!.crop!!
        assertEquals(listOf(1, false, 0.0), listOf(c.quarters, c.mirror, c.degrees))
        assertEquals("the middle, as large as it was before the horizon was tried", listOf(1.0, 0.75, 0.0, 0.125), listOf(c.width, c.height, c.x, c.y).map { Math.round(it * 1000) / 1000.0 })
    }

    /** Six files: two of the same, an old screenshot, a favourite that is blurry, and one that is blurry and one that is not. */
    private fun untidy() {
        fun l(id: Long, folder: String = "Camera", size: Long = id) = Local(id, false, "Camera", folder, "$id.jpg", "image/jpeg", size, 1, id * 100_000, 0, 40, 30)
        val all = listOf(l(1, size = 7), l(2, size = 7), l(3, "Screenshots"), l(4), l(5), l(6))
        app.db.seen(all, all = false)
        all.take(2).forEach { app.db.hashed(it, "same") }
        app.db.lookedAt(all.map { Looked(it, null, if (it.id in 4..5) 0.2 else 0.9) })
        app.db.mark(listOf(4), favourite = true)
    }
    @Test fun `only copies are ticked beforehand, and what is kept is not asked about again`() {
        untidy()
        shown { CleanupPage(it) { } }
        there("3 to look through")
        for (s in listOf("Exact copies  1", "Blurry  1", "Screenshots  1")) page.onNodeWithTag("cleanup").performScrollToNode(hasText(s))
        page.onAllNodes(hasText("Near copies", substring = true)).assertCountEquals(0)
        there("Delete 1")
        page.onNodeWithTag("cleanup").performScrollToNode(hasText("Keep all of these"))
        page.onNodeWithText("Keep all of these").performClick()
        page.waitUntil(10_000) { page.onAllNodes(hasText("Delete 1")).fetchSemanticsNodes().isEmpty() && page.onAllNodes(hasText("Exact copies", substring = true)).fetchSemanticsNodes().isEmpty() }
        page.waitUntil(10_000) { runCatching { page.onNodeWithTag("cleanup").performScrollToNode(hasText("2 to look through")) }.isSuccess }
        assertEquals(listOf("l3", "l5"), Cleaning.find(app)!!.offered.sorted())
    }
    @Test fun `a trip is offered with what may be of it, and becomes an album without a network`() {
        val home = (1L..30L).map { it to 100 + it.toInt() }
        val away = (31L..46L).map { it to 131 + ((it - 31) / 8).toInt() }
        val all = (home + away + (47L to 131)).map { (id, day) -> Local(id, false, "Camera", "Camera", "$id.jpg", "image/jpeg", 7, 1, day * 86_400_000L + (if (id == 47L) 31 * 60_000L else id * 60_000), 0, 1, 1) }
        app.db.seen(all, all = false)
        app.db.learn(home.map { (id, day) -> Fact("l$id", "7:1", "IN", "Kerala", "Thrissur", at = Point(10.52, 76.21), day = day) } + away.map { (id, day) -> Fact("l$id", "7:1", "IN", "Kerala", "Munnar", at = Point(10.09, 77.06), day = day) })
        lateinit var shell: Shell
        var at by mutableStateOf("albums")
        shown { shell = it; if (at == "albums") AlbumsPage(it) { to -> at = to } else TripPage(it, at) { at = "albums" } }
        there("2 days in Munnar")
        page.onNodeWithText("2 days in Munnar").performClick()
        there("Make album with 16 photos")
        page.onNode(hasSetTextAction()).performTextReplacement("Tea hills")
        page.onNodeWithTag("trip").performScrollToNode(hasText("Maybe"))
        page.onNodeWithTag("trip").performScrollToNode(hasText("Make album with 16 photos"))
        page.onNodeWithText("Make album with 16 photos").performClick()
        page.waitUntil(10_000) { page.waitForIdle(); app.db.newAlbums().isNotEmpty() && at == "albums" }
        page.waitUntil(10_000) { runCatching { page.onNodeWithTag("albums").performScrollToNode(hasText("Tea hills")) }.isSuccess }
        there("Waits for a connection")
        page.onAllNodes(hasText("2 days in Munnar")).assertCountEquals(0)
        assertEquals(emptyList<Any>(), journeys(app))
    }

    @Test fun `search on an empty library says so`() {
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = MockResponse(body = """{"data":[]}""") }
            server.start()
            app.prefs.server = server.url("/").toString()
            lateinit var shell: Shell
            shown { shell = it; SearchPage(it) }
            there("Nothing to search yet")
        }
    }

    private val shot = Asset("ast_1", "lib_1", "usr_1", "image", "image/jpeg", 3_200_000, originalName = "Ridge.jpg", takenAt = "2026-12-24T10:00:00Z", width = 4000, height = 3000, replicaState = "ok", copies = Copies(2, 2))
    @Test fun `details say when, with what, where and in which storages, and what is known without a network`() {
        var down = true
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    down -> MockResponse(503, body = "{}")
                    request.url.encodedPath.endsWith("/connections") -> MockResponse(body = """{"data":[{"id":"con_1","provider":"r2","label":"My bucket","role":"primary","state":"healthy"}]}""")
                    else -> MockResponse(body = """{"data":{"id":"ast_1","details":{"make":"FUJIFILM","model":"X-T5","fNumber":2.8,"exposureTime":"1/250","iso":200,"focalLength":35,"localTime":"2026-12-24T15:45:00","timeZone":"+05:45",
                        "place":{"lat":27.7,"lon":85.3,"altitude":null,"city":"Kathmandu","state":"Bagmati Province","country":"NP"},"tags":[],"folder":null,"edited":[],"motionAssetId":null,"iconReason":null,
                        "replicas":[{"connectionId":"con_1","state":"ok","verifiedAt":"2026-12-20T00:00:00Z","sizeBytes":1},{"connectionId":"con_2","state":"pending","verifiedAt":null,"sizeBytes":1}]}}}""")
                }
            }
            server.start()
            app.prefs.server = server.url("/").toString()
            page.setContent { Facts(app, tileOf(shot), shot) }
            there("Ridge.jpg")
            there("Safe, 2 copies")
            there("Try again")
            down = false
            page.onNodeWithText("Try again").performClick()
            for (words in listOf("FUJIFILM X-T5", "f/2.8, 1/250 s, ISO 200, 35 mm", "Kathmandu, Bagmati Province, Nepal", "+05:45", "My bucket", "A storage", "Being copied, not checked yet")) there(words)
            page.onNodeWithText("Good, checked", substring = true).assertExists()
        }
    }

    @Test fun `the search button grows into its field and stays where it is, and the tab one came from leads back`() {
        var tab by mutableStateOf("albums")
        page.setContent {
            Bar(listOf(Tab("wall", "Photos", Marks.Photo), Tab("albums", "Albums", Marks.Album), Tab("sharing", "Sharing", Marks.People)), tab, "Search", "Name, place or date", "Empty", "", { }) { tab = it }
        }
        page.onNode(hasText("Albums")).assertIsSelected()
        val round = page.onNode(hasContentDescription("Search")).fetchSemanticsNode().boundsInRoot
        page.onNode(hasContentDescription("Search")).performClick()
        page.waitUntil(10_000) { page.onAllNodes(hasContentDescription("Name, place or date")).fetchSemanticsNodes().isNotEmpty() }
        page.waitForIdle()
        page.onNode(hasContentDescription("Name, place or date")).assertIsFocused()
        assertEquals("the one end that does not move", round.right, page.onNode(hasContentDescription("Name, place or date")).fetchSemanticsNode().boundsInRoot.right.coerceAtLeast(round.right), 0f)
        page.onAllNodes(hasText("Photos")).assertCountEquals(0)
        page.onNode(hasContentDescription("Albums")).performClick()
        there("Photos")
        assertEquals("albums", tab)
        // A finger that is drawn along the names takes the light with it.
        page.onNode(hasText("Albums")).performTouchInput { down(center); repeat(12) { moveBy(Offset(width / 10f, 0f)) }; up() }
        page.waitForIdle()
        assertEquals("sharing", tab)
    }

    @Test fun `years, favourites, videos and Sort by are on the card at the left, and what is chosen is seen`() {
        fun of(n: Int, day: String, fav: Boolean = false, kind: String = "image") = shot.copy(id = "ast_$n", kind = kind, originalName = "$n.jpg", takenAt = "${day}T10:00:00Z", favourite = fav)
        app.db.keep(listOf(of(1, "2026-12-24"), of(2, "2026-11-03", fav = true), of(3, "2025-06-01", kind = "video"), of(4, "2025-05-01", fav = true, kind = "video")))
        app.db.tell()
        lateinit var shell: Shell
        shown { shell = it; Box(Modifier.fillMaxSize()) { WallPage(it, null, { }) { }; TimesCard(it, 60.dp, 20.dp) } }
        fun items(n: Int) = page.waitUntil(10_000) { shell.wall("wall").plan?.size == n }
        fun first() = shell.wall("wall").plan!!.shots.first().key
        fun open() { page.runOnIdle { shell.side.show() }; there("Newest at the") }
        items(4)
        assertEquals("the newest at the top, until somebody chooses", "ast_1" to false, first() to app.prefs.newestLast)
        // A finger from the left brings the card; one that scrolls does not.
        page.onRoot().performTouchInput { down(Offset(60.dp.toPx(), 300.dp.toPx())); repeat(20) { moveBy(Offset(9.dp.toPx(), 0f)); advanceEventTime(16) }; up() }
        there("Newest at the")
        page.runOnIdle { assertTrue(shell.side.open) }
        page.onNode(isToggleable() and hasText("Favourites")).performClick()
        items(2)
        page.onNode(isToggleable() and hasText("Videos")).performClick()
        items(1)
        assertEquals("ast_4", first())
        page.onNode(isToggleable() and hasText("Favourites")).performClick()
        items(2)
        page.onNode(isToggleable() and hasText("Videos")).performClick()
        items(4)
        page.onNode(hasText("Bottom")).performClick()
        page.waitUntil(10_000) { first() == "ast_4" }
        assertTrue(app.prefs.newestLast)
        page.onNode(hasText("All")).assertIsSelected()
        page.onNode(hasText("Years")).performClick()
        there("2025")
        page.runOnIdle { assertTrue(!shell.side.open) }
        // A year leads to its months, a month to its photos.
        page.onNodeWithText("2025").performClick()
        there("June 2025")
        page.onNodeWithText("June 2025").performClick()
        page.waitUntil(10_000) { shell.times.reach == Reach.ALL }
        open()
        page.onNode(hasText("Top")).performClick()
        page.waitUntil(10_000) { first() == "ast_1" }
    }

    @Test fun `who had chosen where the newest are keeps it`() {
        assertTrue(!app.prefs.newestLast)
        app.prefs.newestLast = true
        assertTrue(app.prefs.newestLast)
        app.prefs.signOut()
        assertTrue(app.prefs.newestLast)
    }

    private val inOrder = listOf("Backup", "Free up space", "Storage", "People", "Import", "Photos", "Notifications", "Appearance", "Libraries", "Rules for copies", "AI", "Apps", "Plan", "Workspace")

    /** Where each of them begins on the page, from the top. */
    private fun follow(names: List<String>) = names.map { page.onNode(hasText(it)).fetchSemanticsNode().positionInRoot.y }.zipWithNext().all { (a, b) -> a < b }

    @Test fun `all settings are there in their order, and without an account each that needs one leads to signing in`() {
        val went = mutableListOf<String>()
        app.prefs.held = null
        page.setContent { SettingsPage(app, { }) { went += it } }
        there("For backup, albums and sharing")
        assertTrue(follow(inOrder + "About"))
        assertEquals("Backup, Free up space, Storage, People, Import, Notifications, and seven more", 12, page.onAllNodes(hasText("Sign in first")).fetchSemanticsNodes().size)
        page.onAllNodes(hasText("Security activity")).assertCountEquals(0)
        for (row in listOf("Storage", "People")) page.onNode(hasText(row)).performScrollTo().performClick()
        assertEquals("the first is led there by Home", listOf("storage", "signin"), went)
        page.runOnIdle { app.prefs.held = Held("t") }
        there("Security activity")
        assertTrue(follow(inOrder + listOf("Account", "Security activity", "About", "Sign out")))
        page.onAllNodes(hasText("Sign in first")).assertCountEquals(0)
        // Another server's page is not known to the app.
        assertTrue(page.onAllNodes(hasText("On your server's web page")).fetchSemanticsNodes().size >= 5)
    }

    @Test fun `on the test server nothing is sent, freed or connected, and the pages say why`() {
        // The real address, and no way to it: a test asks nothing of anybody.
        val nowhere = mapOf("https.proxyHost" to "127.0.0.1", "https.proxyPort" to "1")
        nowhere.forEach(System::setProperty)
        app.prefs.run { server = BuildConfig.SERVER; backup = true }
        assertTrue(!Backup.on(app))
        assertEquals(End.OFF, runBlocking { Backup.run(app, asked = true) })
        var which by mutableStateOf("backup")
        page.setContent {
            when (which) {
                "backup" -> BackupPage(app, { }) { }
                "free" -> FreePage(app, Asked { false }) { }
                "storage" -> StoragePage(app, { }) { }
                else -> SettingsPage(app, { }) { }
            }
        }
        for (at in listOf("backup", "free", "storage")) {
            page.runOnIdle { which = at }
            page.waitForIdle()
            there("This test version sends no photos and takes no storage keys. Its server gives a sign-in code to whoever asks.")
            for (words in listOf("Turn on backup", "Back up now", "Add storage")) page.onAllNodes(hasText(words) and hasClickAction()).assertCountEquals(0)
        }
        page.runOnIdle { which = "settings" }
        there("Not in this test version")
        nowhere.keys.forEach(System::clearProperty)
    }

    @Test fun `light or dark is chosen, and stays after signing out`() {
        page.setContent { AppearancePage(app) { } }
        assertEquals("phone", app.prefs.look)
        page.onNodeWithText("Dark").performClick()
        page.waitForIdle()
        assertEquals("dark", app.prefs.look)
        page.onNodeWithText("Dark").assertIsSelected()
        app.prefs.signOut()
        assertEquals("dark", app.prefs.look)
    }

    @Test fun `a mail that is turned off is turned off on the server, with the others as they were`() {
        MockWebServer().use { server ->
            val sent = Collections.synchronizedList(mutableListOf<String>())
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.method == "PUT" -> { sent += request.body!!.utf8(); MockResponse(body = """{"data":{"preference":{}}}""") }
                    request.url.encodedPath == "/v1/auth/profile" -> MockResponse(body = """{"data":{"user":{"id":"usr_1","email":"a@example.com"}}}""")
                    else -> MockResponse(body = """{"data":{"preferences":[{"channel":"email","categories":{"billing":false,"support":null}}]}}""")
                }
            }
            server.start()
            app.prefs.server = server.url("/").toString()
            page.setContent { NotificationsPage(app) { } }
            there("Product news")
            switch("Billing").assertIsOff()
            switch("Support").assertIsOn()
            turns("Product news", on = false)
            page.waitUntil(10_000) { sent.isNotEmpty() }
            assertEquals("""{"orgId":"org_1","subjectKind":"user","subjectId":"usr_1","channel":"email","categories":{"security":true,"invitation":true,"billing":false,"product":false,"support":true}}""", sent.single())
        }
    }

    @Test fun `a stack is one on the wall, and its photos are looked at one by one`() {
        fun of(n: Int) = shot.copy(id = "ast_$n", originalName = "$n.jpg", takenAt = "2026-12-24T10:00:0${n}Z", stack = Stack("stk_1", "ast_2", 3))
        app.db.keep((1..3).map(::of) + shot.copy(id = "ast_9", takenAt = "2026-12-23T10:00:00Z"))
        app.db.tell()
        assertEquals(listOf("ast_2" to 3, "ast_9" to 0), app.db.wall().map { it.assetId to it.stack })
        shown { WallPage(it, null, { }) { } }
        photos(2)
        page.onNode(hasContentDescription("3 in a stack", substring = true)).performSemanticsAction(SemanticsActions.OnClick)
        page.waitUntil(10_000) { page.onAllNodes(hasContentDescription("in this stack", substring = true)).fetchSemanticsNodes().size == 3 }
        page.onNode(hasContentDescription("1 of 3 in this stack")).assertIsSelected()
        page.onNode(hasContentDescription("More")).performClick()
        there("Take apart")
        page.onAllNodes(hasText("Show this one first")).assertCountEquals(0)
        page.onNodeWithText("Take apart").assertExists()
        // The first touch outside a menu closes it, and does nothing else.
        page.onNode(hasContentDescription("3 of 3 in this stack")).performClick()
        page.waitUntil(10_000) { page.onAllNodes(hasText("Take apart")).fetchSemanticsNodes().isEmpty() }
        page.onNode(hasContentDescription("1 of 3 in this stack")).assertIsSelected()
        page.onNode(hasContentDescription("3 of 3 in this stack")).performClick()
        page.waitForIdle()
        page.onNode(hasContentDescription("3 of 3 in this stack")).assertIsSelected()
        page.onNode(hasContentDescription("More")).performClick()
        there("Show this one first")
    }

    /** Android's question, as a list of what it was asked. */
    private class Asked(val closes: Boolean = true, val answer: (List<Uri>) -> Boolean) : AsksAndroid {
        val times = mutableListOf<Int>()
        var back = 0
        private var then: (() -> Unit)? = null
        override fun ask(files: List<Uri>, then: () -> Unit) { times += files.size; if (answer(files)) then() else this.then = then }
        override fun takeBack() { back++; if (closes) then?.invoke() }
    }
    private fun freeing(library: FakeLibrary, android: AsksAndroid, here: () -> Boolean = { true }) {
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_MEDIA_LOCATION)
        app.db.belongTo("x")
        // The screenshot is an old one: Cleanup asks about it, and this page leaves it alone.
        media.put(Shot(2, folder = "Trips")); media.put(Shot(3, folder = "Screenshots"))
        app.prefs.run { server = library.url; folders = setOf("Camera", "Trips", "Screenshots"); wifiOnly = false; backup = true }
        runBlocking { Backup.run(app, asked = false) }
        page.setContent { if (here()) FreePage(app, android) { } }
    }

    @Test fun `space is freed after Android has asked, and what stays is told with its reason`() {
        FakeLibrary().use { library ->
            val yes = library.proof
            var n = 0
            library.proof = { if (n++ == 0) """{"assetId":"${it.id}","proven":false,"why":"copies_missing"}""" else yes(it) }
            val android = Asked { files -> files.forEach { media.shots.remove(it.lastPathSegment!!.toLong()) }; media.generation++; true }
            freeing(library, android)
            there("2 items, 14 B")
            there("1 more comes up in Cleanup, and is not counted here")
            page.onAllNodes(hasText("Free up space") and hasClickAction())[0].performClick()
            there("7 B freed")
            there("1 stays: a copy is missing")
            assertEquals(listOf(1), android.times)
            assertEquals("all are in the library and on the wall", 3, app.db.wall().count { it.assetId != null })
            assertEquals(0, app.db.counts(app.prefs.folders).out)
        }
    }

    @Test fun `with no yes nothing went, and a question nobody answers is taken back`() {
        FakeLibrary().use { library ->
            val android = Asked { false }
            freeing(library, android)
            there("2 items, 14 B")
            page.onAllNodes(hasText("Free up space") and hasClickAction())[0].performClick()
            for (n in 1..3) {
                page.waitUntil(10_000) { android.times.size == n }
                // As after a sleep: the phone's clock went on, and nothing in the app did.
                ShadowSystemClock.advanceBy(Duration.ofSeconds(91))
                page.mainClock.advanceTimeBy(1_100)
            }
            there("Nothing was deleted")
            assertEquals("three times, and then no more", listOf(2, 2, 2) to 3, android.times to android.back)
            assertEquals("the server is asked anew each time", listOf(2, 2, 2), library.asked)
            assertEquals(3, media.shots.size)
        }
    }

    @Test fun `over a question that does not go away no other is asked`() {
        FakeLibrary().use { library ->
            val android = Asked(closes = false) { false }
            freeing(library, android)
            there("2 items, 14 B")
            page.onAllNodes(hasText("Free up space") and hasClickAction())[0].performClick()
            page.waitUntil(10_000) { android.times.size == 1 }
            ShadowSystemClock.advanceBy(Duration.ofSeconds(91))
            page.mainClock.advanceTimeBy(1_100)
            page.waitUntil(10_000) { android.back == 1 }
            page.mainClock.advanceTimeBy(11_000)
            there("Nothing was deleted")
            assertEquals(listOf(2) to 1, android.times to android.back)
        }
    }

    @Test fun `a question goes with the page that asked it`() {
        FakeLibrary().use { library ->
            val android = Asked { false }
            var here by mutableStateOf(true)
            freeing(library, android) { here }
            there("2 items, 14 B")
            page.onAllNodes(hasText("Free up space") and hasClickAction())[0].performClick()
            page.waitUntil(10_000) { android.times.size == 1 }
            assertEquals(0, android.back)
            here = false
            page.waitUntil(10_000) { page.waitForIdle(); android.back == 1 }
            assertEquals(3, media.shots.size)
        }
    }

    @Test fun `date, place and description are changed on the sheet, taken back, and refused where they are not theirs`() {
        val sent = Collections.synchronizedList(mutableListOf<String>())
        var refuses = false
        var words = "null"
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.url.encodedPath
                    val a = """{"id":"ast_1","libraryId":"lib_1","ownerId":"usr_1","kind":"image","mime":"image/jpeg","sizeBytes":7,"takenAt":"2026-12-24T10:00:00Z","replicaState":"ok","copies":{"verified":1,"wanted":1}}"""
                    return MockResponse(body = when {
                        path.endsWith("assets:update") -> {
                            val b = request.body!!.utf8(); sent += b
                            Regex("\"description\":(null|\"[^\"]*\")").find(b)?.let { words = it.groupValues[1] }
                            if (refuses) """{"data":{"assets":[],"refused":["ast_1"]}}""" else """{"data":{"assets":[$a],"refused":[]}}"""
                        }
                        path.endsWith("/connections") -> """{"data":[]}"""
                        path.endsWith("/places") -> if (request.url.queryParameter("country") == null) """{"data":[{"country":"NP","countryName":"Nepal","count":3}]}""" else """{"data":[{"country":"NP","countryName":"Nepal","city":"Kathmandu","count":3,"coverAssetId":"ast_7"}]}"""
                        else -> """{"data":{"id":"x","details":{"localTime":"2026-12-24T15:45:10","timeZone":"+05:45","description":$words,"place":${if (path.endsWith("ast_7")) """{"lat":27.7,"lon":85.3}""" else "null"},"replicas":[]}}}"""
                    })
                }
            }
            server.start()
            app.prefs.server = server.url("/").toString()
            page.setContent { Facts(app, tileOf(shot), shot) }
            fun sends(n: Int) = page.waitUntil(10_000) { page.waitForIdle(); sent.size == n }
            // A window over a window over a small page: pressed as a screen reader does.

            there("Add a description")
            page.onNodeWithText("Add a description").performSemanticsAction(SemanticsActions.OnClick)
            page.onNode(hasSetTextAction()).performTextInput("On the roof")
            page.onNodeWithText("Done").performSemanticsAction(SemanticsActions.OnClick)
            sends(1)
            assertEquals("""{"description":"On the roof","assetIds":["ast_1"]}""", sent.last())
            there("On the roof"); there("Saved")
            page.onNodeWithText("Undo").performSemanticsAction(SemanticsActions.OnClick)
            sends(2)
            assertEquals("""{"description":null,"assetIds":["ast_1"]}""", sent.last())
            there("Add a description")

            page.onNodeWithText("Add a place").performSemanticsAction(SemanticsActions.OnClick)
            there("Kathmandu")
            page.onNode(hasSetTextAction()).performTextInput("somewhere")
            page.onNode(hasSetTextAction()).performImeAction()
            there("As in 27.7172, 85.3240")
            assertEquals("not sent", 2, sent.size)
            page.onNodeWithText("Kathmandu").performSemanticsAction(SemanticsActions.OnClick)
            sends(3)
            assertEquals("""{"place":{"lat":27.7,"lon":85.3},"assetIds":["ast_1"]}""", sent.last())

            page.onNode(hasText("+05:45")).performSemanticsAction(SemanticsActions.OnClick)
            there("Next")
            page.onNodeWithText("Next").performSemanticsAction(SemanticsActions.OnClick)
            there("Done")
            page.onNodeWithText("Done").performSemanticsAction(SemanticsActions.OnClick)
            page.waitForIdle()
            assertEquals("the same day and time is no change", 3, sent.size)

            refuses = true
            page.onNodeWithText("Add a description").performSemanticsAction(SemanticsActions.OnClick)
            page.onNode(hasSetTextAction()).performTextInput("x")
            page.onNodeWithText("Done").performSemanticsAction(SemanticsActions.OnClick)
            there("This photo is not yours to change.")
            page.onAllNodes(hasText("Undo")).assertCountEquals(0)
        }
    }

    @Test fun `a link is asked for as it was chosen, and no address is made up for a server whose page is not known`() {
        val sent = Collections.synchronizedList(mutableListOf<String>())
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.url.encodedPath.endsWith("/photos/shared-links")) sent += request.body!!.utf8()
                    return MockResponse(body = """{"data":{"id":"lnk_1","key":"k1"}}""")
                }
            }
            server.start()
            app.prefs.server = server.url("/").toString()
            page.setContent { Wants(app) }
            app.wanted.value = Wanted(link = true, ids = listOf("ast_1", "ast_2"))
            there("A link to 2 photos")
            page.onNode(isToggleable() and hasText("Password")).performSemanticsAction(SemanticsActions.OnClick)
            page.waitForIdle()
            page.onNodeWithText("Copy link").assertIsNotEnabled()
            page.onNode(hasSetTextAction()).performTextInput("open")
            page.onNode(isToggleable() and hasText("Ends in 30 days")).performSemanticsAction(SemanticsActions.OnClick)
            page.onNodeWithText("Copy link").assertIsEnabled().performSemanticsAction(SemanticsActions.OnClick)
            // This server is not the app's own, so nobody knows where its web page is: no address is made up.
            there("The link is made. Your server's web page shows it.")
            assertEquals(listOf("""{"assetIds":["ast_1","ast_2"],"password":"open"}"""), sent.toList())
        }
    }

    @Test fun `only what the server has can be linked, and only this app can ask for it`() {
        val sent = Tile("ast_1", 1, false, 0, 0, true)
        val here = Tile(null, 2, false, 0, 0, false)
        assertEquals(listOf(true, false, false, false), listOf(listOf(sent), listOf(here), listOf(sent, here), emptyList()).map { mayLink(app, it) })
        app.prefs.held = null
        assertEquals(false, mayLink(app, listOf(sent)))
        val number = app.offer(Wanted(link = true, ids = listOf("ast_1")))
        for (no in listOf(null, "", "1", number.dropLast(1))) { app.taken(no); assertEquals(null, app.wanted.value) }
        app.taken(number)
        assertEquals(listOf("ast_1"), app.wanted.value?.ids)
    }
}
