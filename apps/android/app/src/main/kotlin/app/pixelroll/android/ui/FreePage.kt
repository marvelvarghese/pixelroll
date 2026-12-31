package app.pixelroll.android.ui

import android.net.Uri
import android.text.format.Formatter
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.backup.Free
import app.pixelroll.android.backup.Read
import app.pixelroll.android.data.onTestServer
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Phone
import app.pixelroll.engine.Stays
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Android's question before files are deleted. This app cannot delete them without it. */
interface AsksAndroid {
    fun ask(files: List<Uri>, then: () -> Unit)
    /** Into Android's own trash, or out of it again. `then` is told whether somebody agreed. */
    fun trash(files: List<Uri>, into: Boolean, then: (Boolean) -> Unit) = then(false)
    /** Nobody answered, and what was found out may no longer be true. `then` is called all the same. */
    fun takeBack()
}

internal sealed interface Step {
    data object Before : Step
    data class Checking(val n: Int, val of: Int) : Step
    data object Asking : Step
    data class After(val bytes: Long, val stay: Map<Stays, Int>, val later: Int) : Step
}

/** @param gone those that left the phone just now @param stay why others did not @param later those there was no time to ask about */
internal class Freed(val gone: List<Read>, val stay: Map<Stays, Int>, val later: Set<Long>)

/** Checks each file and its copies, asks Android, and sees what went. Every file that this app takes off a phone goes this way. */
internal suspend fun freeUp(app: App, android: AsksAndroid, some: List<Local>, step: (Step) -> Unit): Freed {
    val stay = HashMap<Stays, Int>()
    fun stays(more: Map<Stays, Int>) = more.forEach { (k, n) -> stay.merge(k, n, Int::plus) }
    step(Step.Checking(0, some.size))
    val (read, changedMeanwhile) = withContext(Dispatchers.IO) { Free.read(app, some) { step(Step.Checking(it, some.size)) } }
    stays(changedMeanwhile)
    var ready = read
    var gone = emptyList<Read>()
    val later = HashSet<Long>()
    // An answer is good for a minute and a half. Nobody is asked, or left with a question, on an older one.
    for (round in 1..3) {
        val checked = withContext(Dispatchers.IO) { Free.prove(app, ready) }
        stays(checked.stay)
        checked.later.mapTo(later) { it.file.id }
        ready = withContext(Dispatchers.IO) { Free.asRead(app, checked.go) }
        stays(mapOf(Stays.CHANGED to checked.go.size - ready.size).filterValues { it > 0 })
        if (ready.isEmpty()) break
        if (checked.old()) { step(Step.Checking(some.size, some.size)); continue }
        step(Step.Asking)
        val answer = CompletableDeferred<Unit>()
        android.ask(ready.map { Phone.uri(it.file.id, it.file.video) }) { answer.complete(Unit) }
        // This page can go away under the question, as when the session has ended: then nobody would wait for the answer.
        val inTime = try { checked.meanwhile(answer) } catch (e: CancellationException) { android.takeBack(); throw e }
        val closed = inTime || run { android.takeBack(); withTimeoutOrNull(10_000) { answer.await() } != null }
        gone = withContext(Dispatchers.IO) { Free.gone(app, ready) }
        // One that would not go away is left alone: no second question goes over it.
        if (inTime || !closed || gone.isNotEmpty()) break
        step(Step.Checking(some.size, some.size))
    }
    return Freed(gone, stay, later)
}

/** The phone's files go; the photos stay in the library and on the wall. Only somebody on this page can start it. */
@Composable
fun FreePage(app: App, android: AsksAndroid?, back: () -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val changed by app.db.changes.collectAsStateWithLifecycle()
    val prefs by app.prefs.changes.collectAsStateWithLifecycle()
    // What stayed is not looked at again while this page is open: the next ones are.
    var seen by remember { mutableStateOf(emptySet<Long>()) }
    // What Cleanup offers is not counted here too: there the photo goes, and here only its file.
    val found by produceState<Pair<List<Local>, Int>?>(null, changed, prefs, seen) {
        value = withContext(Dispatchers.IO) {
            val there = Cleaning.find(app)?.offered.orEmpty().toSet()
            app.db.safeHere(Free.before(app.prefs.keepNew)).filter { it.id !in seen }.partition { "l${it.id}" !in there }.let { (here, more) -> here to more.size }
        }
    }
    val files = found?.first
    var step by remember { mutableStateOf<Step>(Step.Before) }

    fun go(some: List<Local>) = scope.launch {
        val f = freeUp(app, android!!, some) { step = it }
        seen = seen + some.map { it.id }.filter { it !in f.later }
        step = Step.After(f.gone.sumOf { it.file.size }, f.stay, f.later.size)
    }

    val all = files
    val some = all?.take(Free.AT_ONCE).orEmpty()
    fun size(n: Long) = Formatter.formatShortFileSize(c, n)
    Page(stringResource(R.string.free_up), back, bottom = {
        val s = step
        if (all.isNullOrEmpty() || android == null || onTestServer(app)) Unit
        else if (s is Step.Before) Main(stringResource(R.string.free_up)) { go(some) }
        else if (s is Step.After) Main(stringResource(R.string.go_on)) { go(some) }
    }) {
        TestOnly(app)
        when (val s = step) {
            is Step.Before -> if (all != null) {
                if (all.isEmpty()) Title(stringResource(R.string.free_none), stringResource(R.string.free_none_more))
                else Title(stringResource(R.string.free_size, pluralStringResource(R.plurals.items, all.size, number(all.size)), size(all.sumOf { it.size })), stringResource(R.string.free_more))
                Choice(stringResource(R.string.keep_new), app.prefs.keepNew) { app.prefs.keepNew = it }
                found?.second?.let { n -> if (n > 0) Line(pluralStringResource(R.plurals.free_in_cleanup, n, number(n)), faint = true) }
                if (all.size > Free.AT_ONCE) Line(stringResource(R.string.free_some, number(Free.AT_ONCE)), faint = true)
            }
            is Step.Checking -> {
                Title(stringResource(R.string.free_reading), stringResource(R.string.progress, number(s.n), number(s.of)))
                LinearProgressIndicator({ if (s.of == 0) 0f else s.n.toFloat() / s.of }, Modifier.fillMaxWidth().padding(horizontal = EDGE, vertical = 12.dp))
            }
            Step.Asking -> Title(stringResource(R.string.free_asking))
            is Step.After -> {
                Title(if (s.bytes > 0) stringResource(R.string.freed, size(s.bytes)) else stringResource(R.string.freed_none), if (s.bytes > 0) stringResource(R.string.free_more) else null)
                for ((why, n) in s.stay) if (why == Stays.PLACE) Line(stringResource(R.string.stays_place), null, Icons.Alert)
                else Line(pluralStringResource(when (why) { Stays.COPIES -> R.plurals.stays_copies; Stays.CHANGED -> R.plurals.stays_changed; Stays.NOT_THERE -> R.plurals.stays_not_there; else -> R.plurals.stays_unknown }, n, number(n)), null, Icons.Phone)
                if (s.later > 0) Line(pluralStringResource(R.plurals.free_later, s.later, number(s.later)), null, Icons.Wait)
            }
        }
    }
}
