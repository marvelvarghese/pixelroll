package app.pixelroll.android

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Known
import app.pixelroll.android.data.Looking
import app.pixelroll.android.data.Prefs
import app.pixelroll.android.data.Sync
import app.pixelroll.android.ui.AsksAndroid
import app.pixelroll.android.ui.Home
import app.pixelroll.android.ui.PixelRollTheme
import app.pixelroll.android.ui.CLEANUP
import app.pixelroll.android.ui.OPENS
import app.pixelroll.android.ui.WANTED
import app.pixelroll.engine.ApiError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity(), AsksAndroid {
    private var answered: (() -> Unit)? = null
    /** Android's own page: it says how many files would be deleted from the phone, and deletes them when somebody agrees. */
    override fun ask(files: List<Uri>, then: () -> Unit) {
        // Before Android 11 there is no such question, and the page is not offered.
        if (Build.VERSION.SDK_INT < 30) return then()
        answered = then
        @Suppress("DEPRECATION") // Only a request with a number can be taken back.
        startIntentSenderForResult(MediaStore.createDeleteRequest(contentResolver, files).intentSender, DELETE, null, 0, 0, 0)
    }
    override fun takeBack() = finishActivity(DELETE)
    @Deprecated("Only so can Android's question be taken back (finishActivity)")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == TRASH) {
            val then = trashed
            trashed = null
            if (then != null) then(resultCode == RESULT_OK) else App.of(this).let { app -> app.scope.launch(Dispatchers.IO) { Backup.lookAtAll(app) } }
            return
        }
        // Yes or no, what is gone is looked up: that is the only truth about it.
        if (requestCode != DELETE) return
        val then = answered
        answered = null
        // Turned meanwhile, this is another page than the one that asked.
        if (then != null) then() else App.of(this).let { app -> app.scope.launch(Dispatchers.IO) { Backup.lookAtAll(app) } }
    }
    private var trashed: ((Boolean) -> Unit)? = null
    /** Android asks this too, and says how many. What is in its trash can come back for 30 days. */
    override fun trash(files: List<Uri>, into: Boolean, then: (Boolean) -> Unit) {
        if (Build.VERSION.SDK_INT < 30) return then(false)
        trashed = then
        @Suppress("DEPRECATION")
        startIntentSenderForResult(MediaStore.createTrashRequest(contentResolver, files, into).intentSender, TRASH, null, 0, 0, 0)
    }
    private companion object { const val DELETE = 1300; const val TRASH = 1301 }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // A question of Android's that is still open was asked by a page that is gone. Nobody waits for it any more.
        takeBack()
        val app = App.of(this)
        // Not once more when the page is only turned.
        if (savedInstanceState == null) leads(intent)
        setContent {
            val night = when (app.prefs.look) { Prefs.LIGHT -> false; Prefs.DARK -> true; else -> isSystemInDarkTheme() }
            // The clock and the buttons of Android stand out from the page, whatever the phone itself is.
            LaunchedEffect(night) { SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { night }.let { enableEdgeToEdge(it, it) } }
            PixelRollTheme(night) {
                CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground) {
                    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) { Home(app, ::refresh) }
                }
            }
        }
    }

    /**
     * Somebody left, or the screen went off. Android may let nothing of the app run from
     * here on, so its question goes at once. Under a question alone the page is not stopped.
     */
    override fun onStop() {
        super.onStop()
        takeBack()
        // Whoever comes back shows again that the phone is theirs. Turned, it is the same page.
        if (!isChangingConfigurations) App.of(this).unlocked.value = false
    }

    /** Out of Android's share drawer (ui/Links.kt). */
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); leads(intent) }
    /** Another app can start this one too, so only a page that is known, and does nothing by itself, is opened. */
    private fun leads(i: Intent) = App.of(this).let { app -> app.taken(i.getStringExtra(WANTED)); if (i.getStringExtra(OPENS) == CLEANUP) app.opens.value = CLEANUP }

    /** Opened again: what is new on the phone and in the library. */
    fun refresh() {
        val app = App.of(this)
        lifecycleScope.launch(Dispatchers.IO) {
            Backup.look(app)
            Looking.plan(app)
            app.db.tell()
            val org = app.prefs.org ?: return@launch Known.run(app)
            Backup.plan(app)
            Backup.soon(app)
            Changes.all(app)
            try {
                Sync.run(app.api, org, app.db)
                app.prefs.copied = app.api.copied()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ApiError && e.signedOut && app.prefs.session != null) app.prefs.trouble = "signin"
            }
            Known.run(app)
        }
    }
}

