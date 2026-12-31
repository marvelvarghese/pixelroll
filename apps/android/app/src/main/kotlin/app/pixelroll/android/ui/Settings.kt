package app.pixelroll.android.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.backup.signOut
import app.pixelroll.android.data.Prefs
import app.pixelroll.android.data.onTestServer
import app.pixelroll.android.wall.Ends
import app.pixelroll.android.wall.Group
import app.pixelroll.android.wall.Pick
import app.pixelroll.engine.Letters
import app.pixelroll.engine.Library
import app.pixelroll.engine.Org
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Lines that belong together. */
@Composable
private fun Pack(content: @Composable ColumnScope.() -> Unit) = Group(Modifier.padding(horizontal = 12.dp), content)

/** Everything that can be set, under the names and in the order that the website and the iPhone have (look.md, 20.2). */
@Composable
fun SettingsPage(app: App, back: () -> Unit, open: (String) -> Unit) {
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val here by produceState(0, changed, prefs) { value = withContext(Dispatchers.IO) { app.db.counts(app.prefs.folders).onlyHere } }
    val signedIn = app.prefs.session != null
    val first = stringResource(R.string.sign_in_first).takeIf { !signedIn }
    Page(stringResource(R.string.settings), back) {
        Pack {
            if (signedIn) Line(app.prefs.name ?: app.prefs.email ?: "", app.prefs.email.takeIf { app.prefs.name != null }, lead = { Letter(app, 52) }, onClick = { open("account") })
            else Line(stringResource(R.string.sign_in), stringResource(R.string.sign_in_more), Icons.Person, onClick = { open("signin") })
        }
        // Without an account each of these leads to signing in.
        Pack {
            Line(stringResource(R.string.backup), first ?: if (!Backup.on(app)) stringResource(R.string.backup_off) else if (here > 0) stringResource(R.string.stand_on_its_way, number(here)) else null, Icons.Up, onClick = { open("backup") })
            Line(stringResource(R.string.free_up), first, Icons.Free, onClick = { open("free") })
            if (Cleaning.POSSIBLE) Line(stringResource(R.string.cleanup), stringResource(R.string.cleanup_what), Icons.Bin, onClick = { open(CLEANUP) })
            Line(stringResource(R.string.storage), first, Icons.Storage, onClick = { open("storage") })
        }
        Pack {
            Web(app, R.string.people, "people", Icons.Person) { open("signin") }
            Web(app, R.string.import_photos, "import", Icons.Up) { open("signin") }
        }
        Pack {
            Line(stringResource(R.string.photos), stringResource(R.string.photos_more), Icons.Picture, onClick = { open("photos") })
            Line(stringResource(R.string.notifications), first ?: stringResource(R.string.notifications_more), Icons.Wait, onClick = { open("notifications") })
            Line(stringResource(R.string.appearance), stringResource(when (app.prefs.look) { Prefs.LIGHT -> R.string.look_light; Prefs.DARK -> R.string.look_dark; else -> R.string.look_phone }), Icons.Picture, onClick = { open("appearance") })
        }
        Pack {
            Line(stringResource(R.string.libraries), first, Icons.Album, onClick = { open("libraries") })
            Web(app, R.string.rules, "storage/policies", Icons.Safe) { open("signin") }
            Web(app, R.string.ai, "ai", Icons.Find) { open("signin") }
            Web(app, R.string.apps, "apps", Icons.Phone) { open("signin") }
            Line(stringResource(R.string.plan), first, Icons.Check, onClick = { open("plan") })
            Line(stringResource(R.string.workspace), first, Icons.Person, onClick = { open("workspace") })
        }
        Pack {
            if (signedIn) {
                Line(stringResource(R.string.account), null, Icons.Person, onClick = { open("account") })
                Web(app, R.string.security, "/account/security", Icons.Safe) { open("signin") }
            }
            Line(stringResource(R.string.about), stringResource(R.string.app_name) + " " + BuildConfig.VERSION_NAME, Icons.About, onClick = { open("about") })
            if (signedIn) Line(stringResource(R.string.sign_out), stringResource(R.string.sign_out_more), Icons.Person, end = { }, onClick = {
                // Not this page's: it is gone before the work is done.
                app.scope.launch { signOut(app) }
            })
        }
        if (BuildConfig.TEST_VERSION) Line(stringResource(R.string.test_version), null, Icons.Alert, tint = tones.waiting)
    }
}

/** What is set on the website, which this opens, and says so. The app knows the page of its own server only. */
@Composable
private fun Web(app: App, name: Int, path: String, icon: ImageVector, signIn: () -> Unit) {
    val context = LocalContext.current
    val page = pageOf(app).takeUnless { onTestServer(app) }
    val more = when { app.prefs.session == null -> R.string.sign_in_first; onTestServer(app) -> R.string.not_in_test; page == null -> R.string.on_website; else -> R.string.opens_website }
    // Without the name of the workspace the website shows its first page, and asks who it is.
    val at = if (path.startsWith("/")) path else app.prefs.slug?.let { "/orgs/$it/$path" }.orEmpty()
    Line(stringResource(name), stringResource(more), icon, onClick = if (app.prefs.session == null) signIn else if (page == null) null else ({ context.startActivity(Intent(Intent.ACTION_VIEW, "$page$at".toUri())) }))
}

/** On the test server nothing is sent, freed or connected, and the page says why. */
@Composable
fun TestOnly(app: App) { if (onTestServer(app)) Line(stringResource(R.string.test_sentence), null, Icons.Alert, tint = tones.waiting) }

/** How the wall looks. */
@Composable
fun PhotosSettings(app: App, back: () -> Unit) {
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    Page(stringResource(R.string.photos), back) {
        Pack {
            Line(stringResource(R.string.sort_by), stringResource(R.string.newest_at), Icons.Picture, end = { Ends(ends(app, prefs), Modifier.width(170.dp)) })
            Choice(stringResource(R.string.sections), app.prefs.sections) { app.prefs.sections = it }
            Choice(stringResource(R.string.large_favourites), app.prefs.largeFavourites) { app.prefs.largeFavourites = it }
        }
    }
}

@Composable
fun AppearancePage(app: App, back: () -> Unit) {
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    Page(stringResource(R.string.appearance), back) {
        if (prefs >= 0) Box(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
            Ends(listOf(Prefs.PHONE to R.string.look_phone, Prefs.LIGHT to R.string.look_light, Prefs.DARK to R.string.look_dark).map { (k, words) -> Pick(stringResource(words), null, app.prefs.look == k) { app.prefs.look = k } })
        }
        Pack { Choice(stringResource(R.string.haptics), app.prefs.haptics) { app.prefs.haptics = it } }
    }
}

/** What is asked of the server when a page opens: nothing until it is there, or why it is not. */
@Composable
private fun <T : Any> Asked(app: App, ask: suspend (org: String) -> T, show: @Composable (T) -> Unit) {
    var wrong by remember { mutableStateOf<Int?>(null) }
    var got by remember { mutableStateOf<T?>(null) }
    var tries by remember { mutableIntStateOf(0) }
    LaunchedEffect(tries) { wrong = null; try { got = ask(app.prefs.org ?: return@LaunchedEffect) } catch (e: CancellationException) { throw e } catch (e: Exception) { wrong = wordsFor(e) } }
    wrong?.let { Wrong(stringResource(it)); Quiet(stringResource(R.string.try_again)) { tries++ } }
    got?.let { show(it) }
}

/** Which mails PixelRoll sends. What was never chosen is on, as the server has it. */
@Composable
fun NotificationsPage(app: App, back: () -> Unit) {
    val scope = rememberCoroutineScope()
    Page(stringResource(R.string.notifications), back) {
        Asked(app, { app.api.letters(it) }) { was ->
            var now by remember(was) { mutableStateOf(was) }
            fun turn(to: Letters) {
                val before = now
                now = to
                scope.launch { try { app.api.letters(app.prefs.org!!, to) } catch (e: CancellationException) { throw e } catch (e: Exception) { now = before; app.say(Say(app.getString(wordsFor(e)))) } }
            }
            Pack {
                Choice(stringResource(R.string.mail_security), now.security, stringResource(R.string.mail_security_more)) { turn(now.copy(security = it)) }
                Choice(stringResource(R.string.mail_invitations), now.invitation) { turn(now.copy(invitation = it)) }
                Choice(stringResource(R.string.mail_billing), now.billing) { turn(now.copy(billing = it)) }
                Choice(stringResource(R.string.mail_product), now.product) { turn(now.copy(product = it)) }
                Choice(stringResource(R.string.mail_support), now.support) { turn(now.copy(support = it)) }
            }
        }
    }
}

@Composable
fun LibrariesPage(app: App, back: () -> Unit) = Page(stringResource(R.string.libraries), back) {
    Asked(app, { org -> app.api.setup(org).libraries }) { all: List<Library> ->
        Pack { for (l in all) Line(l.name, stringResource(when (l.role) { "owner" -> R.string.role_owner; "viewer" -> R.string.role_viewer; else -> R.string.role_editor }), Icons.Album) }
    }
    Pack { Web(app, R.string.libraries_web, "libraries", Icons.Album) { } }
}

/** What the plan is. Nothing is sold in the app. */
@Composable
fun PlanPage(app: App, back: () -> Unit) = Page(stringResource(R.string.plan), back) {
    Asked(app, { org -> app.api.plan(org) }) { Title(it.name ?: stringResource(R.string.no_plan)) }
}

/** To read, and to copy with a tap. */
@Composable
fun WorkspacePage(app: App, back: () -> Unit) = Page(stringResource(R.string.workspace), back) {
    val copied = stringResource(R.string.copied_it)
    Asked(app, { org -> app.api.organizations().first { it.id == org }.also { app.prefs.slug = it.slug } }) { o: Org ->
        Pack {
            for ((name, value) in listOf(R.string.name to o.name, R.string.workspace_address to o.slug, R.string.workspace_id to o.id)) Line(stringResource(name), value, Icons.Copy, end = { }, onClick = {
                app.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(app.getString(name), value))
                app.say(Say(copied))
            })
        }
    }
}

@Composable
fun AboutPage(app: App, back: () -> Unit) {
    val context = LocalContext.current
    Page(stringResource(R.string.about), back) {
        Pack {
            Line(stringResource(R.string.app_name), BuildConfig.VERSION_NAME, Icons.Picture)
            Line(stringResource(R.string.source), stringResource(R.string.licence), Icons.Picture, onClick = { context.startActivity(Intent(Intent.ACTION_VIEW, BuildConfig.SOURCE_URL.toUri())) })
            Line(stringResource(R.string.place_names), stringResource(R.string.place_names_by), Icons.Picture)
        }
        if (BuildConfig.TEST_VERSION) Line(stringResource(R.string.test_version), if (onTestServer(app)) stringResource(R.string.test_sentence) else null, Icons.Alert, tint = tones.waiting)
    }
}
