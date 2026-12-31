package app.pixelroll.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.onTestServer
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.ActBar
import app.pixelroll.android.wall.BigButton
import app.pixelroll.android.wall.Choice
import app.pixelroll.android.wall.Doing
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.GlassRow
import app.pixelroll.android.wall.GlassWord
import app.pixelroll.android.wall.LocalBehind
import app.pixelroll.android.wall.Mark
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.NamePlate
import app.pixelroll.android.wall.Opened
import app.pixelroll.android.wall.Reach
import app.pixelroll.android.wall.Round
import app.pixelroll.android.wall.SIZES
import app.pixelroll.android.wall.Span
import app.pixelroll.android.wall.Spot
import app.pixelroll.android.wall.Taste
import app.pixelroll.android.wall.Words
import app.pixelroll.android.wall.behind
import app.pixelroll.android.wall.beside
import app.pixelroll.android.wall.draws
import app.pixelroll.android.wall.gives
import app.pixelroll.android.wall.faces
import app.pixelroll.android.wall.glass
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import app.pixelroll.android.wall.rememberBehind
import app.pixelroll.android.wall.spanOf
import app.pixelroll.android.wall.spot
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Room for the bar at the bottom. */
val BAR = 86.dp

/**
 * Photos under glass: what they are at the top left, what can be done with them at the right,
 * and below, while some are picked, what can be done with those.
 * @param tiles null until they are known
 * @param flush something else on the page is above it already
 * @param title what stands at the top left; for the main wall the day that is in view
 */
@Composable
fun UnderGlass(
    shell: Shell, from: String, tiles: List<Tile>?, acting: Acting, acts: List<Act>, title: String?, more: String? = null, taste: Taste = Taste(newestLast = false),
    back: (() -> Unit)? = null, tabs: Boolean = false, into: Boolean = false, flush: Boolean = false, below: @Composable BoxScope.() -> Unit = { }, empty: @Composable () -> Unit = { }, right: @Composable RowScope.() -> Unit,
) {
    val s = shell.wall(from)
    val edge = edges().let { if (flush) Edges(0.dp, it.bottom, it.start, it.end) else it }
    val under = rememberBehind()
    // Years and months are the wall seen from farther away: it draws together as they come.
    val main = tabs && !into
    val far = animateFloatAsState(if (main && shell.times.reach != Reach.ALL) 1f else 0f, spring(0.86f, 380f), label = "far")
    BackHandler(main && shell.times.reach != Reach.ALL) { shell.times.leave() }
    BackHandler(s.picking && !into) { s.pick(false) }
    // The edge itself is Android's own, for Back, as wide as the phone has it set.
    val ours = WindowInsets.systemGestures.asPaddingValues().calculateLeftPadding(LocalLayoutDirection.current)
    val mayDraw by rememberUpdatedState(main && !s.picking)
    Box(Modifier.fillMaxSize().background(ink.page).draws(shell.side, ours, maxOf(150.dp, ours + 110.dp)) { mayDraw }) {
        Box(Modifier.fillMaxSize().then(if (main) Modifier.beside(shell.side) else Modifier).behind(under)) {
            if (tiles != null && tiles.isEmpty()) Box(Modifier.fillMaxSize().padding(top = edge.top + 70.dp, start = edge.start, end = edge.end)) { empty() }
            else if (tiles != null) Box(Modifier.fillMaxSize().graphicsLayer { val k = 1 - 0.12f * far.value; scaleX = k; scaleY = k }) { Photos(shell, from, tiles, edge.top + 66.dp, edge.bottom + if (tabs) BAR else 24.dp, taste, into) }
            if (main && tiles != null) { Follow(shell, s); TimesOver(shell, s, edge.top + 68.dp, edge.bottom + BAR) }
        }
        CompositionLocalProvider(LocalBehind provides under) {
            Row(Modifier.then(if (main) Modifier.gives(shell.side) else Modifier).fillMaxWidth().padding(start = edge.start + 12.dp, end = edge.end + 12.dp, top = edge.top + 6.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                if (s.picking) {
                    Box(Modifier.weight(1f)) {
                        val stacks = s.picked.size in 2..100 && !into && from == "wall"
                        val at = remember { Spot() }
                        val words = stringResource(R.string.stack_them)
                        val away = stringResource(R.string.archive_it)
                        val lock = stringResource(R.string.lock_it)
                        val link = stringResource(R.string.make_link)
                        val album = stringResource(R.string.to_shared_album)
                        val copied by shell.app.copied.collectAsStateWithLifecycle()
                        val paste = listOfNotNull(Act.PASTE_EDIT.takeIf { copied?.run { adjust.isNotEmpty() || look != null } == true }, Act.PASTE_CROP.takeIf { copied?.crop != null }).map { it to stringResource(it.words) }
                        val links = !OWN_ROWS && mayLink(shell.app, s.these())
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            GlassWord(if (s.picked.isEmpty()) stringResource(R.string.choose_photos) else pluralStringResource(R.plurals.picked, s.picked.size, s.picked.size)) { s.pick { false } }
                            if (s.picked.isNotEmpty() && from == "wall" && !into) Box(Modifier.spot(at)) {
                                Round(Marks.More, stringResource(R.string.more)) { shell.menu = Opened(at.at, listOfNotNull(if (links) Choice(link, Marks.Link) { acting.start(Act.LINK, s.these()) } else null, if (links) Choice(album, Marks.People) { acting.start(Act.SHARED, s.these()) } else null, Choice(away, Marks.Archive) { acting.start(Act.ARCHIVE, s.these()) }, Choice(lock, Marks.Lock) { acting.start(Act.LOCK, s.these()) }, if (stacks) Choice(words, Marks.Album) { acting.start(Act.STACK, s.these()) } else null) + paste.map { (a, w) -> Choice(w, a.icon) { acting.start(a, s.these()) } }) }
                            }
                        }
                    }
                    GlassWord(stringResource(if (into) R.string.cancel else R.string.done)) { if (into) back?.invoke() else s.pick(false) }
                } else {
                    if (back != null) Round(Marks.Chev, stringResource(R.string.back)) { back() }
                    // The name follows the photos, and says the day that most of the window shows.
                    val seen by remember(s) { derivedStateOf { s.plan?.takeIf { s.window.height > 0 }?.let { p -> p.near(s.window.width / 2, s.roll.still + s.window.height / 2)?.let { p.shots.getOrNull(it)?.day }?.let { d -> shell.words.name(d, if (s.plans?.taste?.sections == true) spanOf(SIZES[s.size]) else if (SIZES[s.size] > 5) Span.MONTH else Span.DAY) } } } }
                    if (main) {
                        val which = shell.times.which()
                        val name = when (shell.times.reach) { Reach.YEARS -> stringResource(R.string.years); Reach.MONTHS -> stringResource(R.string.months); Reach.ALL -> seen ?: which ?: stringResource(R.string.all) }
                        Box(Modifier.weight(1f)) { NamePlate(name, which.takeIf { it != name }, opens = stringResource(R.string.times_card)) { shell.side.show() } }
                    } else Box(Modifier.weight(1f)) { (title ?: seen)?.let { NamePlate(it, more) } }
                    right()
                }
            }
            Box(Modifier.align(Alignment.BottomCenter).padding(bottom = edge.bottom + 12.dp)) {
                ActBar(s.picking && !into, acts.map { Doing(it.name, stringResource(it.words), it.icon) }, s.picked.isNotEmpty()) { k ->
                    val act = Act.valueOf(k)
                    if (act == Act.TRASH) shell.feel(Feel.DELETE)
                    acting.start(act, s.these())
                }
            }
            below()
        }
    }
}

/** Select, and how the wall looks, on one piece of glass. */
@Composable
fun Looks(shell: Shell, from: String, main: Boolean) {
    val app = shell.app
    val s = shell.wall(from)
    val at = remember { Spot() }
    val larger = stringResource(R.string.larger)
    val smaller = stringResource(R.string.smaller)
    val sections = stringResource(R.string.sections)
    val large = stringResource(R.string.large_favourites)
    val words = stringResource(R.string.view)
    GlassRow {
        Box(Modifier.spot(at).size(46.dp, 48.dp).press(words) {
            shell.menu = Opened(at.at, listOfNotNull(if (s.size > 0) Choice(larger, Marks.Plus) { s.resize(s.size - 1) } else null, if (s.size < s.furthest) Choice(smaller, Marks.Minus) { s.resize(s.size + 1) } else null) + if (!main) emptyList() else listOf(
                null,
                Choice(sections, Marks.Calendar, app.prefs.sections) { shell.feel(Feel.SECTIONS); app.prefs.sections = !app.prefs.sections },
                Choice(large, Marks.Heart, app.prefs.largeFavourites) { shell.feel(Feel.CHOOSE); app.prefs.largeFavourites = !app.prefs.largeFavourites },
            ))
        }, Alignment.Center) { Mark(Marks.View) }
        Box(Modifier.press { s.pick(true) }.padding(start = 4.dp, end = 18.dp, top = 12.dp, bottom = 12.dp)) { Words(stringResource(R.string.select), faces.text(16.sp, 650).copy(color = ink.words), lines = 1) }
    }
}

/** @param into an album photos are picked for: then a finger only picks, and the button puts them in. */
@Composable
fun WallPage(shell: Shell, into: String? = null, open: (String) -> Unit, back: () -> Unit) {
    val app = shell.app
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    val from = if (into == null) "wall" else "choose:$into"
    val tiles by produceState<List<Tile>?>(null, changed) {
        // Many changes in a row, as while the library is read the first time, are one.
        if (value != null) delay(120)
        value = withContext(Dispatchers.IO) { app.db.wall().let { all -> if (into == null) all else all.filter { it.assetId != null } } }
    }
    val s = shell.wall(from)
    val times = shell.times
    val shown = remember(tiles, times.favourites, times.videos) { if (into != null || !times.some) tiles else tiles?.filter(times::wants) }
    val acting = rememberActing(app) { s.pick(false) }
    val taste = remember(prefs) { tasteOf(app) }
    val edge = edges()
    UnderGlass(
        shell, from, shown, acting, WALL_ACTS, null, taste = taste, back = if (into == null) null else back, tabs = true, into = into != null,
        below = {
            if (into != null) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = edge.bottom + 12.dp, start = 16.dp, end = 16.dp)) {
                BigButton(stringResource(R.string.add), on = s.picked.isNotEmpty()) { acting.add(into, s.these()) { back() } }
            }
        },
        empty = { if (tiles?.isNotEmpty() == true) None(times) else Column { Nothing(app, open) } },
    ) {
        if (shell.times.reach == Reach.ALL) Looks(shell, from, main = true)
        Me(app) { open("settings") }
    }
}

/** The account: a ring round it while something is being sent. */
@Composable
fun Me(app: App, open: () -> Unit) {
    val sending by Backup.sending.collectAsStateWithLifecycle()
    val words = stringResource(R.string.settings)
    Box(Modifier.size(48.dp).press(words, act = open).glass(), Alignment.Center) {
        if (sending != null) Box(Modifier.size(44.dp).background(ink.brand, CircleShape), Alignment.Center) { Box(Modifier.size(40.dp).background(ink.page, CircleShape)) }
        if (app.prefs.session != null) Letter(app, 36) else Mark(Marks.Person)
    }
}

@Composable
fun Letter(app: App, size: Int) = Box(Modifier.size(size.dp).background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) {
    Text((app.prefs.name ?: app.prefs.email ?: "?").take(1).uppercase(), color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelLarge)
}

@Composable
private fun Nothing(app: App, open: (String) -> Unit) {
    Title(stringResource(R.string.no_photos))
    if (onTestServer(app)) return
    if (!app.prefs.hasStorage) Line(stringResource(R.string.add_storage), stringResource(R.string.stand_no_storage_more), Icons.Storage, onClick = { open("r2") })
    else if (!app.prefs.backup) Line(stringResource(R.string.back_up_phone), null, Icons.Up, onClick = { open("backup") })
}

/** Nothing is left of what was asked for on the card. */
@Composable
private fun None(times: Times) {
    Title(stringResource(if (times.favourites && times.videos) R.string.no_favourite_videos else if (times.favourites) R.string.no_favourites else R.string.no_videos))
    Second(stringResource(R.string.show_all)) { times.favourites = false; times.videos = false }
}
