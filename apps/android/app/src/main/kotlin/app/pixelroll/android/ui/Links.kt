package app.pixelroll.android.ui

import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Parcelable
import android.service.chooser.ChooserAction
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.MainActivity
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.SwitchLine
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.launch

/** Something of PixelRoll's own that was chosen for these photos: a link to them, or an album that is shared. */
class Wanted(val link: Boolean, val ids: List<String>)
const val WANTED = "wanted"
/** The most photos in one link, as the server has it. */
private const val MOST = 500

/** Both work only with what the server has: signed in, and every one of them backed up. */
fun mayLink(app: App, tiles: List<Tile>) = app.prefs.session != null && tiles.size in 1..MOST && tiles.all { it.assetId != null }

/** From Android 14 on, an app can put rows of its own into the share drawer. */
val OWN_ROWS = Build.VERSION.SDK_INT >= 34
fun Intent.withOurs(app: App, tiles: List<Tile>): Intent = apply {
    if (Build.VERSION.SDK_INT < 34 || !mayLink(app, tiles)) return@apply
    val ids = tiles.mapNotNull { it.assetId }
    val rows = listOf(Triple(true, R.string.make_link, R.drawable.link), Triple(false, R.string.to_shared_album, R.drawable.people)).map { (link, words, mark) ->
        val number = app.offer(Wanted(link, ids))
        val open = Intent(app, MainActivity::class.java).putExtra(WANTED, number).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        ChooserAction.Builder(Icon.createWithResource(app, mark), app.getString(words), PendingIntent.getActivity(app, number.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)).build()
    }
    putExtra(Intent.EXTRA_CHOOSER_CUSTOM_ACTIONS, rows.toTypedArray<Parcelable>())
}

/** The page of what was chosen, over everything. */
@Composable
fun Wants(app: App) {
    val now by app.wanted.collectAsStateWithLifecycle()
    val w = now ?: return
    fun over() { app.wanted.value = null }
    if (app.prefs.session == null) return over()
    if (w.link) LinkSheet(app, w.ids, ::over) else IntoAlbum(app, ::over, shared = true) { id -> over(); app.into(id, w.ids) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LinkSheet(app: App, ids: List<String>, close: () -> Unit) {
    var locked by remember { mutableStateOf(false) }
    var word by remember { mutableStateOf("") }
    var ends by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var wrong by remember { mutableStateOf<String?>(null) }
    ModalBottomSheet({ if (!busy) close() }, containerColor = MaterialTheme.colorScheme.background) {
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().imePadding()) {
            Text(pluralStringResource(R.plurals.link_to, ids.size, ids.size), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            SwitchLine(stringResource(R.string.password), locked, mark = Marks.Lock, first = true) { locked = it }
            if (locked) OutlinedTextField(
                word, { word = it.take(100) }, Modifier.fillMaxWidth().padding(horizontal = EDGE, vertical = 6.dp), label = { Text(stringResource(R.string.password_least)) }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            )
            SwitchLine(stringResource(R.string.ends_30), ends, mark = Marks.Calendar) { ends = it }
            wrong?.let { Wrong(it) }
            Column(Modifier.padding(start = EDGE, end = EDGE, top = 14.dp)) {
                Main(stringResource(if (busy) R.string.making_link else R.string.copy_link), on = !busy && (!locked || word.length >= 4)) {
                    busy = true
                    app.scope.launch {
                        try {
                            val made = app.api.makeLink(app.prefs.org!!, ids, word.takeIf { locked }, if (ends) Instant.now().plus(30, ChronoUnit.DAYS).toString() else null)
                            val page = pageOf(app)
                            if (made.key == null || page == null) wrong = app.getString(R.string.link_there)
                            else {
                                app.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(app.getString(R.string.app_name), "$page/share#${made.key}"))
                                app.say(Say(app.getString(R.string.link_copied)))
                                close()
                            }
                        } catch (e: Exception) { wrong = app.getString(wordsFor(e)) } finally { busy = false }
                    }
                }
            }
        }
    }
}
/** Where a server's web pages are. The app knows it only of its own. */
private fun pageOf(app: App): String? = BuildConfig.WEB.trimEnd('/').takeIf { it.isNotEmpty() && app.prefs.server.trimEnd('/') == BuildConfig.SERVER.trimEnd('/') }
