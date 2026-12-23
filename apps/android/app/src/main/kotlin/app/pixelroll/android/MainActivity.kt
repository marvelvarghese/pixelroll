package app.pixelroll.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Sync
import app.pixelroll.android.ui.BackupPage
import app.pixelroll.android.ui.FirstBackup
import app.pixelroll.android.ui.FirstStorage
import app.pixelroll.android.ui.PixelRollTheme
import app.pixelroll.android.ui.R2Page
import app.pixelroll.android.ui.SettingsPage
import app.pixelroll.android.ui.SignIn
import app.pixelroll.android.ui.StoragePage
import app.pixelroll.android.ui.Viewer
import app.pixelroll.android.ui.WallPage
import app.pixelroll.engine.ApiError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = App.of(this)
        setContent {
            PixelRollTheme {
                CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground) {
                    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) { Pages(app) }
                }
            }
        }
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
                if (e is ApiError && e.signedOut) app.prefs.trouble = "signin"
            }
        }
    }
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
    LaunchedEffect(signedIn) { if (!signedIn) open.clear() }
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
    BackHandler(open.isNotEmpty()) { back() }
    val here = open.lastOrNull() ?: "wall"
    keep.SaveableStateProvider(here) {
        when {
            here.startsWith("photo:") -> Viewer(app, here.removePrefix("photo:"), ::back)
            here == "backup" -> BackupPage(app, ::back) { open += it }
            here == "storage" -> StoragePage(app, ::back) { open += "r2" }
            here == "r2" -> R2Page(app, ::back) { open.clear() }
            here == "settings" -> SettingsPage(app, ::back) { open += it }
            else -> WallPage(app, { open += "photo:$it" }) { open += it }
        }
    }
}
