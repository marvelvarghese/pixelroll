package app.pixelroll.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Tile
import coil3.compose.AsyncImage
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val PLATE = Color(0xFF041012)

@Composable
fun WallPage(app: App, photo: (String) -> Unit, open: (String) -> Unit) {
    val changed by app.db.changes.collectAsStateWithLifecycle()
    var columns by rememberSaveable { mutableIntStateOf(4) }
    val rows by produceState<Rows?>(null, changed, columns) {
        // Many changes in a row, as while the library is read the first time, are one.
        if (value != null && value?.columns == columns) delay(400)
        value = withContext(Dispatchers.Default) { Rows(value?.takeIf { it.columns != columns }?.tiles ?: app.db.wall(), columns) }
    }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }) {
        Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(start = EDGE, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.photos), Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            Me(app) { open("settings") }
        }
        val r = rows ?: return@Column
        if (r.size == 0) return@Column Nothing(app, open)
        Box(
            Modifier.fillMaxSize().pointerInput(Unit) {
                // Two fingers change the size of the photos; one scrolls as ever.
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
                                val at = r.start(list.firstVisibleItemIndex.coerceAtMost(r.size - 1))
                                columns = next
                                zoom = 1f
                                scope.launch { list.scrollToItem(Rows(r.tiles, next).rowOf(at)) }
                            }
                        }
                    } while (e.changes.any { it.pressed })
                }
            },
        ) {
            LazyColumn(Modifier.fillMaxSize().testTag("wall"), list, verticalArrangement = Arrangement.spacedBy(WALL)) {
                items(r.size, contentType = { r.isDay(it) }) { n -> if (r.isDay(n)) Day(r.day(n)) else Photos(app, r, n, photo) }
            }
            if (r.months.size > 1) Scrubber(r, list)
        }
    }
}

@Composable
private fun Day(day: LocalDate) {
    val today = remember { LocalDate.now() }
    val words = when (day) {
        today -> stringResource(R.string.today)
        today.minusDays(1) -> stringResource(R.string.yesterday)
        else -> remember(day) { day.format(DateTimeFormatter.ofPattern(if (day.year == today.year) "EEE d MMMM" else "EEE d MMMM yyyy")) }
    }
    Text(words, Modifier.padding(start = EDGE, top = 12.dp, bottom = 5.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun Photos(app: App, r: Rows, n: Int, photo: (String) -> Unit) = Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(WALL)) {
    val from = r.start(n)
    val to = r.end(n)
    for (i in from until to) One(app, r.tiles[i], Modifier.weight(1f), r.columns < 7) { photo(r.tiles[i].key) }
    repeat(r.columns - (to - from)) { Spacer(Modifier.weight(1f)) }
}

/** The picture for a small place in the wall: the phone's own when it is only there. */
fun small(app: App, t: Tile): Any = t.assetId?.let { app.api.file(app.prefs.org!!, it, "thumbnail") } ?: LocalThumb(t.localId, t.video)

@Composable
private fun One(app: App, t: Tile, modifier: Modifier, words: Boolean, open: () -> Unit) {
    val said = stringResource(if (t.video) R.string.video_on else R.string.photo_on, remember(t) { Instant.ofEpochMilli(t.takenAt).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) })
    val only = if (t.assetId == null) ", " + stringResource(R.string.only_on_phone) else ""
    Box(modifier.aspectRatio(1f).background(MaterialTheme.colorScheme.surfaceVariant).clickable(onClick = open).semantics(mergeDescendants = true) { contentDescription = said + only }) {
        AsyncImage(remember(t) { small(app, t) }, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        if (words && t.video) Text(length(t.durationMs), Modifier.align(Alignment.BottomEnd).padding(5.dp).clip(CircleShape).background(PLATE).padding(horizontal = 7.dp), Color.White, style = MaterialTheme.typography.labelSmall)
        if (words && t.assetId == null) Box(Modifier.align(Alignment.BottomStart).padding(5.dp).size(20.dp).clip(CircleShape).background(PLATE), Alignment.Center) { Sign(Icons.Up, null, 13.dp, Color.White) }
    }
}

fun length(ms: Long): String { val s = ms / 1000; return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60) }

/** The account: a ring round it while something is being sent. */
@Composable
private fun Me(app: App, open: () -> Unit) {
    val sending by Backup.sending.collectAsStateWithLifecycle()
    val words = stringResource(R.string.settings)
    Box(Modifier.size(48.dp).clip(CircleShape).clickable(onClick = open).semantics { contentDescription = words }, Alignment.Center) {
        if (sending != null) Box(Modifier.size(42.dp).background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) { Box(Modifier.size(38.dp).background(MaterialTheme.colorScheme.background, CircleShape)) }
        Letter(app, 34)
    }
}

@Composable
fun Letter(app: App, size: Int) = Box(Modifier.size(size.dp).background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) {
    Text((app.prefs.name ?: app.prefs.email ?: "?").take(1).uppercase(), color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelLarge)
}

@Composable
private fun Nothing(app: App, open: (String) -> Unit) {
    Title(stringResource(R.string.no_photos))
    if (!app.prefs.hasStorage) Line(stringResource(R.string.add_storage), stringResource(R.string.stand_no_storage_more), Icons.Storage, onClick = { open("r2") })
    else if (!app.prefs.backup) Line(stringResource(R.string.back_up_phone), null, Icons.Up, onClick = { open("backup") })
}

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
