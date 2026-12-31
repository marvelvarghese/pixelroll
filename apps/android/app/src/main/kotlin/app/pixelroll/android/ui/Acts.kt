package app.pixelroll.android.ui

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Tile
import app.pixelroll.engine.Album
import app.pixelroll.engine.Chosen
import app.pixelroll.engine.Did
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What can be done to photos, one or many. */
enum class Act(val icon: ImageVector, val words: Int) {
    SHARE(Icons.Share, R.string.share),
    ALBUM(Icons.Plus, R.string.album),
    FAVOURITE(Icons.Heart, R.string.favourite),
    UNFAVOURITE(Icons.HeartFull, R.string.unfavourite),
    ARCHIVE(Icons.Archive, R.string.archive_it),
    UNARCHIVE(Icons.Archive, R.string.unarchive),
    REMOVE(Icons.Minus, R.string.remove),
    TRASH(Icons.Bin, R.string.delete),
    RESTORE(Icons.Undo, R.string.restore),
    ERASE(Icons.Bin, R.string.delete),
    SEND(Icons.Up, R.string.send_again),
    STACK(Icons.Stack, R.string.stack_them),
    UNSTACK(Icons.Stack, R.string.unstack),
    LEAD(Icons.Stack, R.string.lead),
}
val WALL_ACTS = listOf(Act.SHARE, Act.ALBUM, Act.FAVOURITE, Act.ARCHIVE, Act.TRASH)

/** A large choice is not kept over a restart of the page: Android takes only so much. */
val PICKED = Saver<Chosen, ArrayList<String>>({ if (it.size > 500) ArrayList() else ArrayList(it.keys) }, { Chosen(it.toSet()) })

/** A word about what was done, with a way back where there is one. */
class Say(val text: String, val undo: (() -> Unit)? = null)

/** Does it, asks before what somebody may regret, and says how it went. It goes on when the page is left. */
class Acting(private val app: App, private val list: Listed?, private val album: String?) {
    var busy by mutableStateOf(false)
        private set
    internal var asks by mutableStateOf<Pair<Act, List<Tile>>?>(null)
    internal var sheet by mutableStateOf<List<Tile>?>(null)
    internal var done: () -> Unit = {}

    fun start(act: Act, tiles: List<Tile>) {
        if (busy || tiles.isEmpty()) return
        val onlyHere = tiles.count { it.assetId == null }
        when {
            act == Act.SHARE -> share(tiles)
            act == Act.SEND -> sendAgain(tiles)
            onlyHere == tiles.size -> app.say(Say(app.resources.getQuantityString(R.plurals.only_here, onlyHere, onlyHere)))
            act == Act.ALBUM -> sheet = tiles
            act == Act.STACK -> stack(tiles)
            act == Act.UNSTACK || act == Act.LEAD -> restack(act, tiles.single())
            act == Act.TRASH || act == Act.ERASE -> asks = act to tiles
            else -> go(act, tiles)
        }
    }

    fun go(act: Act, tiles: List<Tile>) = run(tiles) { org, ids ->
        val did = ask(org, act, ids)
        val back = when (act) { Act.ARCHIVE -> Act.UNARCHIVE; Act.UNARCHIVE -> Act.ARCHIVE; Act.TRASH -> Act.RESTORE; else -> null }
        val words = when (act) {
            Act.FAVOURITE -> R.plurals.did_favourite; Act.UNFAVOURITE -> R.plurals.did_unfavourite
            Act.ARCHIVE -> R.plurals.did_archive; Act.UNARCHIVE -> R.plurals.did_unarchive
            Act.TRASH -> R.plurals.did_trash; Act.RESTORE -> R.plurals.did_restore
            Act.ERASE -> R.plurals.did_erase; else -> R.plurals.did_remove
        }
        when {
            act == Act.REMOVE -> Triple(did, words) { again { app.api.addToAlbum(org, album!!, did.done) } }
            back != null -> Triple(did, words) { again { ask(org, back, did.done) } }
            else -> Triple(did, words, null)
        }
    }

    fun add(to: String, tiles: List<Tile>, then: () -> Unit = {}) = run(tiles) { org, ids ->
        val did = app.api.addToAlbum(org, to, ids)
        app.lists.remove("album:$to")
        then()
        // What was in it already is in neither count, and that is as good.
        Triple(if (did.done.isEmpty() && did.refused == 0) Did(ids, 0) else did, R.plurals.did_add, null)
    }

    private suspend fun ask(org: String, act: Act, ids: List<String>): Did {
        val api = app.api
        val did = when (act) {
            Act.FAVOURITE -> api.favourite(org, ids, true); Act.UNFAVOURITE -> api.favourite(org, ids, false)
            Act.ARCHIVE -> api.archive(org, ids, true); Act.UNARCHIVE -> api.archive(org, ids, false)
            Act.TRASH -> api.trash(org, ids); Act.RESTORE -> api.restore(org, ids); Act.ERASE -> api.erase(org, ids)
            Act.REMOVE -> api.removeFromAlbum(org, album!!, ids)
            Act.SHARE, Act.ALBUM, Act.SEND, Act.STACK, Act.UNSTACK, Act.LEAD -> error("not asked of the server")
        }
        withContext(Dispatchers.IO) {
            when (act) {
                Act.FAVOURITE, Act.UNFAVOURITE -> app.db.change(did.done) { it.copy(favourite = act == Act.FAVOURITE) }
                Act.ARCHIVE, Act.UNARCHIVE -> app.db.change(did.done) { it.copy(visibility = if (act == Act.ARCHIVE) "archive" else "timeline") }
                Act.TRASH -> Instant.now().toString().let { now -> app.db.change(did.done) { it.copy(trashedAt = now) } }
                Act.RESTORE -> app.db.change(did.done) { it.copy(trashedAt = null) }
                Act.ERASE -> { did.done.forEach(app.db::drop); app.db.tell() }
                else -> Unit
            }
        }
        return did
    }

    private fun again(what: suspend () -> Unit) {
        app.scope.launch {
            try { what(); list?.reload() } catch (e: Exception) { app.say(Say(app.getString(wordsFor(e)))) }
        }
    }

    private fun run(tiles: List<Tile>, what: suspend (String, List<String>) -> Triple<Did, Int, (() -> Unit)?>) {
        val org = app.prefs.org ?: return
        val ids = tiles.mapNotNull { it.assetId }
        val onlyHere = tiles.size - ids.size
        busy = true
        app.scope.launch {
            try {
                val (did, words, undo) = what(org, ids)
                if (list != null) list.without(did.done.toSet(), words)
                fun count(w: Int, n: Int) = app.resources.getQuantityString(w, n, n)
                // What did not go is said too: silence would pass for done.
                app.say(Say(listOfNotNull(
                    count(words, did.done.size).takeIf { did.done.isNotEmpty() },
                    count(R.plurals.not_yours, did.refused).takeIf { did.refused > 0 },
                    count(R.plurals.only_here, onlyHere).takeIf { onlyHere > 0 },
                ).joinToString(" "), undo.takeIf { did.done.isNotEmpty() }))
                done()
            } catch (e: Exception) {
                app.say(Say(app.getString(wordsFor(e))))
            } finally {
                busy = false
            }
        }
    }

    /** The first of them stands for all. One that stands for a stack brings the others of it along. */
    private fun stack(tiles: List<Tile>) = run(tiles) { org, picked ->
        val ids = withContext(Dispatchers.IO) { picked.flatMap { id -> app.db.stack(id).map { it.id }.ifEmpty { listOf(id) } }.distinct() }
        val now = app.api.stack(org, ids)
        withContext(Dispatchers.IO) { app.db.keep(now); app.db.tell() }
        val of = now.firstNotNullOfOrNull { it.stack?.id }
        Triple(Did(ids, 0), R.plurals.did_stack, of?.let { { again { app.api.unstack(org, it); apart(ids) } } })
    }
    private suspend fun apart(ids: List<String>) = withContext(Dispatchers.IO) { app.db.change(ids) { it.copy(stack = null) } }
    private fun restack(act: Act, tile: Tile) = run(listOf(tile)) { org, (id) ->
        val all = withContext(Dispatchers.IO) { app.db.stack(id) }
        val stack = app.api.asset(org, id).stack
        if (stack == null) apart(listOf(id))
        else if (act == Act.UNSTACK) { app.api.unstack(org, stack.id); apart(all.map { it.id }) }
        else app.api.lead(org, stack.id, id).let { now -> withContext(Dispatchers.IO) { app.db.keep(now); app.db.tell() } }
        Triple(Did(listOf(id), 0), if (act == Act.LEAD) R.plurals.did_lead else R.plurals.did_unstack, null)
    }

    /** On purpose, and only so, does what was deleted go into the library again. */
    private fun sendAgain(tiles: List<Tile>) {
        busy = true
        app.scope.launch {
            withContext(Dispatchers.IO) { app.db.sendAgain(tiles.filter { it.assetId == null }.map { it.localId }) }
            Backup.soon(app)
            busy = false
            app.say(Say(app.resources.getQuantityString(R.plurals.did_send_again, tiles.size, tiles.size)))
            done()
        }
    }

    private fun share(tiles: List<Tile>) {
        app.scope.launch {
            val here = withContext(Dispatchers.IO) { tiles.mapNotNull { t -> if (t.assetId == null) app.db.local(t.localId) else app.db.localOf(t.assetId) } }
            val missing = tiles.size - here.size
            if (missing > 0) return@launch app.say(Say(app.resources.getQuantityString(R.plurals.not_here, missing, missing)))
            val uris = ArrayList(here.map { Phone.uri(it.id, it.video) })
            val type = if (here.none { it.video }) "image/*" else if (here.all { it.video }) "video/*" else "*/*"
            val send = if (uris.size == 1) Intent(Intent.ACTION_SEND).setType(here[0].mime).putExtra(Intent.EXTRA_STREAM, uris[0])
            else Intent(Intent.ACTION_SEND_MULTIPLE).setType(type).putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            app.startActivity(Intent.createChooser(send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), app.getString(R.string.share)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            done()
        }
    }
}

/** With its questions and the list of albums, which it shows by itself. */
@Composable
fun rememberActing(app: App, list: Listed? = null, album: String? = null, done: () -> Unit): Acting {
    val a = remember(app, list, album) { Acting(app, list, album) }
    val then by rememberUpdatedState(done)
    a.done = { then() }
    a.asks?.let { (act, tiles) ->
        val n = tiles.count { it.assetId != null }
        AlertDialog(
            { a.asks = null },
            title = { Text(pluralStringResource(if (act == Act.ERASE) R.plurals.ask_erase else R.plurals.ask_trash, n, n)) },
            text = { Text(stringResource(if (act == Act.ERASE) R.string.erase_more else R.string.to_trash_phone)) },
            dismissButton = { TextButton({ a.asks = null }) { Text(stringResource(R.string.cancel)) } },
            confirmButton = { TextButton({ a.asks = null; a.go(act, tiles) }) { Text(stringResource(R.string.delete)) } },
        )
    }
    a.sheet?.let { tiles -> IntoAlbum(app, { a.sheet = null }) { id -> a.sheet = null; a.add(id, tiles) } }
    return a
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun IntoAlbum(app: App, close: () -> Unit, into: (String) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    val albums by produceState<List<Album>?>(null) { value = albumsHere(app); value = try { albumsNow(app) } catch (e: Exception) { app.say(Say(app.getString(wordsFor(e)))); value } }
    var making by remember { mutableStateOf(false) }
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
        Text(stringResource(R.string.add_to_album), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        Line(stringResource(R.string.new_album), null, Icons.Plus, onClick = { making = true })
        for (x in albums.orEmpty()) if (x.mayAdd) Line(x.name, albumWords(x), lead = { Cover(app, x.coverAssetId, 42) }, onClick = { into(x.id) }, end = { })
    }
    if (making) NameIt(app, stringResource(R.string.new_album), "", { making = false }) { name -> into(app.api.makeAlbum(app.prefs.org!!, name).id) }
}

/** Asks for a name, and stays when it did not work. */
@Composable
fun NameIt(app: App, title: String, was: String, close: () -> Unit, named: suspend (String) -> Unit) {
    var name by remember { mutableStateOf(was) }
    var wrong by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        { if (!busy) close() }, title = { Text(title) },
        text = {
            Column {
                OutlinedTextField(name, { name = it.take(500) }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.name)) }, singleLine = true)
                wrong?.let { Text(stringResource(it), Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.error) }
            }
        },
        dismissButton = { TextButton(close, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
        confirmButton = {
            TextButton({
                busy = true
                app.scope.launch { try { named(name.trim()); close() } catch (e: Exception) { wrong = wordsFor(e) } finally { busy = false } }
            }, enabled = !busy && name.isNotBlank()) { Text(stringResource(R.string.done)) }
        },
    )
}

/** Above the photos while some are picked. */
@Composable
fun Picked(n: Int, more: List<Act> = emptyList(), start: (Act) -> Unit = { }, close: () -> Unit) = Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    IconButton(close) { Sign(Icons.Close, stringResource(R.string.cancel)) }
    Text(if (n == 0) stringResource(R.string.choose_photos) else pluralStringResource(R.plurals.picked, n, n), Modifier.weight(1f).padding(start = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    if (more.isNotEmpty()) More(more, start)
}

/** What is done less often, behind three dots. */
@Composable
fun More(acts: List<Act>, start: (Act) -> Unit) = Box {
    var open by remember { mutableStateOf(false) }
    IconButton({ open = true }) { Sign(Icons.More, stringResource(R.string.more)) }
    DropdownMenu(open, { open = false }) { for (a in acts) DropdownMenuItem({ Text(stringResource(if (a == Act.ALBUM) R.string.add_to_album else a.words)) }, { open = false; start(a) }) }
}

@Composable
fun Acts(all: List<Act>, start: (Act) -> Unit) = Column(Modifier.fillMaxWidth()) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Row(Modifier.fillMaxWidth().navigationBarsPadding(), Arrangement.SpaceEvenly) {
        for (a in all) Column(
            Modifier.weight(1f).clickable(role = Role.Button) { start(a) }.heightIn(min = 60.dp).padding(vertical = 8.dp, horizontal = 2.dp), Arrangement.Center, Alignment.CenterHorizontally,
        ) {
            Sign(a.icon, null)
            Text(stringResource(a.words), Modifier.padding(top = 3.dp), style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Sharing comes when it does something. */
@Composable
fun Tabs(here: String, open: (String) -> Unit) = Box {
    NavigationBar(containerColor = MaterialTheme.colorScheme.background) {
        for ((name, icon, words) in listOf(Triple("wall", Icons.Picture, R.string.photos), Triple("albums", Icons.Album, R.string.albums), Triple("search", Icons.Find, R.string.search)))
            NavigationBarItem(here == name, { if (here != name) open(name) }, { Sign(icon, null) }, label = { Text(stringResource(words)) })
    }
}
