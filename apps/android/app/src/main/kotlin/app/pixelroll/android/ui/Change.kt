package app.pixelroll.android.ui

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.engine.Edits
import app.pixelroll.engine.Place
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** The day, and then the time, on the clock where the photo was taken. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun When(was: LocalDateTime, close: () -> Unit, save: (LocalDateTime) -> Unit) {
    var day by remember { mutableStateOf<LocalDate?>(null) }
    val date = rememberDatePickerState(was.toLocalDate().atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli(), yearRange = minOf(1826, was.year)..maxOf(LocalDate.now().year, was.year))
    val time = rememberTimePickerState(was.hour, was.minute, DateFormat.is24HourFormat(LocalContext.current))
    if (day == null) DatePickerDialog(
        close,
        dismissButton = { TextButton(close) { Text(stringResource(R.string.cancel)) } },
        confirmButton = { TextButton({ day = Instant.ofEpochMilli(date.selectedDateMillis!!).atOffset(ZoneOffset.UTC).toLocalDate() }, enabled = date.selectedDateMillis != null) { Text(stringResource(R.string.next)) } },
    ) { DatePicker(date, Modifier.verticalScroll(rememberScrollState())) }
    else AlertDialog(
        close, text = { Column(Modifier.verticalScroll(rememberScrollState())) { TimePicker(time) } },
        dismissButton = { TextButton({ day = null }) { Text(stringResource(R.string.back)) } },
        // Seconds stay as they were: photos of one minute keep their order.
        confirmButton = { TextButton({ save(day!!.atTime(time.hour, time.minute, was.second)) }) { Text(stringResource(R.string.done)) } },
    )
}

/** One of the towns the library knows, or the numbers a map gives. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WhereTo(app: App, org: String, has: Boolean, close: () -> Unit, save: (Edits.Spot?) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    val scope = rememberCoroutineScope()
    var tries by remember { mutableIntStateOf(0) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    var typed by remember { mutableStateOf("") }
    var bad by remember { mutableStateOf(false) }
    val towns by produceState<List<Place>?>(null, tries) { wrong = null; try { value = app.api.countriesAndTowns(org).filter { it.city != null && it.coverAssetId != null } } catch (e: CancellationException) { throw e } catch (e: Exception) { wrong = wordsFor(e) } }
    fun numbers() { Edits.spot(typed)?.let(save) ?: run { bad = true } }
    /** A town is where a photo of it was taken: the server has no list of towns to look in. */
    fun pick(p: Place) = scope.launch { try { app.api.details(org, p.coverAssetId!!).place?.let { save(Edits.Spot(it.lat, it.lon)) } } catch (e: CancellationException) { throw e } catch (e: Exception) { wrong = wordsFor(e) } }
    LazyColumn(Modifier.navigationBarsPadding().imePadding()) {
        item { Text(stringResource(R.string.place), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge) }
        item {
            OutlinedTextField(
                typed, { typed = it.take(80); bad = false }, Modifier.fillMaxWidth().padding(horizontal = EDGE), label = { Text(stringResource(R.string.coordinates)) }, singleLine = true, isError = bad,
                supportingText = if (bad) ({ Text(stringResource(R.string.coordinates_wrong)) }) else null,
                trailingIcon = if (typed.isBlank()) null else ({ TextButton(::numbers) { Text(stringResource(R.string.done)) } }),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { numbers() }),
            )
        }
        if (has) item { Line(stringResource(R.string.no_place), onClick = { save(null) }, end = { }) }
        wrong?.let { w -> item { Column(Modifier.padding(horizontal = EDGE)) { Again(w) { tries++ } } } }
        if (!towns.isNullOrEmpty()) item { Text(stringResource(R.string.your_places), Modifier.padding(start = EDGE, end = EDGE, top = 14.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
        items(towns.orEmpty()) { p -> Line(p.name, listOfNotNull(p.state?.takeIf { it != p.city }, p.countryName).joinToString(", "), onClick = { pick(p) }, end = { }) }
    }
}

@Composable
internal fun Words(was: String, close: () -> Unit, save: (String) -> Unit) {
    var words by remember { mutableStateOf(was) }
    AlertDialog(
        close, title = { Text(stringResource(R.string.description)) },
        text = { OutlinedTextField(words, { words = it.take(5000) }, Modifier.fillMaxWidth().heightIn(min = 120.dp)) },
        dismissButton = { TextButton(close) { Text(stringResource(R.string.cancel)) } },
        confirmButton = { TextButton({ save(words) }) { Text(stringResource(R.string.done)) } },
    )
}
