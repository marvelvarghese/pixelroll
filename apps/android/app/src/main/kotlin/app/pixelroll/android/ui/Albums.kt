package app.pixelroll.android.ui

import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.Waiting
import app.pixelroll.android.data.tileOf
import app.pixelroll.android.wall.Choice
import app.pixelroll.android.wall.Group
import app.pixelroll.android.wall.Heading
import app.pixelroll.android.wall.Line2
import app.pixelroll.android.wall.Marks
import app.pixelroll.android.wall.Opened
import app.pixelroll.android.wall.Part
import app.pixelroll.android.wall.Round
import app.pixelroll.android.wall.Spot
import app.pixelroll.android.wall.glass
import app.pixelroll.android.wall.ink
import app.pixelroll.android.wall.press
import app.pixelroll.android.wall.spot
import app.pixelroll.engine.Album
import app.pixelroll.engine.Asset
import app.pixelroll.engine.AssetList
import app.pixelroll.engine.json
import coil3.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Photos that come from the server and not from the copy on the phone. Kept while the app is open, so that the viewer goes through the same ones. */
class Listed {
    var assets by mutableStateOf<List<Asset>?>(null)
    /** Every page of it was read. */
    var whole by mutableStateOf(false)
    var wrong by mutableStateOf<Int?>(null)
    var again by mutableIntStateOf(0)
        private set
    fun reload() { again++ }

    /** After something was done to some: those that do not belong here any more go. */
    fun without(ids: Set<String>, done: Int) {
        if (done == R.plurals.did_add || done == R.plurals.did_favourite || done == R.plurals.did_stack || done == R.plurals.did_unstack || done == R.plurals.did_lead) return
        before = assets
        assets = assets?.filter { it.id !in ids }
    }

    /** Locked from another page. */
    fun forget(ids: Set<String>) { assets = assets?.filter { it.id !in ids }; before = before?.filter { it.id !in ids } }

    /** What was taken away comes back to where it was. */
    fun putBack() { assets = before ?: assets; before = null }
    private var before: List<Asset>? = null

    /** One of them says something else now. */
    fun now(a: Asset) { assets = assets?.map { if (it.id == a.id) a else it } }

    suspend fun read(page: suspend (String?) -> AssetList) {
        wrong = null
        try {
            val all = ArrayList<Asset>()
            var at: String? = null
            do {
                val p = page(at)
                p.data.filterTo(all) { it.visibility != "hidden" }
                at = p.meta.cursor
                // The first time each page is shown as it comes; after that the old ones stand until all are there.
                if (!whole) assets = all.toList()
            } while (at != null)
            assets = all
            whole = true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            wrong = wordsFor(e)
        }
    }
}

private fun word(app: App) = "albums:${app.prefs.org}"
private val list = ListSerializer(Album.serializer())
/** As they were when last asked: there at once, and without a network. */
suspend fun albumsHere(app: App): List<Album>? = withContext(Dispatchers.IO) { app.db.word(word(app))?.let { runCatching { json.decodeFromString(list, it) }.getOrNull() } }
suspend fun albumsNow(app: App): List<Album> = app.api.albums(app.prefs.org!!).also { withContext(Dispatchers.IO) { app.db.word(word(app), json.encodeToString(list, it)) } }

@Composable
fun albumWords(a: Album): String = pluralStringResource(R.plurals.photo_count, a.assetCount, a.assetCount) + if (a.shared && a.role == "owner") ", " + stringResource(R.string.shared) else ""

@Composable
fun Cover(app: App, asset: String?, size: Int? = null) = Box((if (size == null) Modifier.fillMaxWidth().aspectRatio(1f) else Modifier.size(size.dp)).background(MaterialTheme.colorScheme.surfaceVariant), Alignment.Center) {
    if (asset != null && app.prefs.org != null) AsyncImage(app.api.file(app.prefs.org!!, asset, "thumbnail"), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
    else Sign(Icons.Album, null, if (size == null) 36.dp else 20.dp, MaterialTheme.colorScheme.onSurfaceVariant)
}

/** @param shared only those that somebody shares, theirs or others' */
@Composable
fun AlbumsPage(shell: Shell, shared: Boolean = false, open: (String) -> Unit) {
    val app = shell.app
    var albums by remember { mutableStateOf<List<Album>?>(null) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    var tries by remember { mutableIntStateOf(0) }
    var making by remember { mutableStateOf(false) }
    val signedIn = app.prefs.org != null
    val finds = found(app)
    val trips = if (shared) null else away(app)
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val clean by produceState<Int?>(null, changed) { if (value != null) delay(400); value = withContext(Dispatchers.IO) { Cleaning.find(app)?.count } }
    val made by produceState(emptyList<Waiting>(), changed) { value = withContext(Dispatchers.IO) { if (shared) emptyList() else app.db.newAlbums() } }
    LaunchedEffect(tries) {
        if (!signedIn) { albums = emptyList(); return@LaunchedEffect }
        wrong = null
        albums = albums ?: albumsHere(app)
        // Without a network the albums are there as they were last seen, and nothing is said of it.
        try { albums = albumsNow(app) } catch (e: CancellationException) { throw e } catch (e: Exception) { if (albums == null) wrong = wordsFor(e) }
    }
    val all = albums.orEmpty().filter { !shared || it.shared || it.role != "owner" }
    val mine = all.filter { it.role == "owner" }
    val theirs = all.filter { it.role != "owner" }
    val edge = edges()
    LazyVerticalGrid(
        GridCells.Adaptive(150.dp), Modifier.fillMaxSize().testTag("albums").background(ink.page), contentPadding = PaddingValues(start = EDGE + edge.start, end = EDGE + edge.end, top = edge.top + 12.dp, bottom = edge.bottom + BAR + 16.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp), horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        val wide: (key: String, @Composable () -> Unit) -> Unit = { key, it -> item(key, { GridItemSpan(maxLineSpan) }) { it() } }
        wide("name") {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Heading(stringResource(if (shared) R.string.sharing else R.string.albums), Modifier.weight(1f))
                if (signedIn && !shared) Round(Marks.Plus, stringResource(R.string.new_album)) { making = true }
            }
        }
        val f = finds
        if (!shared && f != null && f.years.isNotEmpty()) wide("years") { OnThisDay(shell, f.years) { open("memory") } }
        val t = trips
        if (!shared && t != null && t.trips.isNotEmpty()) wide("trip") { TripCard(shell, t, t.trips[0], open = open) }
        if (!shared) wide("shelf") {
            Group {
                Line2(stringResource(R.string.favourites), mark = Marks.Heart, first = true) { open("favourites") }
                Line2(stringResource(R.string.archive), mark = Marks.Archive) { open("archive") }
                Line2(stringResource(R.string.locked), stringResource(R.string.locked_more), Marks.Lock) { open("locked") }
                Line2(stringResource(R.string.trash), mark = Marks.Bin) { open("trash") }
                if (f != null && f.month.isNotEmpty()) Line2(stringResource(R.string.tidy_up), stringResource(R.string.tidy_more), Marks.Looks) { open("tidy") }
                if (Cleaning.POSSIBLE) Line2(stringResource(R.string.cleanup), clean?.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.look_through, it, number(it)) } ?: stringResource(R.string.cleanup_what), Marks.Tidy) { open(CLEANUP) }
                if (t != null && t.trips.size > 1) Line2(stringResource(R.string.trips), pluralStringResource(R.plurals.more_trips, t.trips.size - 1, number(t.trips.size - 1)), Marks.Place) { open("trips") }
            }
        }
        wrong?.let { w -> wide("wrong") { Again(w) { tries++ } } }
        if (albums != null && all.isEmpty() && made.isEmpty() && wrong == null) wide("none") { Text(stringResource(if (shared) R.string.nothing_shared else R.string.no_albums), Modifier.padding(vertical = 14.dp), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        items(made, { it.asset }) { Made(app, it.value) }
        items(mine, { it.id }) { One(app, it, open) }
        if (theirs.isNotEmpty()) wide("theirs") { Part(stringResource(R.string.shared_with_you)) }
        items(theirs, { it.id }) { One(app, it, open) }
    }
    if (making) NameIt(app, stringResource(R.string.new_album), "", { making = false }) { name -> open("album:" + app.api.makeAlbum(app.prefs.org!!, name).id) }
}

@Composable
private fun One(app: App, a: Album, open: (String) -> Unit) {
    val at = remember { Spot() }
    val shell = LocalShell.current
    Column(Modifier.press(by = 0.97f) { shell.cover = at; open("album:${a.id}") }) {
        Box(Modifier.spot(at).clip(RoundedCornerShape(COVER))) { Cover(app, a.coverAssetId) }
        Text(a.name, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(albumWords(a), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
/** One that was made without a network: it is on its way. */
@Composable
private fun Made(app: App, name: String) = Column {
    Box(Modifier.clip(RoundedCornerShape(COVER))) { Cover(app, null) }
    Text(name, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(stringResource(R.string.album_waits), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
/** How round a cover is. */
val COVER = 20.dp

@Composable
internal fun Again(words: Int, again: () -> Unit) = Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(stringResource(words), Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
    TextButton(again) { Text(stringResource(R.string.try_again)) }
}

/** What can be done to photos on each page that lists some, for the viewer too. */
fun actsOf(from: String, mayAdd: Boolean = true): List<Act> = when {
    from == "favourites" -> listOf(Act.SHARE, Act.ALBUM, Act.UNFAVOURITE, Act.ARCHIVE, Act.TRASH)
    from == "archive" -> listOf(Act.SHARE, Act.ALBUM, Act.UNARCHIVE, Act.TRASH)
    from == "locked" -> listOf(Act.SHARE, Act.UNLOCK)
    from == "out" -> listOf(Act.SHARE, Act.SEND)
    from == "trash" -> listOf(Act.RESTORE, Act.ERASE)
    from.startsWith("album:") -> listOfNotNull(Act.SHARE, Act.ALBUM, Act.REMOVE.takeIf { mayAdd })
    else -> WALL_ACTS
}

/** What was deleted from the library and is still on the phone. */
@Composable
fun OutPage(shell: Shell, back: () -> Unit) {
    val app = shell.app
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val tiles by produceState<List<Tile>?>(null, changed) { value = withContext(Dispatchers.IO) { app.db.out(app.prefs.folders) } }
    val acting = rememberActing(app) { shell.wall("out").pick(false) }
    UnderGlass(shell, "out", tiles, acting, actsOf("out"), stringResource(R.string.out_title), stringResource(R.string.out_more).takeIf { !tiles.isNullOrEmpty() }, back = back, empty = { Title(stringResource(R.string.out_none)) }) { Looks(shell, "out", main = false) }
}

/** An album, the favourites, the archive or the trash. */
@Composable
fun ListPage(shell: Shell, from: String, open: (String) -> Unit, back: () -> Unit) {
    val app = shell.app
    val org = app.prefs.org.orEmpty()
    val id = from.removePrefix("album:").takeIf { it != from }
    val listed = remember(from) { app.lists.getOrPut(from) { Listed() } }
    var album by remember(from) { mutableStateOf<Album?>(null) }
    LaunchedEffect(from, listed.again) {
        if (id != null) launch {
            album = album ?: albumsHere(app)?.find { it.id == id }
            try { album = app.api.album(org, id) } catch (e: Exception) { listed.wrong = wordsFor(e) }
        }
        fun words(vararg f: Pair<String, Any>) = JsonObject(f.associate { (k, v) -> k to if (v is Boolean) JsonPrimitive(v) else JsonPrimitive(v.toString()) })
        listed.read { at ->
            when (from) {
                "trash" -> app.api.trashed(org, at)
                "archive" -> app.api.search(org, null, words("visibility" to "archive"), at)
                "favourites" -> app.api.search(org, null, words("visibility" to "unlocked", "favourite" to true), at)
                else -> app.api.albumAssets(org, id!!, at)
            }
        }
    }
    val changed by app.db.changes.collectAsStateWithLifecycle()
    // The archive holds photos too that are only on this phone.
    val here by produceState<List<Tile>?>(null, changed) { value = if (from == "archive") withContext(Dispatchers.IO) { app.db.away() } else emptyList() }
    val tiles = remember(listed.assets, here) { listed.assets?.map(::tileOf)?.let { l -> if (here.isNullOrEmpty()) l else (l + here!!).sortedByDescending { it.takenAt } } ?: here?.takeIf { it.isNotEmpty() } }
    val s = shell.wall(from)
    val acting = rememberActing(app, listed, id) { s.pick(false) }
    var ask by remember { mutableStateOf("") }
    val mine = album?.role == "owner"
    val title = when (from) { "favourites" -> stringResource(R.string.favourites); "archive" -> stringResource(R.string.archive); "trash" -> stringResource(R.string.trash); else -> album?.name.orEmpty() }
    val edge = edges()
    val more = remember { Spot() }
    val lines = (if (mine) listOf("rename" to R.string.rename, "delete" to R.string.delete_album) else if (from == "trash" && !tiles.isNullOrEmpty()) listOf("empty" to R.string.empty_trash) else emptyList()).map { (what, words) -> what to stringResource(words) }
    UnderGlass(
        shell, from, if (tiles.isNullOrEmpty() && !listed.whole && listed.wrong == null) null else tiles.orEmpty(), acting, actsOf(from, album?.mayAdd == true), title,
        if (from == "trash" && !tiles.isNullOrEmpty()) stringResource(R.string.trash_days) else album?.let { albumWords(it) }, back = back,
        below = { listed.wrong?.let { w -> Box(Modifier.align(Alignment.BottomCenter).padding(bottom = edge.bottom + 16.dp, start = 16.dp, end = 16.dp).glass(RoundedCornerShape(24.dp), strong = true).padding(horizontal = 18.dp)) { Again(w) { listed.reload() } } } },
        empty = {
            Column {
                if (listed.whole) Title(stringResource(when (from) { "favourites" -> R.string.no_favourites; "archive" -> R.string.no_archive; "trash" -> R.string.no_trash; else -> R.string.no_photos }))
                if (id != null && album?.mayAdd == true) Column(Modifier.padding(horizontal = EDGE)) { Main(stringResource(R.string.add_photos)) { open("choose:$id") } }
            }
        },
    ) {
        if (id != null && album?.mayAdd == true) Round(Marks.Plus, stringResource(R.string.add_photos)) { open("choose:$id") }
        if (!tiles.isNullOrEmpty()) Looks(shell, from, main = false)
        if (lines.isNotEmpty()) Box(Modifier.spot(more)) { Round(Marks.More, stringResource(R.string.more)) { shell.menu = Opened(more.at, lines.map { (what, words) -> Choice(words, if (what == "rename") Marks.Edit else Marks.Bin, bad = what != "rename") { ask = what } }) } }
    }

    when (ask) {
        "rename" -> NameIt(app, stringResource(R.string.rename), album!!.name, { ask = "" }) { album = app.api.renameAlbum(org, id!!, it) }
        "delete", "empty" -> AlertDialog(
            { ask = "" }, title = { Text(stringResource(if (ask == "delete") R.string.ask_delete_album else R.string.ask_empty)) },
            text = { Text(stringResource(if (ask == "delete") R.string.delete_album_more else R.string.erase_more)) },
            dismissButton = { TextButton({ ask = "" }) { Text(stringResource(R.string.cancel)) } },
            confirmButton = {
                val what = ask
                TextButton({
                    ask = ""
                    app.scope.launch {
                        try {
                            if (what == "delete") { app.api.deleteAlbum(org, id!!); app.lists.remove(from); back() } else { app.api.emptyTrash(org); listed.reload() }
                        } catch (e: Exception) { app.say(Say(app.getString(wordsFor(e)))) }
                    }
                }) { Text(stringResource(R.string.delete)) }
            },
        )
    }
}
