package app.pixelroll.android.ui

import android.widget.VideoView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.tileOf
import app.pixelroll.android.wall.Choice
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.GlassRow
import app.pixelroll.android.wall.Mark
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Opened
import app.pixelroll.android.wall.Round
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.Span
import app.pixelroll.android.wall.Spot
import app.pixelroll.android.wall.View
import app.pixelroll.android.wall.Words
import app.pixelroll.android.wall.faces
import app.pixelroll.android.wall.glass
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import app.pixelroll.android.wall.spot
import app.pixelroll.engine.Asset
import coil3.compose.AsyncImage
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The photo over every page, with what can be done to it. It is drawn by wall/View.kt; this is what stands around it. */
@Composable
fun Large(shell: Shell) {
    val edge = edges()
    val v = shell.view
    // Shut again: what was open out of it is not there any more.
    val open by shell.app.unlocked.collectAsState()
    if (shell.from == "locked" && !open) { SideEffect { v.drop() }; return }
    val spoken = reads()
    // What takes a photo away takes the viewer to the next one, when the wall behind it has changed (Photos.kt).
    View(v, shell.pictures, shell.words::spoken, edge.bottom + 14.dp, { s, m -> (s.of as? Tile)?.let { if (it.video) Film(shell.app, it, shell.reel, m) else Movie(shell.app, it, m) { v.plays = false } } }, { Around(shell, edge) }) { s -> Under(shell, s, edge) }
    if (spoken && v.open && v.bare) LaunchedEffect(Unit) { v.bare(false) }
    Editing(shell, edge)
}

@Composable
private fun BoxScope.Around(shell: Shell, edge: Edges) {
    val app = shell.app
    val v = shell.view
    val s = v.shot ?: return
    val t = s.of as? Tile ?: return
    val from = shell.from
    val listed = app.lists[from]
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val stack by produceState(emptyList<Asset>(), t.assetId, changed) { value = withContext(Dispatchers.IO) { t.assetId?.takeIf { from != "trash" }?.let(app.db::stack).orEmpty() } }
    val here by produceState(t.assetId == null, t, changed) { value = withContext(Dispatchers.IO) { t.assetId == null || t.localId != 0L || (!t.editedThere && app.db.localOf(t.assetId) != null) } }
    val edited by produceState(false, t, changed) { value = !t.video && withContext(Dispatchers.IO) { t.editedThere || app.db.editOf(t) != null } }
    var liked by remember(s) { mutableStateOf(s.fav) }
    val acts = actsOf(from, mayAdd = false)
    val acting = rememberActing(app, listed, null) { }
    fun act(a: Act) = acting.start(a, listOf(t))
    val more = remember { Spot() }
    val white = Color.White

    Row(Modifier.fillMaxWidth().padding(start = edge.start + 12.dp, end = edge.end + 12.dp, top = edge.top + 6.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        Round(Marks.Chev, stringResource(R.string.back)) { v.close() }
        Column(Modifier.glass().height(48.dp).padding(horizontal = 20.dp), Arrangement.Center, Alignment.CenterHorizontally) {
            val at = remember(s.takenAt) { Instant.ofEpochMilli(s.takenAt).atZone(ZoneId.systemDefault()) }
            Words(shell.words.name(s.day, Span.DAY), faces.text(16.sp, 680).copy(color = ink.words), lines = 1)
            Words(remember(at) { at.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)) }, faces.text(13.sp).copy(color = ink.soft, lineHeight = 15.sp), lines = 1)
        }
        // In the share drawer already, where Android lets them be and there is a file to open it with.
        val links = (!OWN_ROWS || !here) && from != "trash" && from != "out" && from != "locked" && mayLink(app, listOf(t))
        val rest = acts.filter { it == Act.ALBUM || it == Act.ARCHIVE || it == Act.UNARCHIVE || it == Act.SEND || it == Act.UNLOCK } + listOfNotNull(
            Act.LINK.takeIf { links }, Act.SHARED.takeIf { links }, Act.ARCHIVE.takeIf { from == "wall" || from == "search" }, Act.LOCK.takeIf { from != "locked" && from != "trash" && from != "out" }, Act.LEAD.takeIf { stack.isNotEmpty() && stack[0].id != t.assetId }, Act.UNSTACK.takeIf { stack.isNotEmpty() }, Act.COPY_EDIT.takeIf { edited },
        )
        val words = rest.map { stringResource(if (it == Act.ALBUM) R.string.add_to_album else it.words) }
        if (rest.isEmpty()) Box(Modifier.size(48.dp)) else Box(Modifier.spot(more)) { Round(Marks.More, stringResource(R.string.more)) { shell.menu = Opened(more.at, rest.mapIndexed { i, a -> Choice(words[i], a.icon) { act(a) } }) } }
    }

    if (t.video) {
        // It plays by itself as soon as its page stands, without sound.
        LaunchedEffect(s.key) { delay(260); if (v.open && !v.leaving) v.plays = true }
        ReelBar(shell.reel, t.durationMs, v.plays, Modifier.align(Alignment.BottomCenter).padding(start = edge.start + 16.dp, end = edge.end + 16.dp, bottom = edge.bottom + 156.dp)) { v.plays = true }
    }
    if (stack.size > 1) InStack(app, stack, t.key, Modifier.align(Alignment.BottomCenter).padding(bottom = edge.bottom + if (t.video) 212.dp else 160.dp)) { a ->
        shell.stands = shell.stands ?: s.key
        v.swap(shotsOf(listOf(tileOf(a)))[0])
    }

    Row(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(start = edge.start + 16.dp, end = edge.end + 16.dp, bottom = edge.bottom + 14.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        if (here && Act.SHARE in acts) Round(Marks.Out, stringResource(R.string.share)) { act(Act.SHARE) } else Box(Modifier.size(48.dp))
        GlassRow {
            @Composable fun one(mark: androidx.compose.ui.graphics.vector.ImageVector, words: String, tint: Color = ink.words, go: () -> Unit) = Box(Modifier.size(58.dp, 48.dp).press(words, act = go), Alignment.Center) { Mark(mark, tint = tint) }
            if (from != "trash" && from != "out") one(if (liked) Marks.HeartFull else Marks.Heart, stringResource(if (liked) R.string.favourited else R.string.favourite), if (liked) ink.brand else ink.words) {
                liked = !liked
                if (liked) shell.feel(Feel.HEART)
                acting.like(t, liked)
            }
            if (t.motion) one(if (v.plays) Marks.PauseFull else Marks.PlayFull, stringResource(if (v.plays) R.string.stop else R.string.play_live)) { v.plays = !v.plays }
            if (!t.video && from != "trash" && from != "out" && from != "locked") one(Marks.Edit, stringResource(R.string.edit)) { v.plays = false; shell.edits = s }
            one(Marks.Info, stringResource(R.string.details)) { v.details(true) }
        }
        val last = acts.lastOrNull { it == Act.TRASH || it == Act.ERASE }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (Act.RESTORE in acts) Round(Act.RESTORE.icon, stringResource(R.string.restore)) { act(Act.RESTORE) }
            if (last != null) Round(last.icon, stringResource(last.words)) { if (last == Act.TRASH) shell.feel(Feel.DELETE); act(last) } else Box(Modifier.size(48.dp))
        }
    }
}

/** What is known of the photo, below it. */
@Composable
private fun Under(shell: Shell, s: Shot, edge: Edges) {
    val app = shell.app
    val t = s.of as? Tile ?: return
    val listed = app.lists[shell.from]
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val asset by produceState<Asset?>(null, t, changed, listed?.assets) { value = listed?.assets?.find { it.id == t.assetId } ?: withContext(Dispatchers.IO) { t.assetId?.let(app.db::asset) } }
    CompositionLocalProvider(LocalContentColor provides ink.words) {
        Column(Modifier.fillMaxSize().clip(RoundedCornerShape(topStart = 30.dp, topEnd = 30.dp)).background(ink.page)) {
            Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 9.dp, bottom = 4.dp).size(38.dp, 5.dp).background(ink.line, CircleShape))
            Facts(app, t, asset, { listed?.now(it) })
        }
    }
}

/** The others of a stack, each to be looked at. */
@Composable
private fun InStack(app: App, all: List<Asset>, here: String, modifier: Modifier, open: (Asset) -> Unit) = LazyRow(modifier, contentPadding = PaddingValues(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    itemsIndexed(all, { _, a -> a.id }) { n, a ->
        val words = stringResource(R.string.of_stack, n + 1, all.size)
        Box(Modifier.size(52.dp).press(words) { open(a) }.semantics { selected = a.id == here }.border(2.dp, if (a.id == here) ink.brand else Color.Transparent, RoundedCornerShape(12.dp)).padding(3.dp).clip(RoundedCornerShape(9.dp))) {
            AsyncImage(remember(a.id) { small(app, tileOf(a)) }, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

/** The picture for a small place on a page: the phone's own when it is only there. */
fun small(app: App, t: Tile): Any? = fromLibrary(app, t, "thumbnail")?.takeUnless { t.look.startsWith("m") } ?: t.localId.takeIf { it != 0L }?.let { LocalThumb(it, t.video) }

/** The short film of a live photo, by the phone's own player: it has no sound and nothing to press. */
@Composable
private fun Movie(app: App, t: Tile, modifier: Modifier, over: () -> Unit) = Box(modifier, Alignment.Center) {
    val scope = rememberCoroutineScope()
    AndroidView({ c ->
        VideoView(c).apply {
            val id = t.assetId
            var used: String? = null
            fun load(id: String, at: Int) = scope.launch {
                used = try { app.api.token() } catch (_: IOException) { app.prefs.session }
                setVideoURI(app.api.file(app.prefs.org ?: return@launch, id, "motion").toUri(), mapOf("Authorization" to "Bearer $used"))
                if (at > 0) seekTo(at)
            }
            if (id == null) setVideoURI(Phone.uri(t.localId, true)) else load(id, 0)
            // A session lasts an hour and a film may last longer: it goes on with the next one, where it was.
            setOnErrorListener { _, _, _ ->
                if (id != null && used?.let(app.prefs::over) == true) load(id, currentPosition) else { app.say(Say(app.getString(R.string.went_wrong))); over() }
                true
            }
            setOnCompletionListener { over() }
            setOnPreparedListener { it.setVolume(0f, 0f); start() }
        }
    }, Modifier.fillMaxSize(), onRelease = { it.stopPlayback() })
}
