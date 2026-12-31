package app.pixelroll.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Tile
import app.pixelroll.engine.Chosen
import coil3.compose.AsyncImage
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val PLATE = Color(0xFF041012)

/** Photos by day. Two fingers change their size; one that is held picks, and drawn on picks more. */
@Composable
fun Grid(app: App, tiles: List<Tile>, chosen: Chosen, picking: Boolean, choose: (Chosen) -> Unit, photo: (String) -> Unit) {
    var columns by rememberSaveable { mutableIntStateOf(4) }
    val rows by produceState<Rows?>(null, tiles, columns) { value = withContext(Dispatchers.Default) { Rows(tiles, columns) } }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    // Under a finger the wall stands still. What arrived meanwhile is there when it is lifted.
    var still by remember { mutableStateOf<Rows?>(null) }
    val r = still ?: rows ?: return
    val now by rememberUpdatedState(chosen)
    val key = { i: Int -> r.tiles[i].key }
    /** The photo under a finger; on a day's name, the day's first. */
    fun at(p: Offset, width: Int): Int? {
        val info = list.layoutInfo.visibleItemsInfo
        val row = (info.firstOrNull { p.y < it.offset + it.size } ?: info.lastOrNull())?.index?.takeIf { it < r.size } ?: return null
        return if (r.isDay(row)) r.start(row) else (r.start(row) + (p.x / width * r.columns).toInt().coerceIn(0, r.columns - 1)).coerceAtMost(r.end(row) - 1)
    }
    var finger by remember { mutableStateOf<Offset?>(null) }
    var pull by remember { mutableFloatStateOf(0f) }
    var wide by remember { mutableIntStateOf(1) }
    // Near an edge the wall goes on by itself, and what comes under the finger is picked.
    LaunchedEffect(pull != 0f, r) {
        while (pull != 0f) {
            withFrameNanos { }
            list.scrollBy(pull)
            finger?.let { at(it, wide) }?.let { choose(now.drag(it, key)) }
        }
    }
    Box(
        Modifier.fillMaxSize().pointerInput(r) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                var zoom = 1f
                do {
                    val e = awaitPointerEvent(PointerEventPass.Initial)
                    if (e.changes.count { it.pressed } > 1) {
                        zoom *= e.calculateZoom()
                        e.changes.forEach { it.consume() }
                        val next = when { zoom > 1.35f -> when (columns) { 7 -> 4; 4 -> 3; else -> 2 }; zoom < 0.74f -> when (columns) { 2 -> 3; 3 -> 4; else -> 7 }; else -> columns }
                        if (next != columns) {
                            val first = r.start(list.firstVisibleItemIndex.coerceAtMost(r.size - 1))
                            columns = next
                            zoom = 1f
                            scope.launch { list.scrollToItem(Rows(r.tiles, next).rowOf(first)) }
                        }
                    }
                } while (e.changes.any { it.pressed })
            }
        },
    ) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("wall").pointerInput(r) {
                val edge = 72.dp.toPx()
                awaitEachGesture {
                    still = null
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    still = r
                    // Moved, let go or joined by a second finger: not held.
                    val other = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                        while (true) {
                            val e = awaitPointerEvent(PointerEventPass.Initial)
                            if (e.changes.size > 1 || e.changes.any { !it.pressed || (it.position - down.position).getDistance() > viewConfiguration.touchSlop }) break
                        }
                    }
                    val first = if (other == null) at(down.position, size.width) else null
                    if (first == null) { still = null; return@awaitEachGesture }
                    wide = size.width
                    choose(now.hold(first, key))
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    do {
                        // Seen here before the photos and the scrolling see it, and kept from them.
                        val e = awaitPointerEvent(PointerEventPass.Initial)
                        val c = e.changes.first()
                        e.changes.forEach { it.consume() }
                        if ((c.position - down.position).getDistance() > viewConfiguration.touchSlop || finger != null) {
                            finger = c.position
                            pull = when { c.position.y < edge -> (c.position.y - edge) / 6; c.position.y > size.height - edge -> (c.position.y - size.height + edge) / 6; else -> 0f }
                            at(c.position, size.width)?.let { choose(now.drag(it, key)) }
                        }
                    } while (e.changes.any { it.pressed })
                    finger = null
                    pull = 0f
                    still = null
                }
            },
            list, verticalArrangement = Arrangement.spacedBy(WALL),
        ) {
            items(r.size, contentType = { r.isDay(it) }) { n ->
                if (r.isDay(n)) Day(r, n, chosen, picking, choose) else Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(WALL)) {
                    val from = r.start(n)
                    val to = r.end(n)
                    for (i in from until to) {
                        val t = r.tiles[i]
                        One(app, t, Modifier.weight(1f), r.columns < 7, if (picking) t.key in chosen else null, { choose(chosen.toggle(t.key)) }) { photo(t.key) }
                    }
                    repeat(r.columns - (to - from)) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
        if (r.months.size > 1) Scrubber(r, list)
    }
}

@Composable
private fun Day(r: Rows, row: Int, chosen: Chosen, picking: Boolean, choose: (Chosen) -> Unit) {
    val day = r.day(row)
    val today = remember { LocalDate.now() }
    val words = when (day) {
        today -> stringResource(R.string.today)
        today.minusDays(1) -> stringResource(R.string.yesterday)
        else -> remember(day) { day.format(DateTimeFormatter.ofPattern(if (day.year == today.year) "EEE d MMMM" else "EEE d MMMM yyyy")) }
    }
    if (!picking) return Text(words, Modifier.padding(start = EDGE, top = 12.dp, bottom = 5.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    // While picking, a day's name picks the day.
    val keys = remember(r, row) { r.ofDay(row).mapTo(HashSet()) { r.tiles[it].key } }
    val all = chosen.keys.containsAll(keys)
    Row(
        Modifier.fillMaxWidth().clickable { choose(Chosen(if (all) chosen.keys - keys else chosen.keys + keys)) }.semantics { selected = all }.heightIn(min = 48.dp).padding(start = EDGE, end = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(words, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Tick(all, MaterialTheme.colorScheme.outline)
    }
}

/** The picture for a small place in the wall: the phone's own when it is only there. */
fun small(app: App, t: Tile): Any = t.assetId?.let { app.api.file(app.prefs.org!!, it, "thumbnail") } ?: LocalThumb(t.localId, t.video)

/** @param picked null when nothing is being picked. */
@Composable
private fun One(app: App, t: Tile, modifier: Modifier, words: Boolean, picked: Boolean?, pick: () -> Unit, open: () -> Unit) {
    val said = stringResource(if (t.video) R.string.video_on else if (t.motion) R.string.live_on else R.string.photo_on, remember(t) { Instant.ofEpochMilli(t.takenAt).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) })
    val stacked = if (t.stack > 1) ", " + pluralStringResource(R.plurals.in_a_stack, t.stack, t.stack) else ""
    val only = if (t.assetId == null) ", " + stringResource(R.string.only_on_phone) else ""
    val select = stringResource(R.string.select)
    Box(
        modifier.aspectRatio(1f).background(MaterialTheme.colorScheme.surfaceVariant).clickable(onClick = if (picked == null) open else pick).semantics(mergeDescendants = true) {
            contentDescription = said + stacked + only
            if (picked != null) selected = picked
            onLongClick(select) { pick(); true }
        },
    ) {
        AsyncImage(remember(t) { small(app, t) }, null, Modifier.fillMaxSize().padding(if (picked == true) 12.dp else 0.dp), contentScale = ContentScale.Crop)
        if (words && t.video && t.durationMs <= 0) Box(Modifier.align(Alignment.BottomEnd).padding(5.dp).size(20.dp).clip(CircleShape).background(PLATE), Alignment.Center) { Sign(Icons.Play, null, 13.dp, Color.White) }
        else if (words && t.video) Text(length(t.durationMs), Modifier.align(Alignment.BottomEnd).padding(5.dp).clip(CircleShape).background(PLATE).padding(horizontal = 7.dp), Color.White, style = MaterialTheme.typography.labelSmall)
        if (words && t.assetId == null) Box(Modifier.align(Alignment.BottomStart).padding(5.dp).size(20.dp).clip(CircleShape).background(PLATE), Alignment.Center) { Sign(Icons.Up, null, 13.dp, Color.White) }
        if (words && (t.stack > 1 || t.motion)) Row(Modifier.align(Alignment.TopEnd).padding(5.dp).clip(CircleShape).background(PLATE).padding(horizontal = 5.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
            if (t.motion) Sign(Icons.Moving, null, 14.dp, Color.White)
            if (t.stack > 1) { Sign(Icons.Stack, null, 14.dp, Color.White); Text(number(t.stack), Modifier.padding(start = 3.dp), Color.White, style = MaterialTheme.typography.labelSmall) }
        }
        if (picked != null) Box(Modifier.padding(5.dp)) { Tick(picked, Color.White) }
    }
}

@Composable
private fun Tick(on: Boolean, line: Color) {
    if (on) Box(Modifier.size(24.dp).background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) { Sign(Icons.Check, null, 16.dp, MaterialTheme.colorScheme.onPrimary) }
    else Box(Modifier.size(24.dp).background(PLATE.copy(alpha = 0.25f), CircleShape).border(2.dp, line, CircleShape))
}

fun length(ms: Long): String { val s = ms / 1000; return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60) }

/** On the right edge: dragged, it goes through the years and says the month. */
@Composable
private fun Scrubber(r: Rows, list: LazyListState) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val tall = with(density) { (maxHeight - 48.dp).toPx() }
    var held by remember { mutableStateOf(false) }
    var y by remember { mutableFloatStateOf(0f) }
    val at by remember(r) { derivedStateOf { if (r.size <= 1) 0f else list.firstVisibleItemIndex.toFloat() / (r.size - 1) } }
    val moving by remember { derivedStateOf { list.isScrollInProgress } }
    val words = stringResource(R.string.scroll_to)
    if (!held && !moving) return@BoxWithConstraints
    val place = if (held) y else at * tall
    val row = ((place / tall).coerceIn(0f, 1f) * (r.size - 1)).toInt()
    val month = r.months[r.months.binarySearch { it.first.compareTo(row) }.let { if (it >= 0) it else maxOf(0, -it - 2) }].second
    Row(
        Modifier.align(Alignment.TopEnd).offset { IntOffset(0, place.toInt()) }.pointerInput(r) {
            detectVerticalDragGestures(onDragStart = { held = true; y = at * tall }, onDragEnd = { held = false }, onDragCancel = { held = false }) { c, by ->
                c.consume()
                y = (y + by).coerceIn(0f, tall)
                scope.launch { list.scrollToItem(((y / tall) * (r.size - 1)).toInt()) }
            }
        }.heightIn(min = 48.dp).semantics { contentDescription = words },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            remember(month) { Instant.ofEpochMilli(month).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("MMM yyyy")) },
            Modifier.clip(RoundedCornerShape(topStart = 24.dp, bottomStart = 24.dp)).background(MaterialTheme.colorScheme.primary).padding(horizontal = 16.dp, vertical = 9.dp),
            MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelMedium,
        )
    }
}
