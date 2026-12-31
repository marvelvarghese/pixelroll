package app.pixelroll.android.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Pick
import app.pixelroll.android.wall.Reach
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.SideCard
import app.pixelroll.android.wall.Span
import app.pixelroll.android.wall.Stretch
import app.pixelroll.android.wall.WallState
import app.pixelroll.android.wall.Words
import app.pixelroll.android.wall.faces
import app.pixelroll.android.wall.fill
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.keyOf
import app.pixelroll.android.wall.press
import app.pixelroll.android.wall.stretches

/** How much of the time somebody sees, and which photos: what they chose on the card at the left. */
@Stable
class Times {
    var favourites by mutableStateOf(false)
    var videos by mutableStateOf(false)
    val some get() = favourites || videos
    /** Both together: favourite videos. */
    fun wants(t: Tile) = (!favourites || t.favourite) && (!videos || t.video)
    var reach by mutableStateOf(Reach.ALL)
        private set
    /** The day that is looked at, for all three. */
    var day: Int? = null

    fun see(to: Reach, wall: WallState) {
        if (to == reach) return
        if (to == Reach.ALL) day?.let { wall.month(it) }
        reach = to
    }
    fun leave() { reach = Reach.ALL }
}

/** To the first photo of a month, as the wall shows it. */
private fun WallState.month(day: Int) {
    val p = plan ?: return
    val key = keyOf(day, Reach.MONTHS)
    val i = p.shots.indexOfFirst { keyOf(it.day, Reach.MONTHS) == key }
    // Under the bars at the top, which a wall that starts at its end does not know of.
    if (i >= 0) roll.jump(p.top(i) - maxOf(topBar, window.height * 0.13f))
}

/** Knows the day that is looked at, and has the card at the left look out once, the first time that somebody is far from the newest photo. */
@Composable
fun Follow(shell: Shell, s: WallState) {
    val out = with(LocalDensity.current) { 24.dp.toPx() }
    LaunchedEffect(shell, s) {
        snapshotFlow { s.roll.at }.collect { at ->
            val p = s.plan ?: return@collect
            val times = shell.times
            if (times.reach != Reach.ALL || s.window.height == 0f) return@collect
            p.near(s.window.width / 2, at + s.window.height / 2)?.let { times.day = p.shots.getOrNull(it)?.day }
            val from = if (s.plans?.taste?.newestLast == true) s.roll.max - at else at
            if (from > 3 * s.window.height && !s.picking && !shell.app.prefs.looked) { shell.app.prefs.looked = true; shell.side.peek(out) }
        }
    }
}

/** The card at the left: how far back, which photos, and at which end the newest are. */
@Composable
fun TimesCard(shell: Shell, top: androidx.compose.ui.unit.Dp, bottom: androidx.compose.ui.unit.Dp) {
    val t = shell.times
    val prefs by shell.app.prefs.changes.collectAsStateWithLifecycle()
    SideCard(
        shell.side, stringResource(R.string.times_card), stringResource(R.string.close),
        Reach.entries.map { r -> Pick(stringResource(when (r) { Reach.YEARS -> R.string.years; Reach.MONTHS -> R.string.months; Reach.ALL -> R.string.all }), null, r == t.reach) { shell.feel(Feel.CHOOSE); t.see(r, shell.wall("wall")) } },
        listOf(
            Pick(stringResource(R.string.favourites), Marks.Heart, t.favourites) { shell.feel(Feel.CHOOSE); t.favourites = !t.favourites },
            Pick(stringResource(R.string.videos), Marks.Video, t.videos) { shell.feel(Feel.CHOOSE); t.videos = !t.videos },
        ),
        stringResource(R.string.newest_at), ends(shell.app, prefs) { shell.feel(Feel.SORT) }, top, bottom,
    )
}
/** Sort by: the newest at the top or at the bottom. */
@Composable
fun ends(app: App, @Suppress("UNUSED_PARAMETER") changed: Int, chosen: () -> Unit = { }): List<Pick> = listOf(R.string.at_top to false, R.string.at_bottom to true).map { (words, last) ->
    Pick(stringResource(words), null, app.prefs.newestLast == last) { if (app.prefs.newestLast != last) { chosen(); app.prefs.newestLast = last } }
}
/** Which photos, in words; null for all of them. */
@Composable
fun Times.which(): String? = if (favourites && videos) stringResource(R.string.favourite_videos) else if (favourites) stringResource(R.string.favourites) else if (videos) stringResource(R.string.videos) else null

/** Years or months over the wall, a card for each. A tap goes closer: into the year's months, and from a month to its photos. */
@Composable
fun TimesOver(shell: Shell, s: WallState, top: androidx.compose.ui.unit.Dp, bottom: androidx.compose.ui.unit.Dp) {
    val t = shell.times
    val page = ink.page
    val over by animateFloatAsState(if (t.reach == Reach.ALL) 0f else 1f, spring(1f, 700f), label = "page")
    Box(Modifier.fillMaxSize().drawBehind { if (over > 0f) drawRect(page, alpha = over.coerceIn(0f, 1f)) })
    AnimatedContent(
        t.reach, Modifier.fillMaxSize(),
        transitionSpec = {
            // All, months and years are one thing seen from farther and farther away: what one leaves goes on in the way that the next one comes.
            val closer = targetState > initialState
            (fadeIn(spring(1f, 700f)) + scaleIn(spring(0.86f, 380f), if (closer) 0.88f else 1.12f)) togetherWith (fadeOut(spring(1f, 900f)) + scaleOut(spring(0.86f, 380f), if (closer) 1.12f else 0.88f))
        }, label = "times",
    ) { reach ->
        if (reach == Reach.ALL) Box(Modifier) else Box(Modifier.fillMaxSize()) {
            val shots = s.plan?.shots.orEmpty()
            val all = remember(shots, reach) { stretches(shots, reach, if (reach == Reach.YEARS) 1 else 3) }
            val first = remember(reach) { t.day?.let { d -> all.indexOfFirst { it.key == keyOf(d, reach) } }?.takeIf { it >= 0 } ?: 0 }
            val list = rememberLazyListState((first - 1).coerceAtLeast(0))
            // The card in the middle of the window: years, months and all are at one time.
            LaunchedEffect(list, all) { snapshotFlow { list.layoutInfo.visibleItemsInfo.let { it.getOrNull(it.size / 2)?.index } }.collect { i -> if (t.reach == reach && list.isScrollInProgress) all.getOrNull(i ?: -1)?.let { t.day = it.day } } }
            LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(14.dp, top, 14.dp, bottom), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                items(all, { it.key }) { one -> Card(shell, one, reach) { shell.feel(Feel.LEVEL); t.day = one.day; t.see(if (reach == Reach.YEARS) Reach.MONTHS else Reach.ALL, s) } }
            }
        }
    }
}

@Composable
private fun Card(shell: Shell, one: Stretch, reach: Reach, open: () -> Unit) {
    val name = shell.words.name(one.day, if (reach == Reach.YEARS) Span.YEAR else Span.MONTH)
    Box(Modifier.fillMaxWidth().height(if (reach == Reach.YEARS) 290.dp else 270.dp).press(act = open).clip(RoundedCornerShape(24.dp))) {
        Row(Modifier.fillMaxSize(), Arrangement.spacedBy(1.dp)) {
            One(shell, one.covers.firstOrNull(), Modifier.weight(0.68f).fillMaxHeight())
            if (one.covers.size > 2) Column(Modifier.weight(0.32f).fillMaxHeight(), Arrangement.spacedBy(1.dp)) { for (i in 1..2) One(shell, one.covers[i], Modifier.fillMaxWidth().weight(1f)) }
        }
        Box(Modifier.fillMaxWidth().height(110.dp).background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.55f), Color.Transparent))))
        Column(Modifier.padding(18.dp)) {
            Words(name, faces.head(if (reach == Reach.YEARS) 30.sp else 23.sp).copy(color = Color.White), lines = 1)
            Words(pluralStringResource(R.plurals.items, one.count, one.count), faces.text(14.sp, 560).copy(color = Color.White), lines = 1)
        }
    }
}
@Composable
private fun One(shell: Shell, shot: Shot?, modifier: Modifier) {
    val ground = ink.pressed
    Box(modifier.drawBehind {
        drawRect(ground)
        shot?.let { shell.pictures.get(it, (size.width * 1.2f).toInt()) }?.let { image -> fill(image, Rect(Offset.Zero, Size(size.width, size.height))) }
    })
}
