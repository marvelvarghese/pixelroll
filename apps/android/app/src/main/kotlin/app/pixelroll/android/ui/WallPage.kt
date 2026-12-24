package app.pixelroll.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Tile
import app.pixelroll.engine.Chosen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** @param into an album photos are picked for: then a finger only picks, and the button puts them in. */
@Composable
fun WallPage(app: App, into: String? = null, photo: (String) -> Unit, open: (String) -> Unit, back: () -> Unit) {
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val tiles by produceState<List<Tile>?>(null, changed) {
        // Many changes in a row, as while the library is read the first time, are one.
        if (value != null) delay(400)
        value = withContext(Dispatchers.IO) { app.db.wall().let { all -> if (into == null) all else all.filter { it.assetId != null } } }
    }
    var chosen by rememberSaveable(stateSaver = PICKED) { mutableStateOf(Chosen()) }
    val picking = into != null || chosen.size > 0
    val acting = rememberActing(app) { chosen = Chosen() }
    val keys = remember(tiles) { lazy { tiles.orEmpty().mapTo(HashSet()) { it.key } } }
    LaunchedEffect(tiles, chosen) {
        val was = chosen
        if (tiles == null || was.size == 0) return@LaunchedEffect
        // One that was only on the phone when it was picked may be in the library by now.
        val next = withContext(Dispatchers.IO) { was.within(keys.value) { k -> if (k.startsWith("l")) k.drop(1).toLongOrNull()?.let(app.db::local)?.assetId else null } }
        // A finger may have gone on meanwhile.
        if (chosen === was) chosen = next
    }
    BackHandler(chosen.size > 0) { chosen = Chosen() }
    fun these() = tiles.orEmpty().filter { it.key in chosen }
    Column(Modifier.fillMaxSize()) {
        if (picking) Picked(chosen.size, listOf(Act.STACK).takeIf { into == null && chosen.size in 2..100 }.orEmpty(), { acting.start(it, these()) }) { if (chosen.size > 0) chosen = Chosen() else back() }
        else Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(start = EDGE, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.photos), Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            Me(app) { open("settings") }
        }
        val all = tiles
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (all != null && all.isEmpty()) Column { Nothing(app, open) } else if (all != null) Grid(app, all, chosen, picking, { chosen = it }, photo)
        }
        when {
            into != null -> Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = EDGE, vertical = 8.dp)) {
                Main(stringResource(R.string.add), chosen.size > 0 && !acting.busy) { acting.add(into, these()) { back() } }
            }
            picking -> Acts(WALL_ACTS) { acting.start(it, these()) }
            else -> Tabs("wall", open)
        }
    }
}

/** The account: a ring round it while something is being sent. */
@Composable
private fun Me(app: App, open: () -> Unit) {
    val sending by Backup.sending.collectAsStateWithLifecycle()
    val words = stringResource(R.string.settings)
    Box(Modifier.size(48.dp).clip(CircleShape).clickable(onClick = open).semantics { contentDescription = words }, Alignment.Center) {
        if (sending != null) Box(Modifier.size(42.dp).background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) { Box(Modifier.size(38.dp).background(MaterialTheme.colorScheme.background, CircleShape)) }
        Letter(app, 34)
    }
}

@Composable
fun Letter(app: App, size: Int) = Box(Modifier.size(size.dp).background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) {
    Text((app.prefs.name ?: app.prefs.email ?: "?").take(1).uppercase(), color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelLarge)
}

@Composable
private fun Nothing(app: App, open: (String) -> Unit) {
    Title(stringResource(R.string.no_photos))
    if (!app.prefs.hasStorage) Line(stringResource(R.string.add_storage), stringResource(R.string.stand_no_storage_more), Icons.Storage, onClick = { open("r2") })
    else if (!app.prefs.backup) Line(stringResource(R.string.back_up_phone), null, Icons.Up, onClick = { open("backup") })
}
