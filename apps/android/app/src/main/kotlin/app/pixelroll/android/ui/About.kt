package app.pixelroll.android.ui

import android.text.format.Formatter
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Tile
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Connection
import app.pixelroll.engine.Details
import app.pixelroll.engine.Edits
import app.pixelroll.engine.Safety
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

private val WHEN = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.FULL, FormatStyle.SHORT)

/** When, with what and where a photo was taken, and where its copies are. What the phone knows is there at once; the server knows the rest. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun About(app: App, t: Tile, asset: Asset?, now: (Asset) -> Unit = { }, close: () -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    // The photo behind it is on black.
    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground) {
        val org = app.prefs.org!!
        val c = LocalContext.current
        var tries by remember { mutableIntStateOf(0) }
        var wrong by remember { mutableStateOf<Int?>(null) }
        val local by produceState<Local?>(null, t) { value = withContext(Dispatchers.IO) { if (t.assetId == null) app.db.local(t.localId) else app.db.localOf(t.assetId) } }
        val d by produceState<Details?>(null, t, tries) {
            wrong = null
            if (t.assetId != null) try { value = app.api.details(org, t.assetId) } catch (e: CancellationException) { throw e } catch (e: Exception) { wrong = wordsFor(e) }
        }
        // Only for their names; without them the copies are told of all the same.
        val storages by produceState<List<Connection>>(emptyList(), d) { if (d?.replicas?.isNotEmpty() == true) try { value = app.api.connections(org) } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
        // Whoever sees a photo only through an album is not told of its copies, and may not change it.
        val may = d?.replicas != null && t.assetId != null
        var changing by remember { mutableStateOf<String?>(null) }
        // Said on the sheet: what is said on the page is behind it.
        var told by remember { mutableStateOf<Pair<Int, (() -> Unit)?>?>(null) }
        /** What was there before is sent again when somebody takes it back. */
        fun save(what: JsonObject, before: JsonObject, again: Boolean = false) {
            changing = null
            if (what != before) app.scope.launch {
                val no = edit(app, org, t.assetId!!, what, now)
                told = if (no != null) no to null else if (again) null else R.string.saved to { save(before, what, again = true) }
                if (no == null) tries++
            }
        }
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
            Text(d?.title ?: stringResource(R.string.details), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            told?.let { (words, undo) ->
                Row(Modifier.fillMaxWidth().padding(horizontal = EDGE), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(words), Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, color = if (undo == null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                    if (undo != null) TextButton({ told = null; undo() }) { Text(stringResource(R.string.undo)) }
                }
            }
            Line(remember(t, d) { d?.localTime?.let { runCatching { LocalDateTime.parse(it).format(WHEN) }.getOrNull() } ?: Instant.ofEpochMilli(t.takenAt).atZone(ZoneId.systemDefault()).format(WHEN) }, d?.timeZone?.takeIf { d?.localTime != null }, Icons.Wait, onClick = if (may) ({ changing = "date" }) else null)
            d?.run { if (camera != null || exposure != null) Line(camera ?: exposure!!, listOfNotNull(lensModel, exposure.takeIf { camera != null }).joinToString("\n").ifEmpty { null }, Icons.Camera) }
            if (may || d?.place != null) Line(d?.place?.let(::where) ?: stringResource(R.string.add_place), null, Icons.Pin, faint = d?.place == null, onClick = if (may) ({ changing = "place" }) else null)
            if (may || d?.description != null) Line(d?.description ?: stringResource(R.string.add_description), null, Icons.Words, faint = d?.description == null, onClick = if (may) ({ changing = "words" }) else null)
            val name = asset?.originalName ?: local?.name
            val size = asset?.sizeBytes ?: local?.size
            if (size != null) Line(
                name ?: stringResource(if (t.video) R.string.videos else R.string.photos),
                listOfNotNull((asset?.width ?: local?.width)?.takeIf { it > 0 }?.let { "$it × ${asset?.height ?: local?.height}" }, Formatter.formatShortFileSize(c, size), length(t.durationMs).takeIf { t.durationMs > 0 }).joinToString(", "), Icons.Picture,
            )
            wrong?.let { Column(Modifier.padding(horizontal = EDGE)) { Again(it) { tries++ } } }
            if (t.assetId == null) Line(stringResource(R.string.only_on_phone), local?.folder, Icons.Phone)
            else asset?.let { a ->
                Line(if (Safety.isSafe(a)) pluralStringResource(R.plurals.safe_copies, a.copies.verified, a.copies.verified) else stringResource(R.string.some_copies, a.copies.verified, a.copies.wanted), local?.let { stringResource(R.string.also_on_phone) }, if (Safety.isSafe(a)) Icons.Safe else Icons.Alert)
                for (r in d?.replicas.orEmpty()) Line(storages.find { it.id == r.connectionId }?.label ?: stringResource(R.string.a_storage), stands(r), Icons.Storage)
            }
        }
        d?.let { x ->
            when (changing) {
                "date" -> Edits.taken(x, asset?.let { runCatching { Instant.parse(it.takenAt) }.getOrNull() } ?: Instant.ofEpochMilli(t.takenAt), ZoneId.systemDefault()).let { was -> When(was.local, { changing = null }) { save(Edits.date(was.copy(local = it)), Edits.date(was)) } }
                "place" -> x.place?.let { Edits.Spot(it.lat, it.lon) }.let { was -> WhereTo(app, org, was != null, { changing = null }) { save(Edits.place(it), Edits.place(was)) } }
                "words" -> Words(x.description.orEmpty(), { changing = null }) { save(Edits.description(it), Edits.description(x.description)) }
            }
        }
    }
}

/** On the server and in the phone's copy of the library. Null when it was done, or the words for why not. */
private suspend fun edit(app: App, org: String, id: String, what: JsonObject, now: (Asset) -> Unit): Int? = try {
    val a = app.api.edit(org, id, what)
    if (a != null) {
        withContext(Dispatchers.IO) { app.db.keep(listOf(a)); app.db.tell() }
        now(a)
    }
    if (a == null) R.string.not_yours_one else null
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    wordsFor(e)
}

private fun where(p: Details.Spot): String =
    listOfNotNull(p.city, p.state?.takeIf { it != p.city }, p.country?.let { Locale.Builder().setRegion(it).build().displayCountry }).joinToString(", ").ifEmpty { "%.4f, %.4f".format(p.lat, p.lon) }

@Composable
private fun stands(r: Details.Replica): String {
    val word = stringResource(when (r.state) { "ok" -> R.string.copy_ok; "pending" -> R.string.copy_pending; "missing" -> R.string.copy_missing; "draining" -> R.string.copy_draining; else -> R.string.copy_suspect })
    val at = remember(r) { r.verifiedAt?.let { runCatching { Instant.parse(it).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) }.getOrNull() } }
    return if (at != null) stringResource(R.string.copy_checked, word, at) else stringResource(R.string.copy_unchecked, word)
}
