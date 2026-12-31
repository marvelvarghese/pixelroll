package app.pixelroll.android.backup

import android.os.SystemClock
import app.pixelroll.android.App
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Phone
import app.pixelroll.engine.Api
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.FileChanged
import app.pixelroll.engine.Proof
import app.pixelroll.engine.Stays
import app.pixelroll.engine.sha1
import app.pixelroll.engine.stays
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/** A file and its checksum, worked out from its bytes just now. */
class Read(val file: Local, val sum: String)

/**
 * @param at when the first of these was asked about, by the phone's own clock that nobody sets
 * @param later those there was no time to ask about. Nothing is wrong with them: they are the next.
 */
class Checked(val go: List<Read>, val stay: Map<Stays, Int>, val at: Long, val later: List<Read> = emptyList()) {
    /** How long it is still relied on, in milliseconds. */
    fun left(): Long = Free.GOOD_FOR - (SystemClock.elapsedRealtime() - at)
    fun old(): Boolean = left() <= 0
    /**
     * Waits for [answer] as long as this is relied on; true if it came. By looks a
     * second apart: one long wait stands still while the phone sleeps, and goes on after it.
     */
    suspend fun meanwhile(answer: Deferred<Unit>): Boolean {
        while (!answer.isCompleted) {
            if (old()) return false
            withTimeoutOrNull(minOf(left(), 1000).coerceAtLeast(1)) { answer.await() }
        }
        return true
    }
}

/**
 * Making room on the phone. A file may go when it is, byte for byte, what the
 * library has, and the server has just found every copy its rules ask for.
 * Nothing here deletes anything: Android asks the person, and does it.
 */
object Free {
    /** Android asks once for all of these. More would take longer to check than what was found out stays true. */
    const val AT_ONCE = 500
    /** So long an answer is relied on. Then it is asked again. */
    const val GOOD_FOR = 90_000L
    /** So long the server is asked, waiting where it says so. Any longer, and too little of `GOOD_FOR` would be left to answer Android. */
    const val ASK_FOR = 45_000L
    /** For tests, where nobody waits. */
    internal var pause: suspend (Long) -> Unit = { delay(it) }
    /** What was taken before is looked at; with the newest kept, that is a month ago. */
    fun before(keepNew: Boolean): Long = if (keepNew) System.currentTimeMillis() - 30L * 24 * 3600 * 1000 else Long.MAX_VALUE

    /** Reads each file whole. One that is not what was sent, or cannot be read, stays. */
    suspend fun read(app: App, files: List<Local>, done: (Int) -> Unit = { }): Pair<List<Read>, Map<Stays, Int>> {
        val phone = Phone(app)
        // Android would hand over the photos without their place, and what is asked to go is the file that has it.
        if (!phone.placesKept()) return emptyList<Read>() to mapOf(Stays.PLACE to files.size).filterValues { it > 0 }
        val changed = HashMap<Stays, Int>()
        val read = ArrayList<Read>()
        for ((n, f) in files.withIndex()) {
            done(n)
            val sum = try { sha1(phone.source(f)) } catch (e: CancellationException) { throw e } catch (_: FileChanged) { null } catch (_: IOException) { null } catch (_: RuntimeException) { null }
            if (sum == null || sum != f.sha1 || f.assetId == null || Backup.sending.value?.localId == f.id) changed.merge(Stays.CHANGED, 1, Int::plus) else read += Read(f, sum)
        }
        done(files.size)
        return read to changed
    }

    /** Asks the server about each, now. */
    suspend fun prove(app: App, files: List<Read>): Checked {
        val p = app.prefs
        val (org, library, who) = Triple(p.org, p.library, p.session != null)
        val at = SystemClock.elapsedRealtime()
        if (org == null || library == null || !who) return Checked(emptyList(), mapOf(Stays.NOT_THERE to files.size), at)
        val whose = app.db.word("whose")
        val why = HashMap<Stays, Int>()
        val go = ArrayList<Read>()
        val later = ArrayList<Read>()
        val gate = Mutex()
        // A few at a time: each costs a question to every storage.
        for (some in files.chunked(Api.PROVE_MOST).chunked(3)) coroutineScope { some.map { part -> async { part to ask(app, org, part, at + ASK_FOR, gate) } }.awaitAll() }.forEach { (part, answer) ->
            val said = (answer as? Answer.Said)?.proofs
            if (answer == Answer.NoTime) later += part
            else for (r in part) {
                val stays = if (said == null) Stays.UNKNOWN else stays(r.sum, r.file.size, library, said.singleOrNull { it.assetId == r.file.assetId })
                if (stays == null) go += r else why.merge(stays, 1, Int::plus)
            }
        }
        // Somebody may have signed out, or into another library, while this was asked.
        if (p.org != org || p.library != library || p.session == null || app.db.word("whose") != whose) return Checked(emptyList(), mapOf(Stays.NOT_THERE to files.size), at)
        return Checked(go, why, at, later)
    }

    private sealed interface Answer {
        class Said(val proofs: List<Proof>) : Answer
        /** Nobody can say. */
        data object Nothing : Answer
        /** The server wants to be asked more slowly, and what was found out first would be too old by then. */
        data object NoTime : Answer
    }

    private suspend fun ask(app: App, org: String, part: List<Read>, until: Long, gate: Mutex): Answer {
        while (true) {
            if (SystemClock.elapsedRealtime() >= until) return Answer.NoTime
            try {
                return Answer.Said(app.api.prove(org, part.map { it.file.assetId!! }.distinct()))
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                // Too many questions says nothing about a photo. One waits at a time: together they would all come back at once.
                if (e.status != 429) return Answer.Nothing
                gate.withLock { pause(minOf((e.after ?: 5).coerceAtLeast(1) * 1000, maxOf(1, until - SystemClock.elapsedRealtime()))) }
            } catch (_: IOException) {
                return Answer.Nothing
            } catch (_: IllegalArgumentException) {
                return Answer.Nothing
            }
        }
    }

    /** Of these, the files that are still as they were read: looked up right before Android is asked. */
    fun asRead(app: App, files: List<Read>): List<Read> {
        val now = Phone(app).list().associateBy { it.id }
        return files.filter { r -> now[r.file.id]?.let { it.size == r.file.size && it.modified == r.file.modified && it.video == r.file.video } == true }
    }

    /** After Android has asked: which of them are gone from the phone. They are in the library as before. */
    fun gone(app: App, files: List<Read>): List<Read> {
        Backup.lookAtAll(app)
        val left = Phone(app).list().mapTo(HashSet()) { it.id }
        return files.filter { it.file.id !in left }
    }
}
