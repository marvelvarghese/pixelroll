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
import androidx.compose.foundation.layout.aspectRatio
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Known
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Heading
import app.pixelroll.android.wall.ink
import app.pixelroll.engine.Place
import app.pixelroll.engine.Search
import app.pixelroll.engine.json
import coil3.compose.AsyncImage
import java.time.Month
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private val KEPT = Saver<Search, String>({ json.encodeToString(Search.serializer(), it) }, { json.decodeFromString(Search.serializer(), it) })
private fun month(n: Int, style: TextStyle) = Month.of(n).getDisplayName(style, Locale.getDefault())

/** Photos by their name and words, when, where, in which album, with what camera, and photos or videos. All of it is on this phone (Known.kt): nobody is asked, and it is the same without a network. */
@Composable
fun SearchPage(shell: Shell) {
    val app = shell.app
    val signedIn = app.prefs.org != null
    var asked by rememberSaveable(stateSaver = KEPT) { mutableStateOf(Search()) }
    var sheet by remember { mutableStateOf<String?>(null) }
    val s = shell.wall("search")
    // What is typed in the bar is looked for once the fingers rest.
    LaunchedEffect(shell.asked) { if (shell.asked.trim() != asked.words) { delay(150); s.pick(false); asked = asked.copy(words = shell.asked.trim()) } }
    val acting = rememberActing(app) { s.pick(false) }
    fun ask(to: Search) { s.pick(false); asked = to }
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val learned by Known.learned.collectAsStateWithLifecycle()
    // What was found stays while the next is looked for.
    val tiles by produceState<List<Tile>?>(null, asked, changed, learned) {
        value = if (asked.empty) null else withContext(Dispatchers.IO) { app.db.find(asked, albumsHere(app).orEmpty(), ZoneId.systemDefault(), (1..12).map { month(it, TextStyle.FULL_STANDALONE) }) }
    }
    BackHandler(!s.picking && !asked.empty) { shell.asked = ""; ask(Search()) }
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
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = EDGE, vertical = 6.dp), Arrangement.spacedBy(8.dp)) {
                val time = asked.year?.let { y -> asked.month?.let { month(it, TextStyle.FULL_STANDALONE) + " " + y } ?: "$y" }
                Chip(time ?: stringResource(R.string.`when`), time != null) { sheet = "when" }
                Chip(asked.place?.name ?: stringResource(R.string.place), asked.place != null) { sheet = "place" }
                Chip(asked.camera ?: stringResource(R.string.camera), asked.camera != null) { sheet = "camera" }
                for ((kind, name) in listOf(Search.Kind.PHOTOS to R.string.photos, Search.Kind.VIDEOS to R.string.videos)) Chip(stringResource(name), asked.kind == kind) { ask(asked.copy(kind = if (asked.kind == kind) null else kind)) }
                Chip(stringResource(R.string.favourites), asked.favourites) { ask(asked.copy(favourites = !asked.favourites)) }
                // Tags and albums are the library's.
                if (signedIn) {
                    Chip(asked.tag ?: stringResource(R.string.tag), asked.tag != null) { sheet = "tag" }
                    Chip(stringResource(R.string.no_album), asked.loose) { ask(asked.copy(loose = !asked.loose)) }
                }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val found = tiles
            when {
                asked.empty -> Places(app, changed, learned) { ask(Search(place = it)) }
                found == null -> Unit
                found.isNotEmpty() -> UnderGlass(shell, "search", found, acting, actsOf("search"), pluralStringResource(R.plurals.photo_count, found.size, found.size), tabs = true, flush = !s.picking) { Looks(shell, "search", main = false) }
                else -> Title(stringResource(R.string.nothing_like_it))
            }
        }
    }

    when (sheet) {
        "when" -> Months(app, asked, { sheet = null }) { y, m -> sheet = null; ask(asked.copy(year = y, month = m)) }
        "place" -> Pick(R.string.place, { sheet = null }, asked.place != null, { countriesAndTowns(app) }, { p -> p.name to listOfNotNull(p.state?.takeIf { p.city != null && it != p.city }, p.countryName).filter { it != p.name }.joinToString(", ").ifEmpty { null } }, Place::count) { sheet = null; ask(asked.copy(place = it)) }
        "tag" -> Pick(R.string.tag, { sheet = null }, asked.tag != null, { app.db.tags() }, { it.first to null }, { it.second }) { sheet = null; ask(asked.copy(tag = it?.first)) }
        "camera" -> Pick(R.string.camera, { sheet = null }, asked.camera != null, { app.db.cameras() }, { it.first to null }, { it.second }) { sheet = null; ask(asked.copy(camera = it?.first)) }
    }
}
/** Each country and after it its towns, for one to be picked. */
private fun countriesAndTowns(app: App): List<Place> { val towns = app.db.places(towns = true).map { it.first }.groupBy { it.country }; return app.db.places(towns = false).flatMap { (c, _) -> listOf(c) + towns[c.country].orEmpty() } }

@Composable
private fun Chip(name: String, on: Boolean, press: () -> Unit) = FilterChip(on, press, { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, leadingIcon = if (on) ({ Sign(Icons.Check, null, 16.dp) }) else null)

/** Before anything is asked for: where there are photos of. */
@Composable
private fun Places(app: App, changed: Int, learned: Int, go: (Place) -> Unit) {
    val places by produceState<List<Pair<Place, Tile>>?>(null, changed, learned) { value = withContext(Dispatchers.IO) { app.db.places(towns = false) } }
    val none by produceState(false, places) { value = places?.isEmpty() == true && withContext(Dispatchers.IO) { app.db.months().isEmpty() } }
    if (none) return Title(stringResource(R.string.nothing_to_search))
    LazyVerticalGrid(GridCells.Adaptive(130.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(start = EDGE, end = EDGE, top = 4.dp, bottom = 120.dp), verticalArrangement = Arrangement.spacedBy(18.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        if (!places.isNullOrEmpty()) item("name", { GridItemSpan(maxLineSpan) }) { Text(stringResource(R.string.places), Modifier.padding(top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
        items(places.orEmpty(), { it.first.country }) { (p, newest) ->
            Column(Modifier.clickable(role = Role.Button) { go(p) }) {
                AsyncImage(remember(newest.key) { small(app, newest) }, null, Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(COVER)).background(MaterialTheme.colorScheme.surfaceVariant), contentScale = ContentScale.Crop)
                Text(p.name, Modifier.padding(top = 6.dp), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(number(p.count), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

/** One of what the photos have; the first line takes it back. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun <T : Any> Pick(title: Int, close: () -> Unit, on: Boolean, read: () -> List<T>, words: (T) -> Pair<String, String?>, count: (T) -> Int, pick: (T?) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    val all by produceState<List<T>?>(null) { value = withContext(Dispatchers.IO) { read() } }
    LazyColumn(Modifier.navigationBarsPadding()) {
        item { Text(stringResource(title), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge) }
        if (on) item { Line(stringResource(R.string.any), onClick = { pick(null) }, end = { }) }
        if (all?.isEmpty() == true) item { Line(stringResource(R.string.none_known), faint = true) }
        items(all.orEmpty()) { x -> words(x).let { (name, more) -> Line(name, more, onClick = { pick(x) }, end = { Text(number(count(x)), color = MaterialTheme.colorScheme.onSurfaceVariant) }) } }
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
