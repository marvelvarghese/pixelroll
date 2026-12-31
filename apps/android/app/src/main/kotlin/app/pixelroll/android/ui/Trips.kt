package app.pixelroll.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Known
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Heading
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Part
import app.pixelroll.android.wall.Plated
import app.pixelroll.android.wall.Round
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.Spot
import app.pixelroll.android.wall.Words
import app.pixelroll.android.wall.faces
import app.pixelroll.android.wall.fill
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import app.pixelroll.android.wall.spot
import app.pixelroll.engine.Trip
import app.pixelroll.engine.Trips
import app.pixelroll.engine.countryName
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun CoroutineScope.launchIO(what: suspend () -> Unit) = launch(Dispatchers.IO) { what() }

/** Journeys that nobody has answered for yet, the newest first, and the photos of each. Home is worked out here each time, and written down nowhere. */
fun journeys(app: App, today: LocalDate = LocalDate.now()): List<Trip> {
    // An album is made in the library, so there has to be one.
    if (app.prefs.org == null) return emptyList()
    return Trips.find(app.db.taken(Shot.days()), today.toEpochDay().toInt(), app.db.answered())
}

/** @param shots each photo of the wall by its key */
class Away(val trips: List<Trip>, private val shots: Map<String, Shot>) { fun shots(keys: List<String>) = keys.mapNotNull(shots::get) }

@Composable
fun away(app: App): Away? {
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val learned by Known.learned.collectAsStateWithLifecycle()
    val of = listOf(changed, learned, LocalDate.now())
    val a by produceState(app.worked["away"]?.takeIf { it.first == of }?.second as? Away, changed, learned) {
        if (value != null) delay(400)
        value = withContext(Dispatchers.IO) { journeys(app).let { t -> Away(t, if (t.isEmpty()) emptyMap() else shotsOf(app.db.wall()).associateBy { it.key }) } }.also { app.worked["away"] = of to it }
    }
    return a
}

/** "Munnar", or the countries, or nothing where nobody knows. */
fun whereOf(t: Trip): String? = t.town ?: t.countries.map { countryName(it) }.takeIf { it.isNotEmpty() }?.joinToString(", ")
private val Trip.id get() = "trip:$firstDay:$lastDay"
@Composable
private fun lengthOf(t: Trip): String {
    val days = t.lastDay - t.firstDay + 1
    return whereOf(t)?.let { pluralStringResource(R.plurals.days_in, days, days, it) } ?: pluralStringResource(R.plurals.days_away, days, days)
}

/** What was found, over one of its photos, and a question. */
@Composable
fun TripCard(shell: Shell, all: Away, t: Trip, modifier: Modifier = Modifier, open: (String) -> Unit) {
    val at = remember { Spot() }
    val cover = remember(all, t) { all.shots(t.photos).let { s -> s.firstOrNull { it.fav } ?: s.getOrNull(s.size / 2) } }
    Box(modifier.press(by = 0.98f) { shell.cover = at; open(t.id) }.spot(at).fillMaxWidth().height(200.dp).clip(RoundedCornerShape(COVER)).background(ink.pressed)) {
        Canvas(Modifier.fillMaxSize()) { cover?.let { shell.pictures.get(it, size.width.roundToInt()) }?.let { fill(it, Rect(Offset.Zero, size)) } }
        Plated(lengthOf(t), pluralStringResource(R.plurals.make_album_of, t.photos.size, number(t.photos.size)), Modifier.align(Alignment.BottomStart).padding(12.dp))
    }
}

/** All that wait for an answer. */
@Composable
fun TripsPage(shell: Shell, open: (String) -> Unit, back: () -> Unit) {
    val all = away(shell.app)
    Page(stringResource(R.string.trips), back) {
        if (all != null && all.trips.isEmpty()) Title(stringResource(R.string.no_trips), stringResource(R.string.trips_more))
        for (t in all?.trips.orEmpty()) TripCard(shell, all!!, t, Modifier.padding(horizontal = EDGE, vertical = 8.dp), open)
    }
}

/** One journey: what of it goes into the album, and what the album is called. */
@Composable
fun TripPage(shell: Shell, page: String, back: () -> Unit) {
    val app = shell.app
    val (first, last) = remember(page) { page.split(":").drop(1).map { it.toInt() } }
    val now = away(app)
    // The same one to the end, whatever comes in meanwhile.
    var kept by remember { mutableStateOf<Pair<Away, Trip>?>(null) }
    if (kept == null && now != null) kept = now.trips.find { it.firstDay == first && it.lastDay == last }?.let { now to it }
    val (all, t) = kept ?: return Page(stringResource(R.string.trips), back) { if (now != null) Title(stringResource(R.string.no_trips), stringResource(R.string.trips_more)) }
    val from = remember { LocalDate.ofEpochDay(first.toLong()) }
    var name by rememberSaveable { mutableStateOf(listOfNotNull(whereOf(t) ?: app.getString(R.string.trip), from.format(DateTimeFormatter.ofPattern("LLLL yyyy"))).joinToString(", ")) }
    /** Of the journey all are in it at first, and of those that may be of it none. */
    val turned = remember { mutableStateMapOf<String, Boolean>() }
    var close by remember { mutableStateOf<Shot?>(null) }
    val photos = remember(all) { all.shots(t.photos) }
    val maybe = remember(all) { all.shots(t.maybe) }
    fun goes(s: Shot, sure: Boolean) = turned[s.key] ?: sure
    val some = photos.filter { goes(it, true) } + maybe.filter { goes(it, false) }
    val later = some.count { (it.of as? Tile)?.assetId == null }
    BackHandler(close != null) { close = null }

    fun answer(on: Boolean) = app.scope.launchIO { app.db.answer(first, last, on) }
    fun make() {
        val called = name.trim()
        val tiles = some.mapNotNull { it.of as? Tile }
        app.scope.launch {
            withContext(Dispatchers.IO) { app.db.makeAlbum(called, tiles); app.db.answer(first, last, true) }
            Changes.soon(app)
        }
        app.say(Say(app.getString(R.string.album_made, called)))
        back()
    }

    val edge = edges()
    Box(Modifier.fillMaxSize().background(ink.page)) {
        LazyVerticalGrid(
            GridCells.Adaptive(104.dp), Modifier.fillMaxSize().testTag("trip").then(if (close != null) Modifier.clearAndSetSemantics { } else Modifier),
            contentPadding = PaddingValues(start = EDGE + edge.start, end = EDGE + edge.end, top = edge.top + 6.dp, bottom = edge.bottom + 24.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            wide("name") {
                Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Round(Marks.Chev, stringResource(R.string.back)) { back() }
                    Heading(lengthOf(t), size = 24)
                }
            }
            wide("ask") {
                Column(Modifier.padding(bottom = 14.dp)) {
                    OutlinedTextField(name, { name = it.take(500) }, Modifier.fillMaxWidth().padding(bottom = 12.dp), label = { Text(stringResource(R.string.name)) }, singleLine = true)
                    Main(pluralStringResource(R.plurals.make_album_with, some.size, number(some.size)), on = some.isNotEmpty() && name.isNotBlank()) { make() }
                    Second(stringResource(R.string.not_this_trip)) { answer(true); app.say(Say(app.getString(R.string.trip_left)) { answer(false) }); back() }
                    if (later > 0) Words(pluralStringResource(R.plurals.join_later, later, number(later)), faces.text(14.sp).copy(color = ink.soft))
                }
            }
            items(photos, { it.key }) { s -> Square(shell, s, goes(s, true), Modifier.fillMaxWidth().aspectRatio(1f), { close = s }) { turned[s.key] = !goes(s, true) } }
            if (maybe.isNotEmpty()) {
                wide("maybe") { Column(Modifier.padding(top = 18.dp, bottom = 6.dp)) { Part(stringResource(R.string.maybe)); Words(stringResource(R.string.maybe_more), faces.text(14.sp).copy(color = ink.soft)) } }
                items(maybe, { it.key }) { s -> Square(shell, s, goes(s, false), Modifier.fillMaxWidth().aspectRatio(1f), { close = s }) { turned[s.key] = !goes(s, false) } }
            }
        }
        close?.let { s -> Closer(shell, s) { close = null } }
    }
}
