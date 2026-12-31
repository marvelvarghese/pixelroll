package app.pixelroll.android.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.R
import app.pixelroll.android.backup.BackUpNow
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.backup.Free
import app.pixelroll.android.backup.signOut
import app.pixelroll.android.data.Access
import app.pixelroll.android.data.Counts
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Sync
import app.pixelroll.android.wall.Ends
import app.pixelroll.android.wall.Group
import app.pixelroll.android.wall.Mark
import app.pixelroll.android.wall.Marks
import app.pixelroll.engine.Connection
import app.pixelroll.engine.Health
import app.pixelroll.engine.Safety
import app.pixelroll.engine.Standing
import app.pixelroll.engine.Tone
import coil3.compose.AsyncImage
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the server says of copies and storage; null where it could not be asked, which is not the same as none. */
private suspend fun ask(app: App): Pair<Health?, List<Connection>?> {
    suspend fun <T> or(f: suspend () -> T): T? = try { f() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    val org = app.prefs.org!!
    val connections = or { app.api.connections(org) }?.filter { it.state != "removed" }
    if (connections != null) app.prefs.hasStorage = connections.isNotEmpty()
    return or { app.api.health(org) } to connections
}

@Composable
fun BackupPage(app: App, back: () -> Unit, open: (String) -> Unit) {
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    val sending by Backup.sending.collectAsStateWithLifecycle()
    var said by remember { mutableStateOf<Pair<Health?, List<Connection>?>?>(null) }
    LaunchedEffect(sending == null) { said = ask(app) }
    val counts by produceState<Counts?>(null, changed, prefs) { value = withContext(Dispatchers.IO) { app.db.counts(app.prefs.folders) } }
    // The network and the charger come and go while this is looked at.
    val hold by produceState<Backup.Hold?>(null, changed, prefs, sending == null) { while (true) { value = withContext(Dispatchers.IO) { Backup.hold(app) }; delay(3000) } }
    val context = LocalContext.current
    val phone = remember { Phone(app) }
    val on = app.prefs.backup
    // Without it a backup runs all the same, only unseen.
    val scope = rememberCoroutineScope()
    var costs by remember { mutableStateOf(false) }
    val notes = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { BackUpNow.start(app, costs) }
    fun now(any: Boolean) { costs = any; if (Build.VERSION.SDK_INT >= 33) notes.launch(Manifest.permission.POST_NOTIFICATIONS) else BackUpNow.start(app, any) }
    var mayCost by remember { mutableStateOf<Long?>(null) }
    var access by remember { mutableStateOf(phone.access()) }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { access = phone.access(); app.prefs.trouble = null }

    mayCost?.let { bytes -> MayCost(bytes, { mayCost = null }) { any -> mayCost = null; now(any) } }
    Page(
        stringResource(R.string.backup), back,
        bottom = {
            if (!on) Main(stringResource(R.string.turn_on)) { if (access == Access.NONE) photos.launch(PHOTO_PERMISSIONS) else { app.prefs.backup = true; Backup.plan(app); Backup.soon(app) } }
            else Main(stringResource(if (sending == null) R.string.back_up_now else R.string.backing_up), sending == null) {
                scope.launch {
                    val left = withContext(Dispatchers.IO) { app.db.unsent(app.prefs.folders).sumOf { it.size } }
                    if (left > 0 && BackUpNow.wouldCost(app)) mayCost = left else now(false)
                }
            }
        },
    ) {
        val c = counts ?: return@Page
        said?.let { (health, connections) -> Stands(Safety.standing(health, connections, c.library, if (on) c.onlyHere else 0), c, on, open) }
        when (hold) {
            Backup.Hold.NETWORK -> Line(stringResource(R.string.hold_network), null, Icons.Wait)
            Backup.Hold.WIFI -> Line(stringResource(R.string.hold_wifi), null, Icons.Wait)
            Backup.Hold.INTERNET -> Line(stringResource(R.string.hold_internet), stringResource(R.string.hold_internet_more), Icons.Wait)
            Backup.Hold.CHARGER -> Line(stringResource(R.string.hold_charger), null, Icons.Wait)
            null -> Unit
        }
        if (on && c.out > 0) Line(pluralStringResource(R.plurals.out, c.out, number(c.out)), stringResource(R.string.out_more), Icons.Phone, onClick = { open("out") })
        sending?.let { s ->
            Line(s.name ?: stringResource(R.string.a_locked_one), stringResource(R.string.progress, Formatter.formatShortFileSize(context, s.sent), Formatter.formatShortFileSize(context, s.size)),
                lead = { if (s.name == null) Box(Modifier.size(52.dp), Alignment.Center) { Mark(Marks.Lock) } else AsyncImage(LocalThumb(s.localId, s.video), null, Modifier.size(52.dp).clip(RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop) }, end = { },
                under = { LinearProgressIndicator({ if (s.size == 0L) 0f else s.sent.toFloat() / s.size }, Modifier.fillMaxWidth().padding(top = 8.dp)) })
        }
        when (app.prefs.trouble) {
            null -> Unit
            "access" -> Line(stringResource(R.string.trouble_access), null, Icons.Alert, onClick = { photos.launch(PHOTO_PERMISSIONS) })
            "signin" -> Line(stringResource(R.string.trouble_signin), null, Icons.Alert, onClick = { app.scope.launch { signOut(app) } })
            "no_connections" -> Unit
            "no_room", "quota_exceeded", "storage_full" -> Line(stringResource(R.string.trouble_full), stringResource(R.string.add_storage), Icons.Alert, onClick = { open("r2") })
            else -> Line(stringResource(R.string.trouble_other), null, Icons.Alert)
        }
        val read by produceState<Long?>(null, changed) { value = withContext(Dispatchers.IO) { Sync.last(app.db) } }
        read?.takeIf { System.currentTimeMillis() - it > TimeUnit.DAYS.toMillis(1) }?.let { at ->
            Line(stringResource(R.string.not_read), stringResource(R.string.not_read_more, DateUtils.getRelativeTimeSpanString(at).toString()), Icons.Alert, end = { }, onClick = {
                app.scope.launch { try { withContext(Dispatchers.IO) { Sync.run(app.api, app.prefs.org!!, app.db) } } catch (e: Exception) { app.say(Say(app.getString(wordsFor(e)))) } }
            })
        }
        val last = app.prefs.lastRun
        if (on && last > 0 && System.currentTimeMillis() - last > TimeUnit.DAYS.toMillis(2)) Line(
            stringResource(R.string.battery_settings), stringResource(R.string.not_run), Icons.Alert,
            onClick = { context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))) },
        )
        if (access == Access.SOME) Line(stringResource(R.string.some_photos), stringResource(R.string.allow_all), Icons.Picture, onClick = { photos.launch(PHOTO_PERMISSIONS) })
        if (access != Access.NONE && !phone.placesKept()) Line(stringResource(R.string.places_missing), stringResource(R.string.allow), Icons.Picture, onClick = { photos.launch(PHOTO_PERMISSIONS) })
        // Null: nothing on this phone is safe yet.
        val room by produceState<Long?>(null, changed, prefs) { value = withContext(Dispatchers.IO) { app.db.safeHere(Long.MAX_VALUE).ifEmpty { null }?.filter { it.takenAt < Free.before(app.prefs.keepNew) }?.sumOf { it.size } } }
        room?.takeIf { Build.VERSION.SDK_INT >= 30 }?.let { n -> Line(stringResource(R.string.free_up), if (n > 0) Formatter.formatShortFileSize(context, n) else null, Icons.Free, onClick = { open("free") }) }
        Rule()
        FolderChoices(app, access)
        Rule()
        Choice(stringResource(R.string.only_wifi), app.prefs.wifiOnly) { app.prefs.wifiOnly = it; Backup.plan(app); Backup.soon(app) }
        Choice(stringResource(R.string.large_charging), app.prefs.largeCharging) { app.prefs.largeCharging = it; Backup.soon(app) }
        if (on) Line(stringResource(R.string.last_run, if (last == 0L) "–" else DateUtils.getRelativeTimeSpanString(last).toString()), faint = true)
        if (on) Quiet(stringResource(R.string.turn_off)) { app.prefs.backup = false; Backup.plan(app) }
    }
}

/** "Only on Wi-Fi" is on and there is none: what it would be, before it costs anything. */
@Composable
private fun MayCost(bytes: Long, close: () -> Unit, go: (Boolean) -> Unit) = AlertDialog(
    close, title = { Text(stringResource(R.string.not_on_wifi)) }, text = { Text(stringResource(R.string.not_on_wifi_more, Formatter.formatShortFileSize(LocalContext.current, bytes))) },
    dismissButton = { TextButton({ go(false) }) { Text(stringResource(R.string.wait_for_wifi)) } },
    confirmButton = { TextButton({ go(true) }) { Text(stringResource(R.string.send_now)) } },
)

@Composable
private fun Stands(s: Standing, c: Counts, on: Boolean, open: (String) -> Unit) {
    val n = number(s.count)
    val (title, more) = when (s.what) {
        Standing.What.ALL_SAFE -> R.string.stand_all_safe to null
        Standing.What.ONE_COPY -> R.string.stand_one_copy to R.string.stand_one_copy_more
        Standing.What.ON_ITS_WAY -> R.string.stand_on_its_way to null
        Standing.What.NOT_CHECKED -> R.string.stand_not_checked to R.string.stand_not_checked_more
        Standing.What.LOST -> R.string.stand_lost to null
        Standing.What.LAST_COPY -> R.string.stand_last_copy to R.string.stand_last_copy_more
        Standing.What.MISSING -> R.string.stand_missing to null
        Standing.What.NO_STORAGE -> R.string.stand_no_storage to R.string.stand_no_storage_more
        Standing.What.STORAGE_NEEDS_YOU -> R.string.stand_needs_you to null
        Standing.What.NO_PHOTOS -> (if (on) R.string.stand_no_photos else R.string.backup_off) to null
    }
    val tint = when (s.tone) { Tone.GOOD -> tones.good; Tone.BAD -> tones.bad; else -> tones.waiting }
    val icon = when (s.tone) { Tone.GOOD -> Icons.Check; Tone.BAD -> Icons.Alert; Tone.UNKNOWN -> Icons.Alert; Tone.WAITING -> if (s.what == Standing.What.ON_ITS_WAY) Icons.Up else Icons.Alert }
    val safe = if (c.safe > 0 && s.what != Standing.What.NOT_CHECKED) stringResource(R.string.safe_count, number(c.safe)) else null
    Title(stringResource(title, n), listOfNotNull(safe, more?.let { stringResource(it) }).joinToString("\n").ifEmpty { null }, icon, tint)
    when (s.what) {
        Standing.What.NO_STORAGE, Standing.What.ONE_COPY -> Line(stringResource(R.string.add_storage), null, Icons.Storage, onClick = { open("r2") })
        Standing.What.STORAGE_NEEDS_YOU, Standing.What.LOST -> Line(stringResource(R.string.storage), null, Icons.Storage, onClick = { open("storage") })
        else -> Unit
    }
}

@Composable
fun StoragePage(app: App, back: () -> Unit, add: () -> Unit) {
    val context = LocalContext.current
    var asked by remember { mutableStateOf(false) }
    val all by produceState<List<Connection>?>(null) { value = ask(app).second; asked = true }
    Page(stringResource(R.string.storage), back, bottom = { Main(stringResource(R.string.add_storage), onClick = add) }) {
        if (asked && all == null) Wrong(stringResource(R.string.no_network))
        all?.forEach { c ->
            val role = stringResource(when (c.role) { "backup" -> R.string.role_backup; "spare" -> R.string.role_spare; else -> R.string.role_primary })
            val trouble = if (c.breakerReason == "auth") stringResource(R.string.reconnect) else if (c.nearlyFull) stringResource(R.string.nearly_full) else null
            val total = c.capBytes ?: c.quotaTotal
            val used = c.usedBytes?.let { u -> Formatter.formatShortFileSize(context, u).let { if (total != null) stringResource(R.string.progress, it, Formatter.formatShortFileSize(context, total)) else it } }
            Line(c.label, listOfNotNull(trouble ?: role, used).joinToString(", "), Icons.Storage, tint = if (trouble != null) tones.waiting else androidx.compose.ui.graphics.Color.Unspecified)
        }
    }
}

/** Lines that belong together. */
@Composable
private fun Pack(content: @Composable ColumnScope.() -> Unit) = Group(Modifier.padding(horizontal = 12.dp), content)

@Composable
fun SettingsPage(app: App, back: () -> Unit, open: (String) -> Unit) {
    val context = LocalContext.current
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val here by produceState(0, changed, prefs) { value = withContext(Dispatchers.IO) { app.db.counts(app.prefs.folders).onlyHere } }
    Page(stringResource(R.string.settings), back) {
        val signedIn = app.prefs.session != null
        Pack {
            if (signedIn) Line(app.prefs.name ?: app.prefs.email ?: "", app.prefs.email.takeIf { app.prefs.name != null }, lead = { Letter(app, 52) }, onClick = { open("account") })
            else Line(stringResource(R.string.sign_in), stringResource(R.string.sign_in_more), Icons.Person, onClick = { open("signin") })
        }
        if (signedIn) Pack {
            Line(stringResource(R.string.backup), if (!app.prefs.backup) stringResource(R.string.backup_off) else if (here > 0) stringResource(R.string.stand_on_its_way, number(here)) else null, Icons.Up, onClick = { open("backup") })
            Line(stringResource(R.string.storage), null, Icons.Storage, onClick = { open("storage") })
        }
        Pack {
            Choice(stringResource(R.string.sections), app.prefs.sections) { app.prefs.sections = it }
            Choice(stringResource(R.string.large_favourites), app.prefs.largeFavourites) { app.prefs.largeFavourites = it }
            Line(stringResource(R.string.sort_by), stringResource(R.string.newest_at), Icons.Picture, end = { Ends(ends(app, prefs), Modifier.width(170.dp)) })
            Choice(stringResource(R.string.haptics), app.prefs.haptics) { app.prefs.haptics = it }
        }
        Pack {
            Line(stringResource(R.string.source), stringResource(R.string.licence), Icons.Picture, onClick = { context.startActivity(Intent(Intent.ACTION_VIEW, BuildConfig.SOURCE_URL.toUri())) })
            Line(stringResource(R.string.place_names), stringResource(R.string.place_names_by), Icons.Picture)
            if (signedIn) Line(stringResource(R.string.sign_out), stringResource(R.string.sign_out_more), Icons.Person, end = { }, onClick = {
                // Not this page's: it is gone before the work is done.
                app.scope.launch { signOut(app) }
            })
        }
        if (BuildConfig.TEST_VERSION) Line(stringResource(R.string.test_version), null, Icons.Alert, tint = tones.waiting)
        Line(stringResource(R.string.app_name) + " " + BuildConfig.VERSION_NAME, faint = true)
    }
}
