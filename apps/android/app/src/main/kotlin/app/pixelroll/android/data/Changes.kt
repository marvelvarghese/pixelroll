package app.pixelroll.android.data

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.ui.Say
import app.pixelroll.engine.ApiError
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * What somebody does to photos is done here at once, and the server hears of it
 * when there is a network: in the order it was done, and each once. Nobody waits for it.
 */
object Changes {
    private val one = Mutex()
    private const val WORK = "changes"

    /** Now if that is possible, and otherwise as soon as Android finds a network, also with the app closed. */
    fun soon(app: App) {
        if (app.prefs.session == null) return
        app.scope.launch(Dispatchers.IO) { if (!all(app)) later(app) }
    }

    private fun later(app: App) {
        WorkManager.getInstance(app).enqueueUniqueWork(
            WORK, ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<SendChanges>().setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build(),
        )
    }

    /** The server is told, what was unlocked comes back to the phone, and what was edited goes to the library. */
    suspend fun all(app: App): Boolean = send(app) && PutBack.run(app) && Remade.run(app)

    /** False when something is left that can go later. */
    suspend fun send(app: App): Boolean = one.withLock {
        val org = app.prefs.org ?: return@withLock true
        app.db.join()
        while (true) {
            val all = app.db.waits(500)
            val first = all.firstOrNull() ?: return@withLock true
            if (first.what == Db.MAKE) { return@withLock make(app, org, first) ?: continue }
            // One question for all that were done together.
            val some = all.takeWhile { it.what == first.what && (it.value == first.value || (it.what == Db.TRASH && it.value.isEmpty() == first.value.isEmpty())) }
            val ids = some.map { it.asset }
            try {
                val api = app.api
                val did = when (first.what) {
                    Db.FAVOURITE -> api.favourite(org, ids, first.value == "1")
                    Db.ARCHIVE -> api.archive(org, ids, first.value == "1")
                    Db.LOCK -> api.lock(org, ids, first.value == "1")
                    Db.TRASH -> if (first.value.isEmpty()) api.restore(org, ids) else api.trash(org, ids)
                    Db.UNEDIT -> { for (id in ids) api.dropEdit(org, id, first.value.toInt()).let { now -> app.db.heard(some.filter { it.asset == id }); app.db.keep(listOf(now)) }; app.db.tell(); continue }
                    Db.ADD -> api.addToAlbum(org, first.value, ids)
                    else -> api.removeFromAlbum(org, first.value, ids)
                }
                app.db.heard(some)
                if (did.refused > 0) asTheyAre(app, org, ids - did.done.toSet())
            } catch (e: ApiError) {
                if (e.signedOut || e.passing) return@withLock e.signedOut
                // Never, whatever is tried: the photos are shown as the server has them.
                app.db.heard(some)
                asTheyAre(app, org, ids)
            } catch (_: IOException) {
                return@withLock false
            }
        }
        @Suppress("UNREACHABLE_CODE") true
    }

    /** Null once that is done; otherwise what `send` is to say. An answer that never came may have been a yes: an empty album of that name is the one. */
    private suspend fun make(app: App, org: String, w: Waiting): Boolean? = try {
        val id = (app.api.albums(org).find { it.role == "owner" && it.name == w.value && it.assetCount == 0 } ?: app.api.makeAlbum(org, w.value)).id
        app.db.made(w, id)
        app.db.join()
        null
    } catch (e: ApiError) {
        if (e.signedOut || e.passing) e.signedOut else { app.db.made(w, null); app.say(Say(app.getString(R.string.album_not_made, w.value))); null }
    } catch (_: IOException) { false }

    private suspend fun asTheyAre(app: App, org: String, ids: List<String>) {
        for (id in ids) try { app.db.keep(listOf(app.api.asset(org, id))) } catch (e: ApiError) { if (e.code == "not_found") app.db.drop(id) } catch (_: IOException) { } catch (_: IllegalArgumentException) { }
        withContext(Dispatchers.Main) { app.db.tell() }
    }
}

class SendChanges(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun doWork(): Result = if (Changes.all(App.of(applicationContext))) Result.success() else Result.retry()
}
