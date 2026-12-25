package app.pixelroll.android

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Sync
import app.pixelroll.android.ui.AccountPage
import app.pixelroll.android.ui.AlbumsPage
import app.pixelroll.android.ui.AsksAndroid
import app.pixelroll.android.ui.BackupPage
import app.pixelroll.android.ui.FirstBackup
import app.pixelroll.android.ui.FirstStorage
import app.pixelroll.android.ui.FreePage
import app.pixelroll.android.ui.ListPage
import app.pixelroll.android.ui.OutPage
import app.pixelroll.android.ui.PixelRollTheme
import app.pixelroll.android.ui.R2Page
import app.pixelroll.android.ui.SearchPage
import app.pixelroll.android.ui.SettingsPage
import app.pixelroll.android.ui.SignIn
import app.pixelroll.android.ui.StoragePage
import app.pixelroll.android.ui.Viewer
import app.pixelroll.android.ui.WallPage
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
        // Yes or no, what is gone is looked up: that is the only truth about it.
        if (requestCode != DELETE) return
        val then = answered
        answered = null
        // Turned meanwhile, this is another page than the one that asked.
        if (then != null) then() else App.of(this).let { app -> app.scope.launch(Dispatchers.IO) { Backup.lookAtAll(app) } }
    }
    private companion object { const val DELETE = 1300 }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // A question of Android's that is still open was asked by a page that is gone. Nobody waits for it any more.
        takeBack()
        val app = App.of(this)
        setContent {
            PixelRollTheme {
                CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground) {
                    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) { Pages(app); Said(app) }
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
    }

    /** Opened again: what is new on the phone and in the library. */
    fun refresh() {
        val app = App.of(this)
        lifecycleScope.launch(Dispatchers.IO) {
            Backup.look(app)
            Backup.plan(app)
            Backup.soon(app)
            val org = app.prefs.org ?: return@launch
            try {
                Sync.run(app.api, org, app.db)
                app.prefs.copied = app.api.copied()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ApiError && e.signedOut && app.prefs.session != null) app.prefs.trouble = "signin"
            }
        }
    }
}

/** What was done, for a moment, above what is at the bottom. */
@Composable
private fun BoxScope.Said(app: App) {
    val say by app.said.collectAsStateWithLifecycle()
    val host = remember { SnackbarHostState() }
    val undo = stringResource(R.string.undo)
    LaunchedEffect(say) {
        val s = say ?: return@LaunchedEffect
        if (host.showSnackbar(s.text, if (s.undo == null) null else undo, duration = if (s.undo == null) SnackbarDuration.Short else SnackbarDuration.Long) == SnackbarResult.ActionPerformed) s.undo?.invoke()
        if (app.said.value === s) app.said.value = null
    }
    SnackbarHost(host, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 80.dp))
}

/** Where someone is: the wall, and what they opened on it. */
@Composable
private fun MainActivity.Pages(app: App) {
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    val open = rememberSaveable(saver = listSaver({ it.toList() }, { it.toMutableStateList() })) { mutableStateListOf<String>() }
    val keep = rememberSaveableStateHolder()
    val signedIn = prefs >= 0 && app.prefs.session != null
    LifecycleResumeEffect(signedIn) {
        if (signedIn) refresh()
        onPauseOrDispose { }
    }
    LaunchedEffect(signedIn) { if (!signedIn) { open.clear(); app.lists.clear() } }
    if (!signedIn) return SignIn(app)
    if (!app.prefs.started) {
        var first by rememberSaveable { mutableStateOf(if (app.prefs.hasStorage) "folders" else "storage") }
        return when (first) {
            "storage" -> FirstStorage({ first = "r2" }) { first = "folders" }
            "r2" -> R2Page(app, { first = "storage" }) { first = "folders" }
            else -> FirstBackup(app) { app.prefs.started = true }
        }
    }

    app.prefs.copied?.takeIf { it != app.prefs.told }?.let { event ->
        AlertDialog(
            { app.prefs.told = event }, title = { Text(stringResource(R.string.copied)) }, text = { Text(stringResource(R.string.copied_more)) },
            confirmButton = { TextButton({ app.prefs.told = event }) { Text(stringResource(R.string.done)) } },
        )
    }

    fun back() { open.removeLastOrNull() }
    /** The tabs are beside each other, and Back from one goes to the photos. */
    fun go(to: String) { if (to in listOf("wall", "albums", "search")) open.clear(); if (to != "wall") open += to }
    BackHandler(open.isNotEmpty()) { back() }
    val here = open.lastOrNull() ?: "wall"
    keep.SaveableStateProvider(here) {
        when {
            here.startsWith("photo|") -> here.split("|").let { (_, from, key) -> Viewer(app, from, key, ::back) }
            here == "search" -> SearchPage(app, { open += "photo|search|$it" }, ::go)
            here == "albums" -> AlbumsPage(app, ::go)
            here.startsWith("album:") || here in listOf("favourites", "archive", "trash") -> ListPage(app, here, { open += "photo|$here|$it" }, ::go, ::back)
            here.startsWith("choose:") -> WallPage(app, here.removePrefix("choose:"), { }, { }, ::back)
            here == "backup" -> BackupPage(app, ::back) { open += it }
            here == "free" -> FreePage(app, LocalActivity.current as? AsksAndroid, ::back)
            here == "storage" -> StoragePage(app, ::back) { open += "r2" }
            here == "r2" -> R2Page(app, ::back) { open.clear() }
            here == "settings" -> SettingsPage(app, ::back) { open += it }
            here == "out" -> OutPage(app, { open += "photo|out|$it" }, ::back)
            here == "account" -> AccountPage(app, ::back)
            else -> WallPage(app, null, { open += "photo|wall|$it" }, ::go) { }
        }
    }
}
