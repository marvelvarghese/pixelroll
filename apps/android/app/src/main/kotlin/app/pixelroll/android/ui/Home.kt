package app.pixelroll.android.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.onTestServer
import app.pixelroll.android.wall.Bar
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.FirstOpen
import app.pixelroll.android.wall.Grown
import app.pixelroll.android.wall.LocalBehind
import app.pixelroll.android.wall.LocalFeel
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Menu
import app.pixelroll.android.wall.PageState
import app.pixelroll.android.wall.Tab
import app.pixelroll.android.wall.Toast
import app.pixelroll.android.wall.behind
import app.pixelroll.android.wall.gives
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.rememberBehind
import app.pixelroll.android.wall.under
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

private val TABS = listOf("wall", "albums", "sharing", "search")

/** The app: photos first, with an account or without one, and everything else over them. */
@Composable
fun Home(app: App, refresh: () -> Unit) {
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    val signedIn = prefs >= 0 && app.prefs.session != null
    LifecycleResumeEffect(signedIn) {
        refresh()
        onPauseOrDispose { }
    }
    if (!app.prefs.welcomed) {
        val edge = edges()
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { app.prefs.welcomed = true; refresh() }
        return FirstOpen(stringResource(R.string.see_photos), stringResource(R.string.see_photos_more), stringResource(R.string.see_my_photos), stringResource(R.string.not_now), edge.top, edge.bottom, { app.prefs.welcomed = true }) { ask.launch(PHOTO_PERMISSIONS) }
    }
    val shell = rememberShell(app)
    CompositionLocalProvider(LocalShell provides shell, LocalFeel provides shell.feel) { Pages(shell, signedIn) }
}

/** What lies over what: the tab that is open, the pages opened on it, the photo, and what is said for a moment. */
@Composable
private fun Pages(shell: Shell, signedIn: Boolean) {
    val app = shell.app
    var tab by rememberSaveable { mutableStateOf("wall") }
    val open = rememberSaveable(saver = listSaver({ it.toList() }, { it.toMutableStateList() })) { mutableStateListOf<String>() }
    val keep = rememberSaveableStateHolder()
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current.density
    val focus = LocalFocusManager.current
    val states = remember { HashMap<String, PageState>() }
    // Those that were open when the app was left stand there at once.
    remember { open.forEach { states[it] = PageState(scope, shell.calm, shell.feel).also(PageState::stand) }; true }
    LaunchedEffect(signedIn) { if (!signedIn) { open.removeAll { it !in listOf("settings", "signin", "photos", "appearance", "about") }; app.lists.clear() } }

    fun gone(page: String) { open.remove(page); states.remove(page); shell.forget(page); keep.removeState(page) }
    fun back() { val top = open.lastOrNull() ?: run { tab = "wall"; return }; states[top]?.close { gone(top) } ?: gone(top) }
    fun go(to: String) {
        focus.clearFocus()
        shell.side.hide()
        if (to in TABS) { if (to == tab && open.isEmpty()) { shell.times.leave(); shell.wall(to).home() }; while (open.isNotEmpty()) gone(open.last()); tab = to; return }
        // The test server takes no storage keys: its page of the storages says so.
        val page = if (!signedIn && to in NEEDS) "signin" else if (to == "r2" && onTestServer(app)) "storage" else to
        if (page in open) return
        val from = shell.cover.also { shell.cover = null }
        states[page] = PageState(scope, shell.calm, shell.feel).also { p -> p.unit = density; if (from != null) { p.cover = { from.at }; p.round = COVER.value * density } }
        open += page
    }
    val opens by app.opens.collectAsStateWithLifecycle()
    LaunchedEffect(opens) { opens?.let { app.opens.value = null; go(it) } }
    /** When the first photo is on its way, or none is to be. */
    fun begun() { app.prefs.started = true; while (open.isNotEmpty()) gone(open.last()); tab = "wall" }

    app.prefs.copied?.takeIf { it != app.prefs.told }?.let { event ->
        AlertDialog(
            { app.prefs.told = event }, title = { Text(stringResource(R.string.copied)) }, text = { Text(stringResource(R.string.copied_more)) },
            confirmButton = { TextButton({ app.prefs.told = event }) { Text(stringResource(R.string.done)) } },
        )
    }
    // Signed in for the first time: where the photos go, and which.
    LaunchedEffect(signedIn) { if (signedIn && !app.prefs.started && onTestServer(app)) begun() else if (signedIn && !app.prefs.started && open.none { it in listOf("storage1", "folders") }) { while (open.isNotEmpty()) gone(open.last()); go(if (app.prefs.hasStorage) "folders" else "storage1") } }

    val edge = edges()
    val all = rememberBehind()
    Box(Modifier.fillMaxSize().background(ink.page)) {
        Box(Modifier.fillMaxSize().behind(all)) {
            val behind = rememberBehind()
            Box(Modifier.fillMaxSize().unread(open.isNotEmpty()).under(open.firstOrNull()?.let(states::get))) {
                // While the card is there, the photos and the bar are not, for a screen reader.
                val card = tab == "wall" && shell.side.open
                Box(Modifier.fillMaxSize().unread(card).behind(behind)) {
                    keep.SaveableStateProvider(tab) {
                        when (tab) {
                            "albums" -> AlbumsPage(shell, open = ::go)
                            "sharing" -> AlbumsPage(shell, shared = true, open = ::go)
                            "search" -> SearchPage(shell)
                            else -> WallPage(shell, null, ::go) { }
                        }
                    }
                }
                CompositionLocalProvider(LocalBehind provides behind) {
                    // While somebody picks, what can be done with those is in its place.
                    val there by animateFloatAsState(if (shell.wall(tab).picking) 0f else 1f, spring(0.78f, 360f), label = "bar")
                    if (there > 0.01f) Box(Modifier.unread(card).align(Alignment.BottomCenter).imePadding().padding(bottom = edge.bottom + 12.dp).graphicsLayer { alpha = there.coerceIn(0f, 1f); scaleX = 0.9f + 0.1f * there; scaleY = scaleX; translationY = (1 - there) * 16.dp.toPx() }.then(if (tab == "wall") Modifier.gives(shell.side) else Modifier)) {
                        Bar(
                            listOf(Tab("wall", stringResource(R.string.photos), Marks.Photo), Tab("albums", stringResource(R.string.albums), Marks.Album), Tab("sharing", stringResource(R.string.sharing), Marks.People)),
                            tab, stringResource(R.string.search), stringResource(R.string.search_hint), stringResource(R.string.clear), shell.asked, { shell.asked = it }, go = ::go,
                        )
                    }
                    if (tab == "wall") TimesCard(shell, edge.top + 66.dp, edge.bottom + 24.dp)
                }
            }
            for ((i, page) in open.withIndex()) key(page) {
                states[page]?.let { p ->
                    LaunchedEffect(p) { p.open() }
                    Box(Modifier.fillMaxSize().unread(i < open.lastIndex).under(open.getOrNull(i + 1)?.let(states::get))) {
                        Grown(p) { Box(Modifier.fillMaxSize().background(ink.page)) { keep.SaveableStateProvider(page) { One(shell, p, page, ::go, ::back, ::begun) } } }
                    }
                }
            }
            Large(shell)
        }
        Wants(app)
        CompositionLocalProvider(LocalBehind provides all) { Said(app, edge); Menu(shell.menu) { shell.menu = null } }
    }

    // The nearest first: the menu, the photo, the page on top, and then back to the photos.
    PredictiveBackHandler(open.isNotEmpty() || tab != "wall") { how ->
        val p = open.lastOrNull()?.let(states::get)
        try { how.collect { e -> p?.backMoves(e.progress, e.swipeEdge == 0, 0f) }; if (p != null) shell.feel(Feel.BACK); back() } catch (e: CancellationException) { p?.backStays(); throw e }
    }
    PredictiveBackHandler(shell.view.open) { how ->
        try { how.collect { e -> shell.view.backMoves(e.progress, e.swipeEdge == 0, 0f) }; shell.view.back() } catch (e: CancellationException) { shell.view.backStays(); throw e }
    }
    BackHandler(tab == "wall" && open.isEmpty() && shell.side.open) { shell.side.hide() }
    BackHandler(shell.edits != null) { shell.leaves?.invoke() }
    BackHandler(shell.menu != null) { shell.menu = null }
}

/** What lies under a page is not there for a screen reader. */
private fun Modifier.unread(covered: Boolean) = if (covered) clearAndSetSemantics { } else this

/** What nobody can use without an account. */
private val NEEDS = setOf("backup", "free", "storage", "r2", "account", "out", "notifications", "libraries", "plan", "workspace")

@Composable
private fun One(shell: Shell, state: PageState, page: String, go: (String) -> Unit, back: () -> Unit, begun: () -> Unit) {
    val app = shell.app
    when {
        page.startsWith("album:") || page in listOf("favourites", "archive", "trash") -> ListPage(shell, page, go, back)
        page.startsWith("choose:") -> WallPage(shell, page.removePrefix("choose:"), { }, back)
        page == "memory" -> MemoryPage(shell, state, back)
        page == "tidy" -> TidyPage(shell, back)
        page == CLEANUP -> CleanupPage(shell, back)
        page == "trips" -> TripsPage(shell, go, back)
        page.startsWith("trip:") -> TripPage(shell, page, back)
        page == "signin" -> SignIn(app)
        page == "storage1" -> FirstStorage({ go("r2") }) { go("folders") }
        page == "folders" -> FirstBackup(app, begun)
        page == "backup" -> BackupPage(app, back, go)
        page == "free" -> FreePage(app, LocalActivity.current as? AsksAndroid, back)
        page == "storage" -> StoragePage(app, back) { go("r2") }
        page == "r2" -> R2Page(app, back) { if (app.prefs.started) go("wall") else go("folders") }
        page == "locked" -> LockedPage(shell, back)
        page == "out" -> OutPage(shell, back)
        page == "account" -> AccountPage(app, back)
        page == "photos" -> PhotosSettings(app, back)
        page == "appearance" -> AppearancePage(app, back)
        page == "notifications" -> NotificationsPage(app, back)
        page == "libraries" -> LibrariesPage(app, back)
        page == "plan" -> PlanPage(app, back)
        page == "workspace" -> WorkspacePage(app, back)
        page == "about" -> AboutPage(app, back)
        else -> SettingsPage(app, back, go)
    }
}

/** What was done, for a moment, above what is at the bottom. */
@Composable
private fun BoxScope.Said(app: App, edge: Edges) {
    val say by app.said.collectAsStateWithLifecycle()
    LaunchedEffect(say) {
        val s = say ?: return@LaunchedEffect
        delay(if (s.undo == null) 4_000 else 7_000)
        if (app.said.value === s) app.said.value = null
    }
    Toast(say?.text, if (say?.undo == null) null else stringResource(R.string.undo), Modifier.align(Alignment.BottomCenter).padding(bottom = edge.bottom + BAR)) { val s = say; app.said.value = null; s?.undo?.invoke() }
}
