package app.pixelroll.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.tileOf
import app.pixelroll.android.wall.Heading
import app.pixelroll.android.wall.ink
import app.pixelroll.engine.Place
import app.pixelroll.engine.Search
import app.pixelroll.engine.Suggestion
import app.pixelroll.engine.json
import java.time.Month
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private val KEPT = Saver<Search, String>({ json.encodeToString(Search.serializer(), it) }, { json.decodeFromString(Search.serializer(), it) })
private fun month(n: Int, style: TextStyle) = Month.of(n).getDisplayName(style, Locale.getDefault())

/** Photos by their name and words, when, where, with what camera, and photos or videos. The server looks; without a network it says so. */
@Composable
fun SearchPage(shell: Shell) {
    val app = shell.app
    val org = app.prefs.org.orEmpty()
    var asked by rememberSaveable(stateSaver = KEPT) { mutableStateOf(Search()) }
    var sheet by remember { mutableStateOf<String?>(null) }
    val s = shell.wall("search")
    // What is typed in the bar is asked for once the fingers rest.
    LaunchedEffect(shell.asked) { if (shell.asked.trim() != asked.words) { delay(350); s.pick(false); asked = asked.copy(words = shell.asked.trim()) } }
    // What was found stays while one of it is looked at, and goes with the question.
    val question = remember(asked) { json.encodeToString(Search.serializer(), asked) }
    val listed = remember(question) { app.lists["search"]?.takeIf { it.of == question } ?: Listed().also { it.of = question; app.lists["search"] = it } }
    val acting = rememberActing(app, listed) { s.pick(false) }
    fun ask(to: Search) { s.pick(false); asked = to }
    // On this phone first: names and folders, at once and without a network. What the library knows besides comes to it.
    val mine by produceState<List<Tile>?>(null, question) {
        value = if (asked.words.isEmpty() || asked.copy(words = "") != Search()) emptyList() else withContext(Dispatchers.IO) {
            val names = app.db.names()
            val parts = asked.words.lowercase().split(" ").filter(String::isNotEmpty)
            app.db.wall().filter { t -> names[t.key]?.let { n -> parts.all(n::contains) } == true }
        }
    }
    LaunchedEffect(listed, listed.again) {
        if (asked.empty || app.prefs.org == null || (listed.whole && listed.again == 0)) return@LaunchedEffect
        val filter = JsonObject(asked.filter(ZoneId.systemDefault()) + ("collapseStacks" to JsonPrimitive(true)))
        listed.read { at -> app.api.search(org, null, filter, at) }
    }
    BackHandler(!s.picking && !asked.empty) { shell.asked = ""; ask(Search()) }
    val tiles = remember(listed.assets, mine) {
        val far = listed.assets.orEmpty().map(::tileOf)
        val keys = far.mapTo(HashSet()) { it.key }
        (far + mine.orEmpty().filter { it.key !in keys }).sortedByDescending { it.takenAt }
    }
    val edge = edges()
    val focus = LocalFocusManager.current
    Column(Modifier.fillMaxSize().background(ink.page).pointerInput(focus) {
        // Whoever moves what is here has done with typing: the keyboard makes room for it.
        awaitEachGesture {
            val first = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            while (true) {
                val now = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == first.id }?.takeIf { it.pressed } ?: break
                if (abs(now.position.y - first.position.y) > viewConfiguration.touchSlop) { focus.clearFocus(); break }
            }
        }
    }) {
        if (!s.picking) Column(Modifier.padding(top = edge.top + 12.dp, start = edge.start, end = edge.end)) {
            if (asked.empty) Heading(stringResource(R.string.search), Modifier.padding(horizontal = EDGE))
            if (app.prefs.org != null) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = EDGE, vertical = 6.dp), Arrangement.spacedBy(8.dp)) {
                val time = asked.year?.let { y -> asked.month?.let { month(it, TextStyle.FULL_STANDALONE) + " " + y } ?: "$y" }
                Chip(time ?: stringResource(R.string.`when`), time != null) { sheet = "when" }
                Chip(asked.place?.name ?: stringResource(R.string.place), asked.place != null) { sheet = "place" }
                Chip(asked.camera ?: stringResource(R.string.camera), asked.camera != null) { sheet = "camera" }
                for ((kind, name) in listOf(Search.Kind.PHOTOS to R.string.photos, Search.Kind.VIDEOS to R.string.videos)) Chip(stringResource(name), asked.kind == kind) { ask(asked.copy(kind = if (asked.kind == kind) null else kind)) }
                Chip(stringResource(R.string.favourites), asked.favourites) { ask(asked.copy(favourites = !asked.favourites)) }
                Chip(asked.tag ?: stringResource(R.string.tag), asked.tag != null) { sheet = "tag" }
                Chip(stringResource(R.string.no_album), asked.loose) { ask(asked.copy(loose = !asked.loose)) }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                asked.empty -> if (app.prefs.org != null) Places(app, org) { ask(Search(place = it)) }
                tiles.isNotEmpty() -> UnderGlass(shell, "search", tiles, acting, actsOf("search"), pluralStringResource(R.plurals.photo_count, tiles.size, tiles.size), tabs = true, flush = !s.picking) { Looks(shell, "search", main = false) }
                listed.wrong != null -> Column(Modifier.padding(horizontal = EDGE)) { Again(listed.wrong!!) { listed.reload() } }
                listed.whole || app.prefs.org == null -> Title(stringResource(R.string.nothing_like_it))
            }
        }
    }

    when (sheet) {
        "when" -> Months(app, asked, { sheet = null }) { y, m -> sheet = null; ask(asked.copy(year = y, month = m)) }
        "place" -> Pick(app, R.string.place, { sheet = null }, asked.place != null, { app.api.countriesAndTowns(org) }, { p -> p.name to listOfNotNull(p.state?.takeIf { p.city != null && it != p.city }, p.countryName).filter { it != p.name }.joinToString(", ").ifEmpty { null } }, Place::count) { sheet = null; ask(asked.copy(place = it)) }
        "tag" -> Pick(app, R.string.tag, { sheet = null }, asked.tag != null, { app.api.tags(org) }, { it.name to null }, { null }) { sheet = null; ask(asked.copy(tag = it?.name)) }
        "camera" -> Pick(app, R.string.camera, { sheet = null }, asked.camera != null, { app.api.suggestions(org, "model") }, { it.value to null }, Suggestion::count) { sheet = null; ask(asked.copy(camera = it?.value)) }
    }
}

@Composable
private fun Chip(name: String, on: Boolean, press: () -> Unit) = FilterChip(on, press, { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, leadingIcon = if (on) ({ Sign(Icons.Check, null, 16.dp) }) else null)

/** Before anything is asked for: where there are photos of. */
@Composable
private fun Places(app: App, org: String, go: (Place) -> Unit) {
    var tries by remember { mutableIntStateOf(0) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    val places by produceState<List<Place>?>(null, tries) { wrong = null; try { value = app.api.places(org) } catch (e: Exception) { wrong = wordsFor(e) } }
    val none by produceState(false, places) { value = places?.isEmpty() == true && withContext(Dispatchers.IO) { app.db.months().isEmpty() } }
    if (none) return Title(stringResource(R.string.nothing_to_search))
    LazyVerticalGrid(GridCells.Adaptive(130.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(start = EDGE, end = EDGE, top = 4.dp, bottom = 120.dp), verticalArrangement = Arrangement.spacedBy(18.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        wrong?.let { w -> item("wrong", { GridItemSpan(maxLineSpan) }) { Again(w) { tries++ } } }
        if (!places.isNullOrEmpty()) item("name", { GridItemSpan(maxLineSpan) }) { Text(stringResource(R.string.places), Modifier.padding(top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
        items(places.orEmpty(), { "${it.country}/${it.state}/${it.city}" }) { p ->
            Column(Modifier.clickable(role = Role.Button) { go(p) }) {
                Cover(app, p.coverAssetId)
                Text(p.name, Modifier.padding(top = 6.dp), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(listOfNotNull(p.countryName.takeIf { it != p.name }, number(p.count)).joinToString(", "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** One of what the library has; the first line takes it back. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun <T : Any> Pick(app: App, title: Int, close: () -> Unit, on: Boolean, ask: suspend () -> List<T>, words: (T) -> Pair<String, String?>, count: (T) -> Int?, pick: (T?) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    var tries by remember { mutableIntStateOf(0) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    val all by produceState<List<T>?>(null, tries) { wrong = null; try { value = ask() } catch (e: Exception) { wrong = wordsFor(e) } }
    LazyColumn(Modifier.navigationBarsPadding()) {
        item { Text(stringResource(title), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge) }
        if (on) item { Line(stringResource(R.string.any), onClick = { pick(null) }, end = { }) }
        wrong?.let { w -> item { Column(Modifier.padding(horizontal = EDGE)) { Again(w) { tries++ } } } }
        if (all?.isEmpty() == true) item { Line(stringResource(R.string.none_known), faint = true) }
        items(all.orEmpty()) { x -> words(x).let { (name, more) -> Line(name, more, onClick = { pick(x) }, end = { count(x)?.let { Text(number(it), color = MaterialTheme.colorScheme.onSurfaceVariant) } }) } }
    }
}

/** The years and months there are photos of, from the phone's copy of the library. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun Months(app: App, asked: Search, close: () -> Unit, pick: (Int?, Int?) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    val years by produceState<List<Pair<Int, List<Int>>>?>(null) {
        value = withContext(Dispatchers.IO) { app.db.months() }.mapNotNull { m -> m.split("-").mapNotNull(String::toIntOrNull).takeIf { it.size == 2 } }.groupBy({ it[0] }, { it[1] }).toList()
    }
    LazyColumn(Modifier.navigationBarsPadding()) {
        item { Text(stringResource(R.string.`when`), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge) }
        if (asked.year != null) item { Line(stringResource(R.string.any), onClick = { pick(null, null) }, end = { }) }
        items(years.orEmpty(), { it.first }) { (year, months) ->
            Column(Modifier.fillMaxWidth().padding(horizontal = EDGE, vertical = 4.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("$year", asked.year == year && asked.month == null) { pick(year, null) }
                    for (m in months) Chip(month(m, TextStyle.SHORT_STANDALONE), asked.year == year && asked.month == m) { pick(year, m) }
                }
            }
        }
    }
}
