package app.pixelroll.android.ui

import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key as apart
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.tileOf
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Safety
import coil3.compose.AsyncImage
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun Viewer(app: App, from: String, key: String, back: () -> Unit) = CompositionLocalProvider(LocalContentColor provides Color.White) {
    // The photos as they were when this was opened: what arrives meanwhile does not move what one looks at.
    val listed = remember(from) { app.lists[from] }
    val wall by produceState<List<Tile>?>(null) { value = listed?.assets?.map(::tileOf) ?: withContext(Dispatchers.IO) { if (from == "out") app.db.out(app.prefs.folders) else app.db.wall() } }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        val all = wall ?: return@Box
        // While it was open a photo on the phone may have come into the library too.
        val first = remember(all) { all.indexOfFirst { it.key == key }.takeIf { it >= 0 } ?: key.removePrefix("l").toLongOrNull()?.let { app.db.local(it)?.assetId }?.let { id -> all.indexOfFirst { it.key == id } } ?: -1 }
        if (first < 0) return@Box Top(null, back)
        val pager = rememberPagerState(first) { all.size }
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val changed by app.db.changes.collectAsStateWithLifecycle()
        var large by remember { mutableStateOf(false) }
        // Another of the stack in this place: which place, and which photo.
        var other by remember { mutableStateOf<Pair<String, Tile>?>(null) }
        fun shown(n: Int) = other?.takeIf { it.first == all[n].key }?.second ?: all[n]
        val t = shown(pager.currentPage)
        var moving by remember(t.key) { mutableStateOf(false) }
        var about by remember { mutableStateOf(false) }
        HorizontalPager(pager, Modifier.fillMaxSize(), userScrollEnabled = !large, key = { all[it].key }) { n ->
            shown(n).let { x -> apart(x.key) { One(app, x, n == pager.currentPage, moving && x === t, { moving = false }) { large = it } } }
        }
        val stack by produceState(emptyList<Asset>(), t.assetId, changed) { value = withContext(Dispatchers.IO) { t.assetId?.takeIf { from != "trash" }?.let(app.db::stack).orEmpty() } }
        val asset by produceState(remember(t) { null as Asset? }, t, changed, listed?.assets) { value = listed?.assets?.find { it.id == t.assetId } ?: withContext(Dispatchers.IO) { t.assetId?.let(app.db::asset) } }
        val here by produceState(false, t) { value = withContext(Dispatchers.IO) { t.assetId == null || app.db.localOf(t.assetId) != null } }
        var liked by remember(asset) { mutableStateOf(asset?.favourite == true) }
        val acts = actsOf(from, mayAdd = false)
        // What takes a photo out of here takes the viewer back to where it was opened.
        var leaves by remember { mutableStateOf(false) }
        val acting = rememberActing(app, listed, null) { if (leaves) back() }
        fun act(a: Act) { leaves = a !in listOf(Act.SHARE, Act.ALBUM, Act.UNSTACK, Act.LEAD); acting.start(a, listOf(t)) }
        var wrong by remember(t) { mutableStateOf(false) }
        Top(t, back, asset?.takenAt) {
            if (t.motion) IconButton({ moving = !moving }) { Sign(if (moving) Icons.Close else Icons.Moving, stringResource(if (moving) R.string.stop else R.string.play_live)) }
            IconButton({ about = true }) { Sign(Icons.About, stringResource(R.string.details)) }
        }
        if (about) About(app, t, asset, { listed?.now(it) }) { about = false }
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x99000000)).navigationBarsPadding()) {
            if (stack.size > 1) InStack(app, stack, t.key) { other = all[pager.currentPage].key to tileOf(it) }
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                val a = asset
                Row(Modifier.weight(1f).padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Sign(if (Safety.isSafe(a)) Icons.Safe else Icons.Phone, null, 20.dp)
                    Text(
                        when {
                            wrong -> stringResource(R.string.went_wrong)
                            a == null -> stringResource(R.string.only_on_phone)
                            Safety.isSafe(a) -> pluralStringResource(R.plurals.safe_copies, a.copies.verified, a.copies.verified)
                            else -> stringResource(R.string.some_copies, a.copies.verified, a.copies.wanted)
                        },
                        Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium,
                    )
                }
                if (here && Act.SHARE in acts) IconButton({ act(Act.SHARE) }) { Sign(Icons.Share, stringResource(R.string.share)) }
                if (a == null && Act.SEND in acts) IconButton({ act(Act.SEND) }) { Sign(Act.SEND.icon, stringResource(Act.SEND.words)) }
                if (a != null) {
                    if (from != "trash") IconButton({
                        liked = !liked
                        scope.launch {
                            try { app.api.favourite(app.prefs.org!!, listOf(a.id), liked); withContext(Dispatchers.IO) { app.db.change(listOf(a.id)) { it.copy(favourite = liked) } } } catch (e: Exception) { wordsFor(e); liked = !liked; wrong = true }
                        }
                    }) { Sign(if (liked) Icons.HeartFull else Icons.Heart, stringResource(if (liked) R.string.favourited else R.string.favourite)) }
                    for (x in acts) if (x == Act.TRASH || x == Act.RESTORE || x == Act.ERASE) IconButton({ act(x) }) { Sign(x.icon, stringResource(x.words)) }
                    val rest = acts.filter { it == Act.ALBUM || it == Act.ARCHIVE || it == Act.UNARCHIVE } + listOfNotNull(Act.LEAD.takeIf { stack.isNotEmpty() && stack[0].id != a.id }, Act.UNSTACK.takeIf { stack.isNotEmpty() })
                    if (rest.isNotEmpty()) More(rest, ::act)
                }
            }
        }
    }
}

/** The others of a stack, each to be looked at. */
@Composable
private fun InStack(app: App, all: List<Asset>, here: String, open: (Asset) -> Unit) = LazyRow(Modifier.fillMaxWidth().padding(top = 8.dp), contentPadding = PaddingValues(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    itemsIndexed(all, { _, a -> a.id }) { n, a ->
        val words = stringResource(R.string.of_stack, n + 1, all.size)
        Box(Modifier.size(52.dp).border(2.dp, if (a.id == here) Color.White else Color.Transparent).padding(3.dp).clickable(role = Role.Button) { open(a) }.semantics { contentDescription = words; selected = a.id == here }) {
            AsyncImage(remember(a.id) { small(app, tileOf(a)) }, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

@Composable
private fun Top(t: Tile?, back: () -> Unit, taken: String? = null, end: @Composable () -> Unit = { }) = Row(Modifier.fillMaxWidth().background(Color(0x99000000)).statusBarsPadding().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
    IconButton(back) { Sign(Icons.Back, stringResource(R.string.back)) }
    if (t != null) Text(remember(t, taken) { (taken?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: Instant.ofEpochMilli(t.takenAt)).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)) }, Modifier.weight(1f).padding(start = 6.dp), style = MaterialTheme.typography.titleMedium)
    end()
}

@Composable
private fun One(app: App, t: Tile, shown: Boolean, moving: Boolean, moved: () -> Unit, grew: (Boolean) -> Unit) {
    var scale by remember { mutableFloatStateOf(1f) }
    var at by remember { mutableStateOf(Offset.Zero) }
    var playing by remember(shown) { mutableStateOf(false) }
    if (playing) return Movie(app, t)
    if (moving) return Movie(app, t, moved)
    fun to(s: Float, move: Offset, w: Int, h: Int) {
        scale = s.coerceIn(1f, 6f)
        val x = w * (scale - 1) / 2
        val y = h * (scale - 1) / 2
        at = if (scale == 1f) Offset.Zero else Offset((at.x + move.x).coerceIn(-x, x), (at.y + move.y).coerceIn(-y, y))
        grew(scale > 1f)
    }
    Box(
        Modifier.fillMaxSize().pointerInput(t) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                do {
                    val e = awaitPointerEvent()
                    // One finger on a photo in its own size is for the next photo.
                    if (scale > 1f || e.changes.count { it.pressed } > 1) { to(scale * e.calculateZoom(), e.calculatePan(), size.width, size.height); e.changes.forEach { it.consume() } }
                } while (e.changes.any { it.pressed })
            }
        }.pointerInput(t) { detectTapGestures(onDoubleTap = { to(if (scale > 1f) 1f else 2.5f, Offset.Zero, size.width, size.height) }) },
        Alignment.Center,
    ) {
        val place = Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = at.x; translationY = at.y }
        // The small one is there at once, and stays until the large one is.
        AsyncImage(remember(t) { small(app, t) }, null, place, contentScale = ContentScale.Fit)
        if (!t.video) AsyncImage(remember(t) { t.assetId?.let { app.api.file(app.prefs.org!!, it, "preview") } ?: Phone.uri(t.localId, false) }, null, place, contentScale = ContentScale.Fit)
        else IconButton({ playing = true }, Modifier.size(72.dp).background(Color(0xFF041012), CircleShape)) { Sign(Icons.Play, stringResource(R.string.play), 36.dp) }
    }
}

/** The phone's own player. It goes on while it loads, by asking for the parts it needs. @param over of a live photo, when its short film ends: it has no sound and nothing to press. */
@Composable
private fun Movie(app: App, t: Tile, over: (() -> Unit)? = null) = Box(Modifier.fillMaxSize(), Alignment.Center) {
    val scope = rememberCoroutineScope()
    AndroidView({ c ->
        VideoView(c).apply {
            val id = t.assetId
            var used: String? = null
            fun load(id: String, at: Int) = scope.launch {
                used = try { app.api.token() } catch (_: IOException) { app.prefs.session }
                setVideoURI(app.api.file(app.prefs.org ?: return@launch, id, if (over == null) "playback" else "motion").toUri(), mapOf("Authorization" to "Bearer $used"))
                if (at > 0) seekTo(at)
            }
            if (id == null) setVideoURI(Phone.uri(t.localId, true)) else load(id, 0)
            // A session lasts an hour and a film may last longer: it goes on with the next one, where it was.
            setOnErrorListener { _, _, _ -> (id != null && used?.let(app.prefs::over) == true).also { if (it) load(id!!, currentPosition) else if (over != null) { app.say(Say(app.getString(R.string.went_wrong))); over() } } || over != null }
            if (over == null) setMediaController(MediaController(c).also { it.setAnchorView(this) }) else setOnCompletionListener { over() }
            setOnPreparedListener { if (over != null) it.setVolume(0f, 0f); start() }
        }
    }, Modifier.fillMaxSize(), onRelease = { it.stopPlayback() })
}
