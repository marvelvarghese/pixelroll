package app.pixelroll.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Memory
import app.pixelroll.android.wall.PageState
import app.pixelroll.android.wall.Plated
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.Span
import app.pixelroll.android.wall.Spot
import app.pixelroll.android.wall.Tidy
import app.pixelroll.android.wall.TidyWords
import app.pixelroll.android.wall.fill
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import app.pixelroll.android.wall.spot
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What the phone finds by itself among its photos: this day in earlier years, and a month to tidy up. */
class Found(val years: List<Shot>, val month: List<Shot>)

/** A few of each year, the last year first. */
fun onThisDay(all: List<Shot>, today: LocalDate): List<Shot> =
    all.filter { val d = LocalDate.ofEpochDay(it.day.toLong()); d.year < today.year && d.monthValue == today.monthValue && d.dayOfMonth == today.dayOfMonth }
        .groupBy { LocalDate.ofEpochDay(it.day.toLong()).year }.toSortedMap(reverseOrder()).values.flatMap { it.take(4) }.take(12)

/** The newest month with something nobody has looked through yet, thirty of it at a time. A favourite is not asked about. */
fun toTidy(all: List<Shot>, done: Set<String>): List<Shot> {
    val left = all.asSequence().filter { !it.fav && it.key !in done }
    fun month(s: Shot) = LocalDate.ofEpochDay(s.day.toLong()).let { it.year * 12 + it.monthValue }
    val first = left.firstOrNull()?.let(::month) ?: return emptyList()
    return left.takeWhile { month(it) == first }.take(30).toList()
}

@Composable
fun found(app: App): Found? {
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val of = listOf(changed, LocalDate.now(), app.prefs.tidied)
    val f by produceState(app.worked["found"]?.takeIf { it.first == of }?.second as? Found, changed) {
        value = withContext(Dispatchers.IO) { shotsOf(app.db.wall()).let { Found(onThisDay(it, LocalDate.now()), toTidy(it, app.prefs.tidied)) } }.also { app.worked["found"] = of to it }
    }
    return f
}

/** This day, over one of its photos. */
@Composable
fun OnThisDay(shell: Shell, years: List<Shot>, open: () -> Unit) {
    val at = remember { Spot() }
    val n = years.distinctBy { LocalDate.ofEpochDay(it.day.toLong()).year }.size
    val day = remember { LocalDate.now().format(DateTimeFormatter.ofPattern("d MMMM")) }
    Box(Modifier.press(by = 0.98f) { shell.cover = at; open() }.spot(at).fillMaxWidth().height(200.dp).clip(RoundedCornerShape(COVER)).background(ink.pressed)) {
        Canvas(Modifier.fillMaxSize()) { shell.pictures.get(years[0], size.width.roundToInt())?.let { fill(it, Rect(Offset.Zero, size)) } }
        Plated(stringResource(R.string.on_this_day), pluralStringResource(R.plurals.years_of, n, day, n), Modifier.align(Alignment.BottomStart).padding(12.dp))
    }
}

@Composable
fun MemoryPage(shell: Shell, page: PageState, back: () -> Unit) {
    val all = found(shell.app)?.years ?: return
    // What was deleted meanwhile leaves nothing to show.
    if (all.isEmpty()) { LaunchedEffect(Unit) { back() }; return }
    val here = remember { all }
    val title = stringResource(R.string.on_this_day)
    Memory(here, shell.pictures, page, edges().top, { s -> title to shell.words.name(s.day, Span.DAY) }, shell.words::spoken, stringResource(R.string.close), back)
}

@Composable
fun TidyPage(shell: Shell, back: () -> Unit) {
    val app = shell.app
    val now = found(app)?.month ?: return
    // The same ones to the end, whatever comes in meanwhile.
    val all = remember { now }
    fun through() { app.prefs.tidied += all.map { it.key }; back() }
    val acting = rememberActing(app) { through() }
    val likes = rememberActing(app) { }
    val r = app.resources
    val words = TidyWords(
        all.firstOrNull()?.let { shell.words.name(it.day, Span.MONTH) } ?: stringResource(R.string.tidy_up), stringResource(R.string.back), stringResource(R.string.delete), stringResource(R.string.keep), stringResource(R.string.favourite),
        { app.getString(R.string.left, it) }, { r.getQuantityString(R.plurals.to_delete, it, it) }, stringResource(R.string.all_kept), { r.getQuantityString(R.plurals.kept, it, it) },
        { r.getQuantityString(R.plurals.delete_them, it, it) }, stringResource(R.string.done),
    )
    Tidy(all, shell.pictures, words, shell.words::spoken, edges().top + 6.dp, edges().bottom, back, { s -> (s.of as? Tile)?.let { likes.like(it, true) } }, { out -> acting.start(Act.TRASH, out.mapNotNull { it.of as? Tile }) }, ::through)
}
