package app.pixelroll.android.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Access
import app.pixelroll.android.data.Folder
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Phone
import app.pixelroll.engine.Api
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.Session
import coil3.compose.AsyncImage
import java.io.IOException
import java.text.NumberFormat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What is said when a request failed; the server's own words are for logs. */
fun wordsFor(e: Exception): Int = when {
    e is CancellationException -> throw e
    e is ApiError && e.status < 500 -> R.string.went_wrong
    e is ApiError -> R.string.went_wrong
    e is IOException -> R.string.no_network
    // An answer this app cannot read, or a fault of its own.
    else -> R.string.went_wrong
}

/** Signed in, and there is nothing yet to be in: setting up is the web's. */
private class NoWorkspace : Exception()

@Composable
fun SignIn(app: App) {
    var step by rememberSaveable { mutableStateOf("welcome") }
    var email by rememberSaveable { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var challenge by rememberSaveable { mutableStateOf("") }
    var testing by remember { mutableStateOf<String?>(null) }
    var server by rememberSaveable { mutableStateOf(app.prefs.server) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun go(what: suspend () -> Unit) {
        if (busy) return
        busy = true
        wrong = null
        scope.launch {
            try { what() } catch (e: Exception) {
                wrong = when {
                    e is NoWorkspace -> R.string.no_workspace
                    e !is ApiError -> wordsFor(e)
                    e.status == 429 -> R.string.too_often
                    step != "code" -> wordsFor(e)
                    // Too many tries, too old or used: no code that is typed now can be right.
                    e.code == "precondition_failed" -> R.string.code_over
                    e.code == "account_closed" -> R.string.account_closed
                    e.status < 500 -> R.string.wrong_code
                    else -> wordsFor(e)
                }
            } finally { busy = false }
        }
    }
    fun start() = go {
        val started = app.api.loginStart(email.trim())
        challenge = started.challengeId
        testing = started.delivery?.code.takeIf { BuildConfig.DEBUG }
        code = ""
        step = "code"
    }
    fun finish() = go {
        val s = app.api.loginComplete(challenge, code.trim(), App.deviceName(app))
        val p = app.prefs
        // With the new session, but not kept yet: once it is, this page is gone and what it still does with it.
        val api = Api(p.server, app.http) { s.token }
        val orgs = api.organizations()
        val org = orgs.find { it.slug == s.user.lastOrgSlug } ?: orgs.firstOrNull() ?: throw NoWorkspace()
        val setup = api.setup(org.id)
        val storage = api.connections(org.id).any { it.state != "removed" }
        withContext(Dispatchers.IO) { app.db.belongTo("${p.server.trimEnd('/')} ${s.user.id} ${org.id}") }
        p.org = org.id
        p.slug = org.slug
        p.library = (setup.libraries.firstOrNull { it.role == "owner" && it.encryption == null } ?: setup.libraries.firstOrNull { it.role != "viewer" && it.encryption == null })?.id
        p.hasStorage = storage
        p.name = s.user.displayName
        p.email = s.user.email
        // Last: this is what being signed in is.
        p.held = Session.held(s, System.currentTimeMillis())
    }

    Page(
        "", if (step == "welcome") null else ({ step = "welcome"; wrong = null }),
        bottom = {
            wrong?.let { Text(stringResource(it), Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.error) }
            when (step) {
                "welcome" -> {
                    Main(stringResource(R.string.continue_email)) { step = "email" }
                    Quiet(stringResource(R.string.own_server)) { step = "server" }
                }
                "server" -> Main(stringResource(R.string.done)) {
                    val at = server.trim().trimEnd('/')
                    if (runCatching { Api(at, app.http) { null } }.isFailure) wrong = R.string.bad_server else { app.prefs.server = at; step = "email" }
                }
                "email" -> Main(stringResource(R.string.send_code), !busy && email.contains('@')) { start() }
                else -> {
                    if (wrong == R.string.code_over) Main(stringResource(R.string.new_code), !busy) { start() }
                    else {
                        Main(stringResource(R.string.sign_in), !busy && code.isNotBlank()) { finish() }
                        Quiet(stringResource(R.string.new_code)) { start() }
                    }
                    Quiet(stringResource(R.string.other_email)) { step = "email"; wrong = null }
                }
            }
        },
    ) {
        Row(Modifier.padding(horizontal = EDGE, vertical = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Image(painterResource(R.drawable.ic_note), null, Modifier.size(34.dp), colorFilter = ColorFilter.tint(MaterialTheme.colorScheme.primary))
            Text(stringResource(R.string.app_name), Modifier.padding(start = 4.dp), style = MaterialTheme.typography.titleLarge)
        }
        val field = Modifier.fillMaxWidth().padding(horizontal = EDGE)
        when (step) {
            "welcome" -> {
                Title(stringResource(R.string.welcome))
                if (BuildConfig.TEST_VERSION) Line(stringResource(R.string.test_version), null, Icons.Alert, tint = tones.waiting)
            }
            "server" -> OutlinedTextField(server, { server = it }, field, label = { Text(stringResource(R.string.server)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
            "email" -> OutlinedTextField(
                email, { email = it }, field.semantics { contentType = ContentType.EmailAddress }, label = { Text(stringResource(R.string.email)) }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { start() }),
            )
            else -> {
                Text(testing?.let { stringResource(R.string.code_testing, it) } ?: stringResource(R.string.code_sent, email.trim()), Modifier.padding(horizontal = EDGE, vertical = 8.dp))
                OutlinedTextField(
                    code, { code = it }, field.semantics { contentType = ContentType.SmsOtpCode }, label = { Text(stringResource(R.string.code)) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { finish() }),
                )
            }
        }
    }
}

/** Before folders: without a storage nothing can go anywhere. Who skips it is asked again on the wall and on Backup. */
@Composable
fun FirstStorage(add: () -> Unit, skip: () -> Unit) = Page(
    "", null,
    bottom = {
        Main(stringResource(R.string.add_storage), onClick = add)
        Quiet(stringResource(R.string.not_now), skip)
    },
) { Title(stringResource(R.string.first_storage), stringResource(R.string.first_storage_more)) }

/** What to ask for: the photos, their place, and that a backup may show itself. */
val PHOTO_PERMISSIONS: Array<String> = when {
    Build.VERSION.SDK_INT >= 34 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED, Manifest.permission.ACCESS_MEDIA_LOCATION)
    Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION)
    else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.ACCESS_MEDIA_LOCATION)
}

@Composable
fun FirstBackup(app: App, done: () -> Unit) {
    val phone = remember { Phone(app) }
    var access by remember { mutableStateOf(phone.access()) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { access = phone.access() }
    Page(
        "", null,
        bottom = {
            if (access == Access.NONE) Main(stringResource(R.string.agree)) { ask.launch(PHOTO_PERMISSIONS) }
            else Main(stringResource(R.string.start), app.prefs.folders.isNotEmpty()) {
                app.prefs.backup = true
                Backup.plan(app)
                Backup.soon(app)
                done()
            }
            Quiet(stringResource(R.string.not_now)) { done() }
        },
    ) {
        Title(stringResource(R.string.back_up_phone), if (access == Access.NONE) stringResource(R.string.needs_photos) else null)
        if (access != Access.NONE) {
            if (access == Access.SOME) Line(stringResource(R.string.some_photos), stringResource(R.string.allow_all), Icons.Picture, onClick = { ask.launch(PHOTO_PERMISSIONS) })
            FolderChoices(app, access)
            Rule()
            Choice(stringResource(R.string.only_wifi), app.prefs.wifiOnly) { app.prefs.wifiOnly = it }
        }
    }
}

@Composable
fun FolderChoices(app: App, access: Access) {
    val folders by produceState<List<Folder>?>(null, access) {
        val there = withContext(Dispatchers.IO) { Phone(app).folders(app.db.lockedHere().mapTo(HashSet()) { it.id }) }
        // The camera's is on to begin with, and on a new phone before there is a photo in it.
        val camera = there.firstOrNull { it.name.equals("camera", true) } ?: Folder(Phone.CAMERA, "Camera", 0, 0, false)
        if (!app.prefs.foldersChosen) app.prefs.folders = setOf(camera.id)
        value = if (camera in there) there else listOf(camera) + there
    }
    LaunchedEffect(access) { withContext(Dispatchers.IO) { Backup.look(app) } }
    folders?.forEach { f ->
        Choice(
            f.name.ifEmpty { "/" }, f.id in app.prefs.folders, pluralStringResource(R.plurals.items, f.count, number(f.count)),
            lead = { if (f.count == 0 || f.closed) Box(Modifier.size(52.dp), Alignment.Center) { Sign(Icons.Picture, null) } else AsyncImage(LocalThumb(f.cover, f.coverVideo), null, Modifier.size(52.dp).clip(RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop) },
        ) { on -> app.prefs.folders = if (on) app.prefs.folders + f.id else app.prefs.folders - f.id }
    }
}

fun number(n: Int): String = NumberFormat.getIntegerInstance().format(n)
