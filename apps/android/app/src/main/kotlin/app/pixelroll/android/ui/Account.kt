package app.pixelroll.android.ui

import android.content.Intent
import android.text.format.DateUtils
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import app.pixelroll.android.App
import app.pixelroll.android.BuildConfig
import app.pixelroll.android.R
import app.pixelroll.engine.Device
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Who is signed in and where, and the way to delete the account, which the web page does. */
@Composable
fun AccountPage(app: App, back: () -> Unit) {
    val context = LocalContext.current
    var phones by remember { mutableStateOf<List<Device>?>(null) }
    var deletable by remember { mutableStateOf(false) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    var ending by remember { mutableStateOf<Device?>(null) }
    var naming by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(again) {
        try {
            phones = app.api.devices()
            deletable = app.api.deletable()
            wrong = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            wrong = wordsFor(e)
        }
    }
    Page(stringResource(R.string.account), back) {
        Line(app.prefs.name ?: app.prefs.email ?: "", app.prefs.email.takeIf { app.prefs.name != null }, lead = { Letter(app, 52) })
        Line(stringResource(R.string.change_name), null, Icons.Person, onClick = { naming = true })
        wrong?.let { Wrong(stringResource(it)); Quiet(stringResource(R.string.try_again)) { again++ } }
        phones?.takeIf { it.isNotEmpty() }?.let { all ->
            Rule()
            Text(stringResource(R.string.phones), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            for (d in all.sortedByDescending { it.current }) {
                if (d.current) { Line(d.name, stringResource(R.string.this_phone), Icons.Phone); continue }
                val words = stringResource(R.string.sign_out_of, d.name)
                Line(d.name, stringResource(R.string.last_used, ago(d.lastUsedAt)), Icons.Phone, end = {
                    TextButton({ ending = d }, Modifier.semantics { contentDescription = words }) { Text(stringResource(R.string.sign_out)) }
                })
            }
        }
        if (deletable) {
            Rule()
            // The page knows its own server; the app knows the page of one server only.
            if (app.prefs.server.trimEnd('/') == BuildConfig.SERVER && BuildConfig.WEB.isNotEmpty()) Line(stringResource(R.string.delete_account), stringResource(R.string.delete_account_web), Icons.Bin, onClick = {
                context.startActivity(Intent(Intent.ACTION_VIEW, "${BuildConfig.WEB}/delete-account".toUri()))
            })
            else Line(stringResource(R.string.delete_account), stringResource(R.string.delete_account_own), Icons.Bin)
        }
    }
    if (naming) NameIt(app, stringResource(R.string.change_name), app.prefs.name.orEmpty(), { naming = false }) { app.prefs.name = app.api.rename(it).displayName }
    ending?.let { d ->
        AlertDialog(
            { ending = null },
            title = { Text(stringResource(R.string.ask_sign_out, d.name)) },
            text = { Text(stringResource(R.string.sign_out_phone_more)) },
            dismissButton = { TextButton({ ending = null }) { Text(stringResource(R.string.cancel)) } },
            confirmButton = {
                TextButton({
                    ending = null
                    app.scope.launch {
                        val said = try {
                            app.api.endDevice(d.id)
                            app.getString(R.string.phone_is_out, d.name)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            app.getString(wordsFor(e))
                        }
                        app.say(Say(said))
                        again++
                    }
                }) { Text(stringResource(R.string.sign_out)) }
            },
        )
    }
}

private fun ago(at: String): String = try { DateUtils.getRelativeTimeSpanString(Instant.parse(at).toEpochMilli()).toString() } catch (_: java.time.format.DateTimeParseException) { "–" }
