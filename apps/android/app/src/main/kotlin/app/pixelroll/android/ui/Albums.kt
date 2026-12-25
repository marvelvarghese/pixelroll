package app.pixelroll.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.IconButton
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.data.tileOf
import app.pixelroll.engine.Album
import app.pixelroll.engine.Asset
import app.pixelroll.engine.AssetList
import app.pixelroll.engine.Chosen
import app.pixelroll.engine.json
import coil3.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Photos that come from the server and not from the copy on the phone. Kept while the app is open, so that the viewer goes through the same ones. */
class Listed {
    var assets by mutableStateOf<List<Asset>?>(null)
    /** What was asked for, where that can change. */
    var of = ""
    /** Every page of it was read. */
    var whole by mutableStateOf(false)
    var wrong by mutableStateOf<Int?>(null)
    var again by mutableIntStateOf(0)
        private set
    fun reload() { again++ }

    /** After something was done to some: those that do not belong here any more go. */
    fun without(ids: Set<String>, done: Int) {
        if (done == R.plurals.did_add || done == R.plurals.did_favourite || done == R.plurals.did_stack || done == R.plurals.did_unstack || done == R.plurals.did_lead) return
        assets = assets?.filter { it.id !in ids }
    }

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
    if (asset != null) AsyncImage(app.api.file(app.prefs.org!!, asset, "thumbnail"), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
    else Sign(Icons.Album, null, if (size == null) 36.dp else 20.dp, MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
fun AlbumsPage(app: App, open: (String) -> Unit) {
    var albums by remember { mutableStateOf<List<Album>?>(null) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    var tries by remember { mutableIntStateOf(0) }
    var making by remember { mutableStateOf(false) }
    LaunchedEffect(tries) {
        wrong = null
        albums = albums ?: albumsHere(app)
        try { albums = albumsNow(app) } catch (e: Exception) { wrong = wordsFor(e) }
    }
    val mine = albums.orEmpty().filter { it.role == "owner" }
    val theirs = albums.orEmpty().filter { it.role != "owner" }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(start = EDGE, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.albums), Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            IconButton({ making = true }) { Sign(Icons.Plus, stringResource(R.string.new_album)) }
        }
        LazyVerticalGrid(GridCells.Adaptive(130.dp), Modifier.weight(1f), contentPadding = PaddingValues(horizontal = EDGE, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(18.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            val wide: (key: String, @Composable () -> Unit) -> Unit = { key, it -> item(key, { GridItemSpan(maxLineSpan) }) { it() } }
            wide("shelf") {
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                    for ((name, icon, words) in listOf(Triple("favourites", Icons.Heart, R.string.favourites), Triple("archive", Icons.Archive, R.string.archive), Triple("trash", Icons.Bin, R.string.trash))) Column(
                        Modifier.weight(1f).background(MaterialTheme.colorScheme.secondaryContainer).clickable(role = Role.Button) { open(name) }.heightIn(min = 64.dp).padding(8.dp), Arrangement.Center, Alignment.CenterHorizontally,
                    ) {
                        Sign(icon, null, tint = MaterialTheme.colorScheme.primary)
                        Text(stringResource(words), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            wrong?.let { w -> wide("wrong") { Again(w) { tries++ } } }
            if (albums?.isEmpty() == true && wrong == null) wide("none") { Column { Text(stringResource(R.string.no_albums), Modifier.padding(vertical = 14.dp), style = MaterialTheme.typography.headlineMedium); Main(stringResource(R.string.new_album)) { making = true } } }
            items(mine, { it.id }) { One(app, it, open) }
            if (theirs.isNotEmpty()) wide("theirs") { Text(stringResource(R.string.shared_with_you), Modifier.padding(top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
            items(theirs, { it.id }) { One(app, it, open) }
        }
        Tabs("albums", open)
    }
    if (making) NameIt(app, stringResource(R.string.new_album), "", { making = false }) { name -> open("album:" + app.api.makeAlbum(app.prefs.org!!, name).id) }
}

@Composable
private fun One(app: App, a: Album, open: (String) -> Unit) = Column(Modifier.clickable(role = Role.Button) { open("album:${a.id}") }) {
    Cover(app, a.coverAssetId)
    Text(a.name, Modifier.padding(top = 6.dp), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(albumWords(a), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun Again(words: Int, again: () -> Unit) = Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(stringResource(words), Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
    TextButton(again) { Text(stringResource(R.string.try_again)) }
}

/** What can be done to photos on each page that lists some, for the viewer too. */
fun actsOf(from: String, mayAdd: Boolean = true): List<Act> = when {
    from == "favourites" -> listOf(Act.SHARE, Act.ALBUM, Act.UNFAVOURITE, Act.ARCHIVE, Act.TRASH)
    from == "archive" -> listOf(Act.SHARE, Act.ALBUM, Act.UNARCHIVE, Act.TRASH)
    from == "out" -> listOf(Act.SHARE, Act.SEND)
    from == "trash" -> listOf(Act.RESTORE, Act.ERASE)
    from.startsWith("album:") -> listOfNotNull(Act.SHARE, Act.ALBUM, Act.REMOVE.takeIf { mayAdd })
    else -> WALL_ACTS
}

/** What was deleted from the library and is still on the phone. */
@Composable
fun OutPage(app: App, photo: (String) -> Unit, back: () -> Unit) {
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val tiles by produceState<List<Tile>?>(null, changed) { value = withContext(Dispatchers.IO) { app.db.out(app.prefs.folders) } }
    var chosen by rememberSaveable(stateSaver = PICKED) { mutableStateOf(Chosen()) }
    val acting = rememberActing(app) { chosen = Chosen() }
    BackHandler(chosen.size > 0) { chosen = Chosen() }
    Column(Modifier.fillMaxSize()) {
        if (chosen.size > 0) Picked(chosen.size) { chosen = Chosen() }
        else Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(back) { Sign(Icons.Back, stringResource(R.string.back)) }
            Text(stringResource(R.string.out_title), Modifier.weight(1f).padding(start = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        }
        val all = tiles
        if (chosen.size == 0 && !all.isNullOrEmpty()) Text(stringResource(R.string.out_more), Modifier.padding(horizontal = EDGE, vertical = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (!all.isNullOrEmpty()) Grid(app, all, chosen, chosen.size > 0, { chosen = it }, photo) else if (all != null) Title(stringResource(R.string.out_none))
        }
        if (chosen.size > 0) Acts(actsOf("out")) { acting.start(it, tiles.orEmpty().filter { t -> t.key in chosen }) } else Box(Modifier.navigationBarsPadding())
    }
}

/** An album, the favourites, the archive or the trash. */
@Composable
fun ListPage(app: App, from: String, photo: (String) -> Unit, open: (String) -> Unit, back: () -> Unit) {
    val org = app.prefs.org!!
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
    val tiles = remember(listed.assets) { listed.assets?.map(::tileOf) }
    var chosen by rememberSaveable(stateSaver = PICKED) { mutableStateOf(Chosen()) }
    val acting = rememberActing(app, listed, id) { chosen = Chosen() }
    BackHandler(chosen.size > 0) { chosen = Chosen() }
    var menu by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf("") }
    val mine = album?.role == "owner"
    val title = when (from) { "favourites" -> stringResource(R.string.favourites); "archive" -> stringResource(R.string.archive); "trash" -> stringResource(R.string.trash); else -> album?.name.orEmpty() }

    Column(Modifier.fillMaxSize()) {
        if (chosen.size > 0) Picked(chosen.size) { chosen = Chosen() }
        else Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(back) { Sign(Icons.Back, stringResource(R.string.back)) }
            Text(title, Modifier.weight(1f).padding(start = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (id != null && album?.mayAdd == true) IconButton({ open("choose:$id") }) { Sign(Icons.Plus, stringResource(R.string.add_photos)) }
            if (mine || (from == "trash" && !tiles.isNullOrEmpty())) Box {
                IconButton({ menu = true }) { Sign(Icons.More, stringResource(R.string.more)) }
                DropdownMenu(menu, { menu = false }) {
                    for ((what, words) in if (mine) listOf("rename" to R.string.rename, "delete" to R.string.delete_album) else listOf("empty" to R.string.empty_trash)) DropdownMenuItem({ Text(stringResource(words)) }, { menu = false; ask = what })
                }
            }
        }
        if (from == "trash" && !tiles.isNullOrEmpty()) Text(stringResource(R.string.trash_days), Modifier.padding(horizontal = EDGE, vertical = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        listed.wrong?.let { w -> Box(Modifier.padding(horizontal = EDGE)) { Again(w) { listed.reload() } } }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (!tiles.isNullOrEmpty()) Grid(app, tiles, chosen, chosen.size > 0, { chosen = it }, photo)
            else if (listed.whole) Column {
                Title(stringResource(when (from) { "favourites" -> R.string.no_favourites; "archive" -> R.string.no_archive; "trash" -> R.string.no_trash; else -> R.string.no_photos }))
                if (id != null && album?.mayAdd == true) Column(Modifier.padding(horizontal = EDGE)) { Main(stringResource(R.string.add_photos)) { open("choose:$id") } }
            }
        }
        if (chosen.size > 0) Acts(actsOf(from, album?.mayAdd == true)) { acting.start(it, tiles.orEmpty().filter { t -> t.key in chosen }) }
        else Box(Modifier.navigationBarsPadding())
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
