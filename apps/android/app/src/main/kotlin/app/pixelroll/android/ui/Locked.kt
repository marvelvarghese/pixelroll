package app.pixelroll.android.ui

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Free
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.MayGo
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.PutAway
import app.pixelroll.android.data.Remade
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.mayGo
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.SwitchLine
import app.pixelroll.android.wall.glass
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The phone's own lock: a finger, a face or its PIN. This app knows none of them, only whether Android was content. */
object Door {
    fun there(c: Context) = c.getSystemService(KeyguardManager::class.java).isDeviceSecure
    fun ask(a: Activity, then: (Boolean) -> Unit) {
        val b = BiometricPrompt.Builder(a).setTitle(a.getString(R.string.locked))
        if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL) else @Suppress("DEPRECATION") b.setDeviceCredentialAllowed(true)
        b.build().authenticate(CancellationSignal(), a.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) = then(true)
            override fun onAuthenticationError(code: Int, words: CharSequence?) = then(false)
        })
    }
}

/** Private photos: behind the phone's own lock, on no picture of the screen, and shut again as soon as the app is left. */
@Composable
fun LockedPage(shell: Shell, back: () -> Unit) {
    val app = shell.app
    val activity = LocalActivity.current
    DisposableEffect(activity) {
        activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose {
            activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            if (activity?.isChangingConfigurations != true) app.unlocked.value = false
        }
    }
    // Not one that stands still while the app is away: the first picture after it is the shut door.
    val open by app.unlocked.collectAsState()
    if (open) Inside(shell, back) else Outside(app, activity, back)
}

@Composable
private fun Outside(app: App, activity: Activity?, back: () -> Unit) {
    var there by remember { mutableStateOf(Door.there(app)) }
    // Whoever has just set a lock comes back to this page.
    LifecycleResumeEffect(Unit) { there = Door.there(app); onPauseOrDispose { } }
    var asking by remember { mutableStateOf(false) }
    var answered by remember { mutableLongStateOf(-10_000) }
    fun ask() {
        if (activity == null || asking) return
        asking = true
        Door.ask(activity) { asking = false; answered = SystemClock.elapsedRealtime(); app.unlocked.value = it }
    }
    // Once each time somebody comes to this page, and only when the app is in front: Android asks nobody for one that is not.
    // Before Android 11 the PIN has a page of its own, and whoever comes back from there has just said no.
    var due by remember { mutableStateOf(false) }
    val front = LocalWindowInfo.current.isWindowFocused
    LifecycleStartEffect(there) { due = there && !asking && SystemClock.elapsedRealtime() - answered > 1000; onStopOrDispose { due = false } }
    LaunchedEffect(due, front) { if (due && front) { due = false; ask() } }
    Page(stringResource(R.string.locked), back, bottom = { if (there) Main(stringResource(R.string.open_locked)) { ask() } else SetLock(activity) }) {
        if (there) Title(stringResource(R.string.locked_shut), stringResource(R.string.locked_shut_more)) else Title(stringResource(R.string.no_lock), stringResource(R.string.no_lock_more))
    }
}

@Composable
private fun SetLock(activity: Activity?) = Main(stringResource(R.string.set_lock)) { activity?.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }

@Composable
private fun Inside(shell: Shell, back: () -> Unit) {
    val app = shell.app
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val tiles by produceState<List<Tile>?>(null, changed) { value = withContext(Dispatchers.IO) { app.db.locked() } }
    val here by produceState(emptyList<Local>(), changed) { value = withContext(Dispatchers.IO) { app.db.lockedHere() } }
    val s = shell.wall("locked")
    val acting = rememberActing(app) { s.pick(false) }
    val edge = edges()
    UnderGlass(
        shell, "locked", tiles, acting, actsOf("locked"), stringResource(R.string.locked), back = back,
        below = {
            if (here.isNotEmpty() && !s.picking) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = edge.bottom + 16.dp, start = 16.dp, end = 16.dp).glass(RoundedCornerShape(24.dp), strong = true).padding(horizontal = 18.dp, vertical = 12.dp)) { StillShown(app, here) }
        },
        empty = { Title(stringResource(R.string.no_locked), stringResource(R.string.no_locked_more)) },
    ) { if (!tiles.isNullOrEmpty()) Looks(shell, "locked", main = false) }
}

/** What other apps on the phone still show, and what would change that. */
@Composable
private fun StillShown(app: App, here: List<Local>) {
    val taking by app.taking.collectAsStateWithLifecycle()
    val android = LocalActivity.current as? AsksAndroid
    val may = mayGo(app)
    Column {
        Text(pluralStringResource(R.plurals.still_shown, here.size, here.size), style = MaterialTheme.typography.titleMedium)
        val t = taking
        val ready = here.any { it.assetId != null }
        val more = when {
            t is Step.Checking -> stringResource(R.string.free_reading)
            t != null -> stringResource(R.string.free_asking)
            may != MayGo.YES -> stringResource(whyNot(may))
            !ready -> stringResource(R.string.back_up_first)
            else -> null
        }
        if (more != null) Text(more, Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        else if (android != null) Box(Modifier.padding(top = 10.dp)) { Main(stringResource(R.string.take_off)) { takeOff(app, android, null) } }
    }
}
private fun whyNot(may: MayGo) = when (may) { MayGo.OLD_ANDROID -> R.string.off_old_android; MayGo.TEST -> R.string.off_test; else -> R.string.back_up_first }

/** Asked once, before anything is locked. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LockSheet(app: App, n: Int, close: () -> Unit, go: (take: Boolean) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    val activity = LocalActivity.current
    var there by remember { mutableStateOf(Door.there(app)) }
    LifecycleResumeEffect(Unit) { there = Door.there(app); onPauseOrDispose { } }
    val may = mayGo(app)
    var take by remember { mutableStateOf(may == MayGo.YES && app.prefs.lockTakes) }
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
        Text(if (there) pluralStringResource(R.plurals.ask_lock, n, n) else stringResource(R.string.no_lock), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        @Composable fun Says(words: Int) = Text(stringResource(words), Modifier.padding(horizontal = EDGE, vertical = 6.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (there) {
            Says(R.string.ask_lock_more)
            SwitchLine(stringResource(R.string.take_off_too), take, stringResource(if (may == MayGo.YES) R.string.take_off_more else whyNot(may)), Marks.Phone, first = true, enabled = may == MayGo.YES) { if (may == MayGo.YES) { take = it; app.prefs.lockTakes = it } }
            Says(R.string.lock_storage)
        } else Says(R.string.no_lock_more)
        Column(Modifier.padding(start = EDGE, end = EDGE, top = 10.dp)) { if (there) Main(stringResource(R.string.lock_it)) { go(take) } else SetLock(activity) }
    }
}

/**
 * Off the phone, so that no other app shows them: by the way of "Free up space", which
 * lets go only of a file whose copies the server has just found, and after Android has asked.
 * And only what the server has locked too: until then the library would show it to others.
 * @param some of these in the library; null for every one that is locked
 */
internal fun takeOff(app: App, android: AsksAndroid, some: Set<String>?) {
    if (app.taking.value != null) return
    app.taking.value = Step.Checking(0, 0)
    app.scope.launch {
        try {
            val told = withContext(Dispatchers.IO) { Changes.send(app) }
            val files = withContext(Dispatchers.IO) {
                val waits = app.db.waits().mapTo(HashSet()) { it.asset }
                app.db.lockedHere().filter { f -> f.sha1 != null && f.assetId.let { it != null && (some == null || it in some) && it !in waits && app.db.asset(it)?.visibility == "locked" } }.take(Free.AT_ONCE)
            }
            // The library has the picture of an edited one too, and it can be made again.
            if (told) withContext(Dispatchers.IO) { for (e in app.db.madeOfLocked(some)) Remade.clear(app, e) }
            if (!told || files.isEmpty()) { if (some == null) app.say(Say(app.getString(if (told) R.string.freed_none else R.string.no_network))); return@launch }
            withContext(Dispatchers.IO) {
                val paths = Phone(app).paths(files.map { it.id })
                app.db.putAway(files.map { PutAway(it.assetId!!, it.name, paths[it.id].orEmpty(), it.mime, it.video, it.takenAt, it.modified, it.size, it.sha1!!) })
            }
            val gone = freeUp(app, android, files) { app.taking.value = it }.gone
            keepPictures(app, gone.mapNotNull { it.file.assetId })
            if (gone.isNotEmpty()) app.say(Say(app.resources.getQuantityString(R.plurals.taken_off, gone.size, gone.size))) else if (some == null) app.say(Say(app.getString(R.string.freed_none)))
        } finally {
            app.taking.value = null
        }
    }
}

/** What stood on the phone is looked at there first: its pictures are fetched while there is a network. */
private fun keepPictures(app: App, ids: List<String>) {
    val org = app.prefs.org ?: return
    val loader = SingletonImageLoader.get(app)
    for (id in ids) for (part in listOf("thumbnail", "preview")) loader.enqueue(ImageRequest.Builder(app).data(app.api.file(org, id, part)).memoryCachePolicy(CachePolicy.DISABLED).build())
}
