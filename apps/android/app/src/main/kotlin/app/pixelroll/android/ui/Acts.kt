package app.pixelroll.android.ui

import android.content.Intent
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Db
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Marks
import app.pixelroll.engine.Album
import app.pixelroll.engine.Did
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What can be done to photos, one or many. */
enum class Act(val icon: ImageVector, val words: Int) {
    SHARE(Marks.Out, R.string.share),
    ALBUM(Marks.Plus, R.string.album),
    FAVOURITE(Marks.Heart, R.string.favourite),
    UNFAVOURITE(Marks.HeartFull, R.string.unfavourite),
    ARCHIVE(Marks.Archive, R.string.archive_it),
    UNARCHIVE(Marks.Archive, R.string.unarchive),
    REMOVE(Marks.Minus, R.string.remove),
    TRASH(Marks.Bin, R.string.delete),
    RESTORE(Marks.Undo, R.string.restore),
    ERASE(Marks.Bin, R.string.delete),
    SEND(Marks.Up, R.string.send_again),
    STACK(Marks.Album, R.string.stack_them),
    UNSTACK(Marks.Album, R.string.unstack),
    LEAD(Marks.Album, R.string.lead),
    LINK(Marks.Link, R.string.make_link),
    SHARED(Marks.People, R.string.to_shared_album),
    LOCK(Marks.Lock, R.string.lock_it),
    UNLOCK(Marks.Lock, R.string.unlock_it),
    COPY_EDIT(Marks.Copy, R.string.copy_edit),
    PASTE_EDIT(Marks.Looks, R.string.paste_edit),
    PASTE_CROP(Marks.Crop, R.string.paste_edit_crop),
}
val WALL_ACTS = listOf(Act.SHARE, Act.ALBUM, Act.FAVOURITE, Act.TRASH)
/** What needs no network. */
private val HERE = setOf(Act.FAVOURITE, Act.UNFAVOURITE, Act.ARCHIVE, Act.UNARCHIVE, Act.RESTORE, Act.REMOVE)

/** A word about what was done, with a way back where there is one. */
class Say(val text: String, val undo: (() -> Unit)? = null)

/** Does it, asks before what somebody may regret, and says how it went. It goes on when the page is left. */
class Acting(private val app: App, private val list: Listed?, private val album: String?) {
    var busy by mutableStateOf(false)
        private set
    internal var asks by mutableStateOf<Pair<Act, List<Tile>>?>(null)
    internal var sheet by mutableStateOf<List<Tile>?>(null)
    /** Those that are to be locked, while that is asked. */
    internal var locks by mutableStateOf<List<Tile>?>(null)
    internal var done: () -> Unit = {}
    internal var asksAndroid: AsksAndroid? = null

    fun start(act: Act, tiles: List<Tile>) {
        if (busy || tiles.isEmpty()) return
        val onlyHere = tiles.count { it.assetId == null }
        when {
            act == Act.SHARE -> share(tiles)
            act == Act.LOCK -> locks = tiles
            act == Act.UNLOCK -> lock(tiles, on = false)
            act == Act.LINK || act == Act.SHARED -> { app.wanted.value = Wanted(act == Act.LINK, tiles.mapNotNull { it.assetId }); done() }
            act == Act.SEND -> sendAgain(tiles)
            act == Act.COPY_EDIT -> app.scope.launch { app.copied.value = withContext(Dispatchers.IO) { try { Edits.of(app, tiles[0]) } catch (_: IOException) { null } }; app.say(Say(app.getString(if (app.copied.value == null) R.string.no_network else R.string.edit_copied))) }
            act == Act.PASTE_EDIT || act == Act.PASTE_CROP -> paste(tiles.filter { !it.video }, act == Act.PASTE_CROP)
            act in HERE -> here(act, tiles)
            act == Act.TRASH -> trash(tiles)
            onlyHere == tiles.size -> app.say(Say(count(R.plurals.only_here, onlyHere)))
            act == Act.ALBUM -> sheet = tiles
            act == Act.STACK -> stack(tiles)
            act == Act.UNSTACK || act == Act.LEAD -> restack(act, tiles.single())
            else -> asks = act to tiles
        }
    }

    private fun count(w: Int, n: Int) = app.resources.getQuantityString(w, n, n)

    /** Done on the phone at once, network or not; the server hears of it when it can (Changes.kt). */
    private fun here(act: Act, tiles: List<Tile>, said: Boolean = true) {
        val back = when (act) {
            Act.FAVOURITE -> Act.UNFAVOURITE; Act.UNFAVOURITE -> Act.FAVOURITE; Act.ARCHIVE -> Act.UNARCHIVE; Act.UNARCHIVE -> Act.ARCHIVE; else -> null
        }
        app.scope.launch {
            // An edited photo is its original too, except in an album, where each is what was put there.
            val all = if (act == Act.REMOVE) tiles else withContext(Dispatchers.IO) { app.db.withFirst(tiles) }
            val ids = all.mapNotNull { it.assetId }
            val files = all.filter { it.assetId == null }.map { it.localId }
            withContext(Dispatchers.IO) {
                when (act) {
                    Act.FAVOURITE, Act.UNFAVOURITE -> (act == Act.FAVOURITE).let { on -> app.db.mark(files, favourite = on); app.db.wait(Db.FAVOURITE, ids, if (on) "1" else "0") }
                    Act.ARCHIVE, Act.UNARCHIVE -> (act == Act.ARCHIVE).let { on -> app.db.mark(files, away = on); app.db.wait(Db.ARCHIVE, ids, if (on) "1" else "0") }
                    Act.RESTORE -> app.db.wait(Db.TRASH, ids, "")
                    else -> app.db.wait(Db.TAKE, ids, album!!)
                }
            }
            Changes.soon(app)
            val words = when (act) {
                Act.FAVOURITE -> R.plurals.did_favourite; Act.UNFAVOURITE -> R.plurals.did_unfavourite
                Act.ARCHIVE -> R.plurals.did_archive; Act.UNARCHIVE -> R.plurals.did_unarchive
                Act.RESTORE -> R.plurals.did_restore; else -> R.plurals.did_remove
            }
            list?.without(ids.toSet(), words)
            if (said) app.say(Say(count(words, tiles.size), if (act == Act.REMOVE) ({ put(album!!, ids); list?.putBack() }) else back?.let { { here(it, tiles, false); list?.putBack() } }))
            done()
        }
    }

    /** The heart says it itself. */
    fun like(t: Tile, on: Boolean) = here(if (on) Act.FAVOURITE else Act.UNFAVOURITE, listOf(t), said = false)

    /**
     * Into Locked or out of it, here at once. The files stay on the phone; what is backed up may
     * leave its gallery after that (Locked.kt), and comes back to it when it is taken out.
     */
    internal fun lock(tiles: List<Tile>, on: Boolean, take: Boolean = false) {
        app.scope.launch {
            val all = withContext(Dispatchers.IO) { app.db.withFirst(tiles) }
            val ids = all.mapNotNull { it.assetId }
            val files = all.filter { it.assetId == null }.map { it.localId }
            withContext(Dispatchers.IO) { app.db.lock(files, ids, on) }
            val words = if (on) R.plurals.did_lock else R.plurals.did_unlock
            if (on) for (l in app.lists.values) if (l !== list) l.forget(ids.toSet())
            list?.without(ids.toSet(), words)
            app.say(Say(count(words, tiles.size)) { lock(tiles, !on); list?.putBack() })
            done()
            val android = asksAndroid
            if (on && take && android != null && ids.isNotEmpty()) takeOff(app, android, ids.toSet())
            val told = withContext(Dispatchers.IO) { Changes.send(app) }
            // Somebody else's photo is theirs to lock. The server said no, and it is back where it was.
            val not = if (on && told) withContext(Dispatchers.IO) { ids.count { id -> app.db.asset(id).let { it != null && it.visibility != "locked" } } } else 0
            if (not > 0 && app.said.value?.undo != null) app.say(Say(count(R.plurals.not_yours, not)))
            Changes.soon(app)
        }
    }

    private fun put(to: String, ids: List<String>) = app.into(to, ids, said = false)

    /**
     * Off the wall: from the phone into Android's own trash, after Android has asked, and from the
     * library into its trash. Both keep it for 30 days. With a no, nothing at all is done.
     */
    private fun trash(tiles: List<Tile>) {
        busy = true
        app.scope.launch {
            // With an edited photo goes its original. Otherwise that would come up in its place.
            val all = withContext(Dispatchers.IO) { app.db.withFirst(tiles) }
            val ids = all.mapNotNull { it.assetId }
            val files = withContext(Dispatchers.IO) { app.db.filesOf(all) }
            away(tiles.size, ids, files)
        }
    }

    /** Files that Cleanup found. A photo of the library goes along only when no file of it stays on the phone. */
    internal fun clear(some: List<Local>) {
        if (busy || some.isEmpty()) return
        busy = true
        app.scope.launch { away(some.size, withContext(Dispatchers.IO) { app.db.goWith(some) }, some) }
    }

    private fun away(n: Int, ids: List<String>, files: List<Local>) {
        val ask = asksAndroid?.takeIf { Build.VERSION.SDK_INT >= 30 }
        fun go() = app.scope.launch {
            withContext(Dispatchers.IO) {
                if (ask != null) app.db.trashed(files.map { it.id })
                app.db.wait(Db.TRASH, ids, Instant.now().toString())
            }
            Changes.soon(app)
            list?.without(ids.toSet(), R.plurals.did_trash)
            busy = false
            app.say(Say(count(R.plurals.did_trash, n)) { undo(ids, files.takeIf { ask != null }.orEmpty(), ask); list?.putBack() })
            done()
        }
        if (files.isEmpty()) go()
        else if (ask == null) {
            // Before Android 11 no app can put another's file into a trash. What is in the library goes there, and the file stays.
            if (ids.isEmpty()) { busy = false; app.say(Say(app.getString(R.string.delete_in_gallery))) } else go()
        } else ask.trash(files.map { Phone.uri(it.id, it.video) }, true) { yes -> if (yes) go() else busy = false }
    }

    private fun undo(ids: List<String>, files: List<Local>, ask: AsksAndroid?) {
        fun library() = app.scope.launch { withContext(Dispatchers.IO) { app.db.wait(Db.TRASH, ids, "") }; Changes.soon(app) }
        if (files.isEmpty() || ask == null) { library(); return }
        ask.trash(files.map { Phone.uri(it.id, it.video) }, false) { yes ->
            if (yes) app.scope.launch {
                withContext(Dispatchers.IO) { Backup.look(app); app.db.back(files) }
                library()
            }
        }
    }

    /** For good, and only with the server there. */
    fun go(act: Act, tiles: List<Tile>) = run(tiles) { org, ids ->
        val did = app.api.erase(org, ids)
        withContext(Dispatchers.IO) { did.done.forEach(app.db::drop); app.db.tell() }
        Triple(did, R.plurals.did_erase, null)
    }

    fun add(to: String, tiles: List<Tile>, then: () -> Unit = {}) {
        val ids = tiles.mapNotNull { it.assetId }
        val onlyHere = tiles.size - ids.size
        app.into(to, ids, said = false)
        app.say(Say(listOfNotNull(count(R.plurals.did_add, ids.size).takeIf { ids.isNotEmpty() }, count(R.plurals.only_here, onlyHere).takeIf { onlyHere > 0 }).joinToString(" ")))
        then()
        done()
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

    /** The copied edit onto each of them, one after the other; the way back takes it off all of them. */
    private fun paste(tiles: List<Tile>, crop: Boolean) {
        val edit = app.copied.value ?: return
        if (tiles.isEmpty()) return
        busy = true
        app.say(Say(app.getString(R.string.edit_saving)))
        app.scope.launch {
            val did = tiles.mapNotNull { t -> withContext(Dispatchers.IO) { Edits.paste(app, t, edit, crop) } }
            busy = false
            Changes.soon(app)
            val not = tiles.size - did.size
            app.say(Say(listOfNotNull(count(R.plurals.did_edit, did.size).takeIf { did.isNotEmpty() }, count(R.plurals.not_edited, not).takeIf { not > 0 }).joinToString(" "), if (did.isEmpty()) null else ({
                app.scope.launch { withContext(Dispatchers.IO) { for ((first, was) in did) Edits.put(app, first, was) }; Changes.soon(app) }
            })))
            done()
        }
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
            // A link to what is locked opens nothing.
            val locked = withContext(Dispatchers.IO) { tiles.any(app.db::isLocked) }
            val here = withContext(Dispatchers.IO) { tiles.mapNotNull { t -> if (t.localId != 0L) app.db.local(t.localId) else t.assetId?.takeUnless { t.editedThere }?.let(app.db::localOf) } }
            val missing = tiles.size - here.size
            if (missing > 0) return@launch app.say(Say(app.resources.getQuantityString(R.plurals.not_here, missing, missing)))
            val uris = ArrayList(here.map { Phone.uri(it.id, it.video) })
            val type = if (here.none { it.video }) "image/*" else if (here.all { it.video }) "video/*" else "*/*"
            val send = if (uris.size == 1) Intent(Intent.ACTION_SEND).setType(here[0].mime).putExtra(Intent.EXTRA_STREAM, uris[0])
            else Intent(Intent.ACTION_SEND_MULTIPLE).setType(type).putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            app.startActivity(Intent.createChooser(send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), app.getString(R.string.share)).let { if (locked) it else it.withOurs(app, tiles) }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            done()
        }
    }
}

/** Into an album, now or when there is a network. */
fun App.into(album: String, ids: List<String>, said: Boolean = true) {
    scope.launch { withContext(Dispatchers.IO) { db.wait(Db.ADD, ids, album) }; Changes.soon(this@into) }
    lists.remove("album:$album")
    if (said) say(Say(resources.getQuantityString(R.plurals.did_add, ids.size, ids.size)))
}

/** With its questions and the list of albums, which it shows by itself. */
@Composable
fun rememberActing(app: App, list: Listed? = null, album: String? = null, done: () -> Unit): Acting {
    val a = remember(app, list, album) { Acting(app, list, album) }
    val then by rememberUpdatedState(done)
    a.done = { then() }
    a.asksAndroid = LocalActivity.current as? AsksAndroid
    a.asks?.let { (act, tiles) ->
        val n = tiles.count { it.assetId != null }
        AlertDialog(
            { a.asks = null },
            title = { Text(pluralStringResource(R.plurals.ask_erase, n, n)) },
            text = { Text(stringResource(R.string.erase_more)) },
            dismissButton = { TextButton({ a.asks = null }) { Text(stringResource(R.string.cancel)) } },
            confirmButton = { TextButton({ a.asks = null; a.go(act, tiles) }) { Text(stringResource(R.string.delete)) } },
        )
    }
    a.locks?.let { tiles -> LockSheet(app, tiles.size, { a.locks = null }) { take -> a.locks = null; a.lock(tiles, on = true, take) } }
    a.sheet?.let { tiles -> IntoAlbum(app, { a.sheet = null }) { id -> a.sheet = null; a.add(id, tiles) } }
    return a
}

/** @param shared only those that others see too; a new one is nobody else's yet */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun IntoAlbum(app: App, close: () -> Unit, shared: Boolean = false, into: (String) -> Unit) = ModalBottomSheet(close, containerColor = MaterialTheme.colorScheme.background) {
    val albums by produceState<List<Album>?>(null) { value = albumsHere(app); value = try { albumsNow(app) } catch (e: Exception) { app.say(Say(app.getString(wordsFor(e)))); value } }
    var making by remember { mutableStateOf(false) }
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
        Text(stringResource(if (shared) R.string.to_shared_album else R.string.add_to_album), Modifier.padding(horizontal = EDGE, vertical = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        if (!shared) Line(stringResource(R.string.new_album), null, Icons.Plus, onClick = { making = true })
        val some = albums.orEmpty().filter { it.mayAdd && (!shared || it.shared || it.role != "owner") }
        if (shared && albums != null && some.isEmpty()) Line(stringResource(R.string.nothing_shared), faint = true)
        for (x in some) Line(x.name, albumWords(x), lead = { Cover(app, x.coverAssetId, 42) }, onClick = { into(x.id) }, end = { })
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

