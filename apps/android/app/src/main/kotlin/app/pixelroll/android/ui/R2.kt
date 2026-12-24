package app.pixelroll.android.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.NewConnection
import app.pixelroll.engine.R2Keys
import kotlinx.coroutines.launch

/** For someone who has never seen Cloudflare: a bucket, a key, paste, done. */
@Composable
fun R2Page(app: App, back: () -> Unit, done: () -> Unit) {
    val context = LocalContext.current
    val window = LocalActivity.current?.window
    val clipboard = remember { context.getSystemService(ClipboardManager::class.java) }
    val scope = rememberCoroutineScope()
    var step by rememberSaveable { mutableIntStateOf(1) }
    var bucket by rememberSaveable { mutableStateOf("my-photos-" + List(4) { "abcdefghjkmnpqrstuvwxyz23456789".random() }.joinToString("")) }
    // Not saved, on purpose: a key is in memory while this page is open, and nowhere else on the phone.
    var keys by remember { mutableStateOf(R2Keys()) }
    var wrong by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var second by rememberSaveable { mutableStateOf(app.prefs.hasStorage) }

    // No screenshot and no preview among recent apps while a key may be on it.
    DisposableEffect(step >= 3) {
        if (step >= 3) window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
    fun previous() { wrong = null; if (step in 2..3) step-- else back() }
    BackHandler(step in 2..3) { previous() }
    fun cloudflare() = context.startActivity(Intent(Intent.ACTION_VIEW, "https://dash.cloudflare.com/?to=/:account/r2/overview".toUri()))
    val nothing = stringResource(R.string.nothing_found)
    val texts = listOf(R.string.refused_keys, R.string.refused_role, R.string.went_wrong, R.string.no_network).associateWith { stringResource(it) }
    val noBucket = stringResource(R.string.refused_bucket, bucket)

    fun paste() {
        val clip = clipboard.primaryClip
        val text = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(context).toString() else ""
        val more = keys + text
        wrong = if (more == keys) nothing else null
        // The key does not stay where other apps can read it.
        if (more.secret != keys.secret) clipboard.clearPrimaryClip()
        keys = more
    }
    fun connect() {
        busy = true
        wrong = null
        scope.launch {
            try {
                app.api.connect(app.prefs.org!!, NewConnection("s3-compatible", "Cloudflare R2", if (second) "backup" else "primary", keys.credentials(bucket)))
                keys = R2Keys()
                app.prefs.hasStorage = true
                app.prefs.trouble = null
                step = 4
            } catch (e: Exception) {
                val words = wordsFor(e)
                // The server passes on S3's own word for it, in its message.
                val said = e.message.orEmpty()
                wrong = when {
                    e !is ApiError -> texts[words]
                    e.status == 403 -> texts[R.string.refused_role]
                    listOf("InvalidAccessKeyId", "SignatureDoesNotMatch", "Unauthorized", "401").any { it in said } || e.code == "validation_failed" -> texts[R.string.refused_keys]
                    listOf("NoSuchBucket", "AccessDenied", "404", "403").any { it in said } -> noBucket
                    else -> texts[R.string.went_wrong]
                }
            } finally {
                busy = false
            }
        }
    }

    Page(
        stringResource(R.string.r2), if (step == 4) null else ::previous,
        bottom = {
            wrong?.let { Text(it, Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.error) }
            when (step) {
                1 -> {
                    Second(stringResource(R.string.open_cloudflare)) { cloudflare() }
                    Main(stringResource(R.string.done), R2Keys.bucketName(bucket)) { step = 2 }
                }
                2 -> {
                    Second(stringResource(R.string.open_cloudflare)) { cloudflare() }
                    Main(stringResource(R.string.done)) { step = 3 }
                }
                3 -> if (keys.complete) Main(stringResource(if (busy) R.string.connecting else R.string.connect), !busy) { connect() } else Main(stringResource(R.string.paste)) { paste() }
                else -> {
                    Main(stringResource(R.string.start_backup)) {
                        if (app.prefs.folders.isNotEmpty()) app.prefs.backup = true
                        app.db.tryAgain()
                        Backup.plan(app)
                        Backup.soon(app)
                        done()
                    }
                }
            }
        },
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = EDGE, vertical = 6.dp), Arrangement.spacedBy(5.dp)) {
            repeat(4) { Box(Modifier.weight(1f).height(5.dp).background(if (it < step) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.secondaryContainer, CircleShape)) }
        }
        when (step) {
            1 -> {
                Title(stringResource(R.string.make_bucket), stringResource(R.string.make_bucket_more))
                Line(stringResource(R.string.press_create), stringResource(R.string.r2_free), Icons.Storage)
                val label = stringResource(R.string.name_it)
                OutlinedTextField(
                    bucket, { bucket = it.lowercase().trim() }, Modifier.fillMaxWidth().padding(horizontal = EDGE, vertical = 8.dp), label = { Text(label) }, singleLine = true, isError = !R2Keys.bucketName(bucket),
                    trailingIcon = { IconButton({ clipboard.setPrimaryClip(ClipData.newPlainText(label, bucket)) }) { Sign(Icons.Copy, stringResource(R.string.copy)) } },
                )
            }
            2 -> {
                Title(stringResource(R.string.make_key), stringResource(R.string.make_key_more))
                Line(stringResource(R.string.key_step_1), icon = Icons.Plus)
                Line(stringResource(R.string.key_step_2), icon = Icons.Check)
                Line(stringResource(R.string.key_step_3, bucket), icon = Icons.Storage)
            }
            3 -> {
                Title(stringResource(R.string.paste_it), stringResource(R.string.paste_more))
                @Composable fun piece(name: Int, there: Boolean) = Line(stringResource(name), stringResource(if (there) R.string.found else R.string.still_needed), if (there) Icons.Check else Icons.Copy, tint = if (there) tones.good else androidx.compose.ui.graphics.Color.Unspecified)
                piece(R.string.access_key, keys.accessKeyId != null)
                piece(R.string.secret_key, keys.secret != null)
                piece(R.string.endpoint, keys.accountId != null)
                if (app.prefs.hasStorage) Choice(stringResource(R.string.use_as_backup), second) { second = it }
            }
            else -> Title(stringResource(R.string.connected), stringResource(R.string.connected_more), Icons.Check, tones.good)
        }
    }
}
