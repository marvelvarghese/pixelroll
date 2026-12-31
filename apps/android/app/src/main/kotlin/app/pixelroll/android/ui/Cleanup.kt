package app.pixelroll.android.ui

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Looking
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.BigButton
import app.pixelroll.android.wall.Big
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.Heading
import app.pixelroll.android.wall.Ink
import app.pixelroll.android.wall.Mark
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Part
import app.pixelroll.android.wall.Round
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.Words
import app.pixelroll.android.wall.faces
import app.pixelroll.android.wall.fill
import app.pixelroll.android.wall.fitIn
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import app.pixelroll.engine.Several
import app.pixelroll.engine.Tidying
import app.pixelroll.engine.Untidy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Its page, also for a notification that leads there. */
const val CLEANUP = "cleanup"
const val OPENS = "opens"

object Cleaning {
    /** Before Android 11 no app can put a file into the phone's trash, and without a way back nothing is offered. */
    val POSSIBLE: Boolean get() = Build.VERSION.SDK_INT >= 30
    /** So many go at a time: Android asks once for all of them, and takes no more than 2,000. */
    const val AT_ONCE = 1000
    /** What can go, as far as it is known by now; null where it is not offered. Not on the main thread. */
    fun find(app: App, now: Long = System.currentTimeMillis()): Untidy? = if (POSSIBLE) Tidying.find(app.db.loose(), now) else null
}

/** What is offered, and the file of each. */
private class Offer(val all: Untidy, val files: Map<String, Local>, val shots: Map<String, Shot>)

private fun offer(app: App): Offer {
    val all = Cleaning.find(app) ?: Untidy()
    val files = (all.offered + (all.copies + all.alike).map { it.best }).mapNotNull { k -> app.db.local(k.drop(1).toLong())?.let { k to it } }.toMap()
    // By the file and not by the photo: two files can be the same photo of the library.
    return Offer(all, files, shotsOf(files.values.map { Tile(null, it.id, it.video, it.takenAt, it.durationMs, false, ratio = if (it.width > 0 && it.height > 0) it.width.toFloat() / it.height else 1f) }).associateBy { it.key })
}

/**
 * Everything that can go, in one list: exact copies, near copies, blurry photos and old
 * screenshots. Only of exact copies is anything ticked beforehand, and nothing goes without a press.
 */
@Composable
fun CleanupPage(shell: Shell, back: () -> Unit) {
    val app = shell.app
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val left by Looking.left.collectAsStateWithLifecycle()
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    // While this page is open it looks through what was not looked through yet.
    LaunchedEffect(Unit) { Looking.run(app) }
    // Every few hundred that were looked at, and not at each.
    val offer by produceState<Offer?>(null, changed, left?.let { it / 200 }) { if (value != null) delay(200); value = withContext(Dispatchers.IO) { offer(app) } }
    /** What somebody ticked or did not want ticked; of the rest the exact copies are. */
    val chosen = remember { mutableStateMapOf<String, Boolean>() }
    var close by remember { mutableStateOf<Shot?>(null) }
    val acting = rememberActing(app) { chosen.clear() }
    val now = offer
    val all = now?.all ?: Untidy()
    val same = remember(now) { all.copies.flatMapTo(HashSet()) { it.others } }
    fun picked(key: String) = chosen[key] ?: (key in same)
    val going = all.offered.filter(::picked)
    fun turn(keys: List<String>, on: Boolean) { for (k in keys) chosen[k] = on }
    /** @param best kept along with the others: otherwise it would be the one too many from then on */
    fun stay(keys: List<String>, best: String? = null) {
        val files = keys.mapNotNull { now?.files?.get(it)?.id }
        app.scope.launchIO { app.db.stays(files + listOfNotNull(best?.let { now?.files?.get(it)?.id }), true) }
        turn(keys, false)
        app.say(Say(app.resources.getQuantityString(R.plurals.they_stay, keys.size, keys.size)) { app.scope.launchIO { app.db.stays(files, false) } })
    }
    BackHandler(close != null) { close = null }

    val edge = edges()
    Box(Modifier.fillMaxSize().background(ink.page)) {
        LazyVerticalGrid(
            GridCells.Adaptive(104.dp), Modifier.fillMaxSize().testTag("cleanup").then(if (close != null) Modifier.clearAndSetSemantics { } else Modifier),
            contentPadding = PaddingValues(start = EDGE + edge.start, end = EDGE + edge.end, top = edge.top + 6.dp, bottom = edge.bottom + 110.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            wide("name") {
                Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Round(Marks.Chev, stringResource(R.string.back)) { back() }
                    Heading(stringResource(R.string.cleanup), size = 24)
                }
            }
            if (now != null) wide("sum") {
                Column(Modifier.padding(bottom = 12.dp)) {
                    if (all.count > 0) Heading(pluralStringResource(R.plurals.look_through, all.count, number(all.count)), size = 26)
                    else if (left == null) Heading(stringResource(R.string.all_clean), size = 26)
                    Words(stringResource(if (all.count > 0) R.string.cleanup_more else R.string.cleanup_none), faces.text(15.sp).copy(color = ink.soft), Modifier.padding(top = 6.dp))
                    left?.let { n -> if (n > 0) Words(stringResource(R.string.looking, number(n)), faces.text(15.sp, 600).copy(color = ink.words), Modifier.padding(top = 10.dp)) }
                }
            }
            fun square(key: String) = now?.shots?.get(key)
            fun several(kind: String, words: Int, more: Int, groups: List<Several>) {
                if (groups.isEmpty()) return
                val others = groups.flatMap { it.others }
                wide(kind) { Kind(stringResource(words), stringResource(more), others.size, others.all(::picked)) { turn(others, it) } }
                items(groups, { "$kind:${it.best}" }, { GridItemSpan(maxLineSpan) }) { g ->
                    Column(Modifier.padding(bottom = 10.dp)) {
                        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), Arrangement.spacedBy(4.dp)) {
                            square(g.best)?.let { s -> Square(shell, s, null, Modifier.size(112.dp), { close = s }) { close = s } }
                            for (k in g.others) square(k)?.let { s -> Square(shell, s, picked(k), Modifier.size(112.dp), { close = s }) { turn(listOf(k), !picked(k)) } }
                        }
                        Small(stringResource(R.string.keep_these)) { stay(g.others, g.best) }
                    }
                }
            }
            fun single(kind: String, words: Int, more: Int, keys: List<String>) {
                if (keys.isEmpty()) return
                wide(kind) { Kind(stringResource(words), stringResource(more), keys.size, keys.all(::picked)) { turn(keys, it) } }
                items(keys, { "$kind:$it" }) { k -> square(k)?.let { s -> Square(shell, s, picked(k), Modifier.fillMaxWidth().aspectRatio(1f), { close = s }) { turn(listOf(k), !picked(k)) } } }
                // Those that are not ticked were looked at, and stay.
                val rest = keys.filterNot(::picked)
                if (rest.isNotEmpty()) wide("$kind:keep") { Small(pluralStringResource(if (rest.size == keys.size) R.plurals.keep_all else R.plurals.keep_rest, rest.size, number(rest.size))) { stay(rest) } }
            }
            several("copies", R.string.exact_copies, R.string.exact_copies_more, all.copies)
            several("alike", R.string.near_copies, R.string.near_copies_more, all.alike)
            single("blurry", R.string.blurry, R.string.blurry_more, all.blurry)
            single("screens", R.string.old_screenshots, R.string.old_screenshots_more, all.screenshots)
            if (prefs >= 0) wide("nudge") { Box(Modifier.padding(top = 18.dp)) { Choice(stringResource(R.string.nudges), app.prefs.nudges, stringResource(R.string.nudges_more)) { app.prefs.nudges = it } } }
        }
        if (going.isNotEmpty() && close == null) Box(Modifier.align(Alignment.BottomCenter).padding(start = EDGE + edge.start, end = EDGE + edge.end, bottom = edge.bottom + 8.dp)) {
            val some = going.take(Cleaning.AT_ONCE)
            BigButton(pluralStringResource(R.plurals.delete_them, some.size, some.size), kind = Big.BAD, on = !acting.busy) { shell.feel(Feel.DELETE); acting.clear(some.mapNotNull { now?.files?.get(it) }) }
        }
        close?.let { s -> Closer(shell, s) { close = null } }
    }
}

internal fun LazyGridScope.wide(key: String, it: @Composable () -> Unit) = item(key, { GridItemSpan(maxLineSpan) }) { it() }

/** One kind of what can go, what is meant by it, and all of it at once. */
@Composable
private fun Kind(name: String, more: String, n: Int, all: Boolean, turn: (Boolean) -> Unit) = Column(Modifier.fillMaxWidth().padding(top = 18.dp, bottom = 6.dp)) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Part("$name  ${number(n)}", Modifier.weight(1f))
        Small(stringResource(if (all) R.string.pick_none else R.string.pick_all)) { turn(!all) }
    }
    Words(more, faces.text(14.sp).copy(color = ink.soft))
}

@Composable
internal fun Small(words: String, act: () -> Unit) = Box(Modifier.press(act = act).padding(horizontal = 6.dp, vertical = 13.dp)) { Words(words, faces.text(15.sp, 650).copy(color = ink.brand), lines = 1) }

/** @param picked whether it is ticked; null: it stays, and there is nothing to tick */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun Square(shell: Shell, s: Shot, picked: Boolean?, modifier: Modifier, closer: () -> Unit, act: () -> Unit) {
    val spoken = shell.words.spoken(s)
    val stays = stringResource(R.string.stays)
    val c = ink
    Box(
        modifier.clip(RoundedCornerShape(10.dp)).background(c.pressed)
            .semantics { contentDescription = if (picked == null) "$spoken, $stays" else spoken; if (picked != null) { toggleableState = ToggleableState(picked); role = Role.Checkbox } }
            .combinedClickable(onLongClickLabel = stringResource(R.string.closer), onLongClick = { shell.feel(Feel.HOLD); closer() }) { if (picked != null) shell.feel(Feel.PICK); act() },
    ) {
        Canvas(Modifier.fillMaxSize()) {
            shell.pictures.get(s, size.width.toInt())?.let { fill(it, Rect(Offset.Zero, size)) }
            if (picked == true) drawRect(Color.Black, alpha = 0.35f)
        }
        if (picked == null) Box(Modifier.align(Alignment.BottomStart).padding(6.dp).background(Ink.Plate, CircleShape).padding(horizontal = 9.dp, vertical = 3.dp)) { Words(stays, faces.text(13.sp, 650).copy(color = Color.White), lines = 1) }
        else Box(Modifier.align(Alignment.BottomEnd).padding(6.dp).size(26.dp).background(if (picked) c.brand else Ink.Plate.copy(alpha = 0.55f), CircleShape), Alignment.Center) { if (picked) Mark(Marks.Check, size = 18.dp, tint = c.onBrand) }
    }
}

/** The whole photo, to see whether it is worth keeping. */
@Composable
internal fun Closer(shell: Shell, s: Shot, close: () -> Unit) {
    val spoken = shell.words.spoken(s)
    Box(Modifier.fillMaxSize().background(Color.Black).press(stringResource(R.string.close), by = 1f, act = close)) {
        Canvas(Modifier.fillMaxSize().semantics { contentDescription = spoken }) {
            val f = fitIn(s.ratio, Size(size.width, size.height * 0.86f))
            shell.pictures.get(s, maxOf(f.width, f.height).toInt())?.let { fill(it, Rect(Offset((size.width - f.width) / 2, (size.height - f.height) / 2), f)) }
        }
    }
}
