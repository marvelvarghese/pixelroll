package app.pixelroll.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Plans
import app.pixelroll.android.wall.Room
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.Taste
import app.pixelroll.android.wall.Wall
import app.pixelroll.android.wall.WallState
import app.pixelroll.android.wall.fill
import app.pixelroll.android.wall.fitIn
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

/**
 * Photos, on the whole window: the bars lie over them.
 * @param from the page they are on, for the viewer
 * @param tiles the newest first
 * @param top what is above the first photo, unless there are more than the window holds and the newest are last; and `bottom` below the last
 * @param picksOnly a tap picks, and nothing opens
 */
@Composable
fun Photos(shell: Shell, from: String, tiles: List<Tile>, top: Dp, bottom: Dp, taste: Taste = Taste(newestLast = false), picksOnly: Boolean = false) {
    val s = shell.wall(from)
    val density = LocalDensity.current
    var wide by remember { mutableIntStateOf(0) }
    var high by remember { mutableIntStateOf(0) }
    val tall = if (taste.newestLast && !taste.sections) high else 0
    // Under a finger the wall stands still. What arrives meanwhile is there when it is lifted.
    var down by remember { mutableStateOf(false) }
    LaunchedEffect(tiles, taste, wide, tall, top, bottom, density) {
        if (wide == 0) return@LaunchedEffect
        val app = shell.app
        val room = with(density) { Room(wide.toFloat(), (0.5f * density.density).roundToInt().coerceAtLeast(1).toFloat(), 46.dp.toPx(), top.toPx(), 0f, 44.dp.toPx(), bottom.toPx(), if (wide.toDp() >= 600.dp) 2 else 1, tall.toFloat()) }
        val next = withContext(Dispatchers.Default) { Plans(shotsOf(tiles), taste, room) }
        snapshotFlow { down }.first { !it }
        // One that was only on the phone may be in the library by now, under another name.
        val mine = (s.picked + setOfNotNull(s.hidden, shell.view.shot?.key.takeIf { shell.view.open })).filter { it.startsWith("l") && next[0].numberOf(it) == null }
        if (mine.isNotEmpty()) {
            val now = withContext(Dispatchers.IO) { mine.mapNotNull { k -> app.db.local(k.drop(1).toLong())?.assetId?.let { k to it } }.toMap() }
            s.renamed(now)
            now[shell.view.shot?.key]?.let { id -> next[0].numberOf(id)?.let { shell.view.swap(next[0].shots[it]) } }
        }
        s.show(next)
        if (shell.view.open && shell.from == from && shell.stands == null) shell.view.now(next[0].shots)
    }
    if (picksOnly) LaunchedEffect(s) { if (!s.picking) s.pick(true) }
    var near by remember { mutableStateOf<Shot?>(null) }
    val spoken = reads()
    val go by rememberUpdatedState { i: Int -> shell.open(from, s, i) }
    Box(Modifier.fillMaxSize().onSizeChanged { wide = it.width; high = it.height }.pointerInput(s) {
        awaitPointerEventScope { while (true) down = awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed } }
    }) {
        // From the largest size on, two fingers open the photo between them.
        s.grow = { i, mid -> go(i); shell.view.pinch(mid) }
        Wall(s, shell.pictures, shell.words, spoken = spoken, top = top, bottom = bottom, feel = shell.feel, peek = { i -> near = i?.let { s.plan?.shots?.getOrNull(it) } }) { go(it) }
        near?.let { Near(shell, it) }
    }
}

/** While it is held, a photo is large for a closer look. */
@Composable
private fun Near(shell: Shell, shot: Shot) = Canvas(Modifier.fillMaxSize()) {
    drawRect(Color.Black, alpha = 0.5f)
    val room = Size(size.width - 32.dp.toPx(), size.height * 0.7f)
    val f = fitIn(shot.ratio, room)
    val r = Rect(Offset((size.width - f.width) / 2, (size.height - f.height) / 2), f)
    shell.pictures.get(shot, f.width.toInt())?.let { fill(it, r) }
}

fun tasteOf(app: App) = Taste(app.prefs.newestLast, app.prefs.sections, app.prefs.largeFavourites)

/** The tiles that are picked, the newest first. */
fun WallState.these(): List<Tile> = plan?.shots.orEmpty().filter { it.key in picked }.mapNotNull { it.of as? Tile }.sortedByDescending { it.takenAt }
