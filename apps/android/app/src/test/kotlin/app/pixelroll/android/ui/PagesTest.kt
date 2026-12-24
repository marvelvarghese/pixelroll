package app.pixelroll.android.ui

import android.Manifest
import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import app.pixelroll.android.App
import app.pixelroll.android.FakeKeystore
import app.pixelroll.android.FakeMedia
import app.pixelroll.android.Shot
import app.pixelroll.engine.Held
import org.junit.After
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

/** What is chosen on a page is seen on it at once. */
@RunWith(RobolectricTestRunner::class)
class PagesTest {
    /** The empty page that the test draws on is no part of the app. */
    @get:Rule(order = 0) val empty = object : ExternalResource() {
        override fun before() { shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java)) }
    }
    @get:Rule(order = 1) val page = createComposeRule()
    private val app get() = RuntimeEnvironment.getApplication() as App

    @Before fun start() {
        FakeKeystore.install()
        val media = Robolectric.buildContentProvider(FakeMedia::class.java).create("media").get()
        media.put(Shot(1)); media.put(Shot(2, folder = "Screenshots"))
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().build())
        shadowOf(app).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        app.prefs.run { server = "http://127.0.0.1:1"; held = Held("t"); org = "org_1"; library = "lib_1"; hasStorage = true }
    }
    @After fun stop() = app.db.close()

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
}
