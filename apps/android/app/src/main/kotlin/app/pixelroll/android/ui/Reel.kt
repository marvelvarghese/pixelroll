package app.pixelroll.android.ui

import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.net.Uri
import android.view.Surface
import android.view.TextureView
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Mark
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Words
import app.pixelroll.android.wall.faces
import app.pixelroll.android.wall.glass
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** The video that is looked at: whether it plays, where it is, and whether it is heard. */
@Stable
class Reel {
    var plays by mutableStateOf(false)
        private set
    var at by mutableLongStateOf(0L)
        private set
    /** Its first picture is there. Until then the photo of it stands in its place, so nothing flashes. */
    var seen by mutableStateOf(false)
        private set
    /** Once somebody turned the sound on the next video has it too, for as long as the app is open. */
    var loud by mutableStateOf(false)
        private set
    private var player: MediaPlayer? = null
    private var ready = false
    private var over = false
    private var length = 0L

    /** @param from where to look for it: a file of the phone's, or an address and what opens it. @param again asked when it ended early; what it gives is tried once more. */
    internal fun open(app: App, scope: CoroutineScope, surface: Surface, from: suspend () -> Pair<Uri, Map<String, String>>?, again: () -> Boolean, failed: () -> Unit, start: Long = 0) {
        val p = MediaPlayer()
        player = p
        ready = false; over = false; at = start
        p.setSurface(surface)
        p.setOnPreparedListener {
            if (player !== p) return@setOnPreparedListener
            ready = true
            length = p.duration.toLong().coerceAtLeast(1)
            volume()
            if (start > 0) p.seekTo(start, MediaPlayer.SEEK_CLOSEST)
            play(true)
        }
        p.setOnInfoListener { _, what, _ -> if (what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) seen = true; false }
        p.setOnSeekCompleteListener { if (player === p) { going = null; next() } }
        p.setOnCompletionListener { if (player === p) { plays = false; over = true; at = length } }
        p.setOnErrorListener { _, _, _ ->
            if (player === p) { val here = at; close(); if (again()) open(app, scope, surface, from, { false }, failed, here) else failed() }
            true
        }
        scope.launch {
            val f = from()
            if (player !== p) return@launch
            if (f == null) { close(); failed(); return@launch }
            try { p.setDataSource(app, f.first, f.second); p.prepareAsync() } catch (_: IOException) { close(); failed() } catch (_: IllegalStateException) { }
        }
    }
    internal fun close() {
        val p = player
        player = null
        ready = false; plays = false; seen = false; over = false; goal = null; going = null; at = 0
        p?.release()
    }
    private fun volume() { val v = if (loud) 1f else 0f; if (ready) player?.setVolume(v, v) }

    fun play(on: Boolean) {
        val p = player?.takeIf { ready } ?: return
        if (on && over) { over = false; seek(0) }
        plays = on
        if (on) p.start() else p.pause()
    }
    fun hush() { loud = !loud; volume() }
    /** A finger on the line: it stands still and follows. */
    fun hold() { if (ready && plays) player?.pause() }
    fun go() { if (ready && plays && !over) player?.start() }
    fun tick() { if (ready && plays && goal == null && going == null) player?.let { at = it.currentPosition.toLong().coerceIn(0, length) } }

    // One jump after the other: one that comes meanwhile takes the place of those before.
    private var goal: Long? = null
    private var going: Long? = null
    fun seek(ms: Long) {
        if (!ready) return
        over = false
        at = ms.coerceIn(0, length)
        goal = at.coerceAtMost((length - 30).coerceAtLeast(0))
        next()
    }
    private fun next() {
        if (going != null) return
        val g = goal ?: return
        goal = null; going = g
        player?.seekTo(g, MediaPlayer.SEEK_CLOSEST)
    }
}

/** The video itself, where its photo is and as large. */
@Composable
fun Film(app: App, t: Tile, reel: Reel, modifier: Modifier) = BoxWithConstraints(modifier, Alignment.Center) {
    val scope = rememberCoroutineScope()
    val wide = minOf(maxWidth, maxHeight * t.ratio)
    AndroidView({ c ->
        TextureView(c).apply {
            isOpaque = false
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                private var surface: Surface? = null
                private var used: String? = null
                override fun onSurfaceTextureAvailable(s: SurfaceTexture, w: Int, h: Int) {
                    val here = Surface(s).also { surface = it }
                    reel.open(app, scope, here, {
                        val org = app.prefs.org
                        when {
                            t.localId != 0L -> Phone.uri(t.localId, true) to emptyMap()
                            t.assetId == null || org == null -> null
                            else -> {
                                used = try { app.api.token() } catch (_: IOException) { app.prefs.session }
                                app.api.file(org, t.assetId, "playback").toUri() to mapOf("Authorization" to "Bearer $used")
                            }
                        }
                        // A session lasts an hour and a film may last longer: it goes on with the next one, where it was.
                    }, { t.localId == 0L && used?.let(app.prefs::over) == true }, { app.say(Say(app.getString(R.string.went_wrong))) })
                }
                override fun onSurfaceTextureSizeChanged(s: SurfaceTexture, w: Int, h: Int) { }
                override fun onSurfaceTextureUpdated(s: SurfaceTexture) { }
                override fun onSurfaceTextureDestroyed(s: SurfaceTexture): Boolean { reel.close(); surface?.release(); surface = null; return true }
            }
        }
    }, Modifier.size(wide, wide / t.ratio).graphicsLayer { alpha = if (reel.seen) 1f else 0f }, onRelease = { reel.close() })
}

/** What a video needs, in one slim line: play, where it is, and its sound. @param start it is not there yet, and is to be */
@Composable
fun ReelBar(reel: Reel, length: Long, there: Boolean, modifier: Modifier = Modifier, start: () -> Unit) {
    val c = ink
    LaunchedEffect(reel.plays) { while (reel.plays) { withFrameNanos { }; reel.tick() } }
    Row(modifier.fillMaxWidth().height(46.dp).glass(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(50.dp, 46.dp).press(stringResource(if (reel.plays) R.string.pause else R.string.play)) { if (there) reel.play(!reel.plays) else start() }, Alignment.Center) { Mark(if (reel.plays) Marks.PauseFull else Marks.PlayFull) }
        Track(reel, length.coerceAtLeast(1), there, Modifier.weight(1f))
        Box(Modifier.size(50.dp, 46.dp).press(stringResource(if (reel.loud) R.string.sound_off else R.string.sound_on)) { reel.hush() }, Alignment.Center) { Mark(if (reel.loud) Marks.Sound else Marks.Mute, size = 22.dp) }
    }
}

@Composable
private fun Track(reel: Reel, length: Long, there: Boolean, modifier: Modifier) {
    val c = ink
    var held by remember { mutableStateOf(false) }
    val tall by animateFloatAsState(if (held) 9f else 5f, label = "track")
    val words = stringResource(R.string.where_it_is)
    val small = faces.text(12.sp, 600).copy(color = c.words)
    Row(modifier.fillMaxHeight(), verticalAlignment = Alignment.CenterVertically) {
        Words(timeOf(reel.at), small, Modifier.widthIn(min = 32.dp), 1)
        Box(
            Modifier.weight(1f).fillMaxHeight().padding(horizontal = 10.dp)
                .semantics {
                    contentDescription = words
                    progressBarRangeInfo = ProgressBarRangeInfo(reel.at.toFloat() / length, 0f..1f)
                    setProgress { reel.seek((it * length).toLong()); true }
                }
                .pointerInput(reel, length, there) {
                    if (there) awaitEachGesture {
                        val d = awaitFirstDown().also { it.consume() }
                        held = true
                        reel.hold()
                        val from = reel.at
                        var by = 0f
                        // The line goes along by as much as the finger does, wherever it was put down.
                        val up = horizontalDrag(d.id) { e -> by += e.positionChange().x; e.consume(); reel.seek(from + (by / size.width * length).toLong()) }
                        // A tap goes there.
                        if (up && by == 0f) reel.seek((d.position.x / size.width * length).toLong())
                        held = false
                        reel.go()
                    }
                }
                .drawBehind {
                    val h = tall.dp.toPx()
                    val y = (size.height - h) / 2
                    drawRoundRect(c.words, Offset(0f, y), Size(size.width, h), CornerRadius(h / 2), alpha = 0.22f)
                    drawRoundRect(c.words, Offset(0f, y), Size(size.width * (reel.at.toFloat() / length).coerceIn(0f, 1f), h), CornerRadius(h / 2))
                },
        )
        Words(timeOf(length), small.copy(textAlign = TextAlign.End), Modifier.widthIn(min = 32.dp), 1)
    }
}
