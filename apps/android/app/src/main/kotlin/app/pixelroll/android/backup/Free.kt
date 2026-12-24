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
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/** A file and its checksum, worked out from its bytes just now. */
class Read(val file: Local, val sum: String)

/** @param at when the first of these was asked about, by the phone's own clock that nobody sets. */
class Checked(val go: List<Read>, val stay: Map<Stays, Int>, val at: Long) {
    /** How long it is still relied on, in milliseconds. */
    fun left(): Long = Free.GOOD_FOR - (SystemClock.elapsedRealtime() - at)
    fun old(): Boolean = left() <= 0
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
        // A few at a time: each costs a question to every storage.
        for (some in files.chunked(Api.PROVE_MOST).chunked(3)) coroutineScope { some.map { part -> async { part to ask(app, org, part) } }.awaitAll() }.forEach { (part, said) ->
            for (r in part) {
                val stays = if (said == null) Stays.UNKNOWN else stays(r.sum, r.file.size, library, said.singleOrNull { it.assetId == r.file.assetId })
                if (stays == null) go += r else why.merge(stays, 1, Int::plus)
            }
        }
        // Somebody may have signed out, or into another library, while this was asked.
        if (p.org != org || p.library != library || p.session == null || app.db.word("whose") != whose) return Checked(emptyList(), mapOf(Stays.NOT_THERE to files.size), at)
        return Checked(go, why, at)
    }

    /** Null when nobody can say. */
    private suspend fun ask(app: App, org: String, part: List<Read>): List<Proof>? =
        try { app.api.prove(org, part.map { it.file.assetId!! }.distinct()) } catch (e: CancellationException) { throw e } catch (_: ApiError) { null } catch (_: IOException) { null } catch (_: IllegalArgumentException) { null }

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
