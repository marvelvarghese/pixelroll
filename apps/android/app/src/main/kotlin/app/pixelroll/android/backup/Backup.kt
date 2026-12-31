package app.pixelroll.android.backup

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.pixelroll.android.App
import app.pixelroll.android.data.onTestServer
import app.pixelroll.android.data.Access
import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Changes
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Sync
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.End
import app.pixelroll.engine.FileChanged
import app.pixelroll.engine.UploadEnded
import app.pixelroll.engine.Uploader
import app.pixelroll.engine.Wake
import app.pixelroll.engine.sha1
import app.pixelroll.engine.wakes
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withTimeoutOrNull

/** What is being sent just now. @param name null when it is locked: then no page and no notification says which it is */
data class Sending(val localId: Long, val video: Boolean, val name: String?, val sent: Long, val size: Long)

/**
 * The backup. Nothing of the app has to be open for it: Android starts it when a
 * photo is taken, when there is a network again, on the charger, and after the
 * phone was restarted. Android also stops it, at any moment, and the next run goes on.
 */
object Backup {
    private val now = MutableStateFlow<Sending?>(null)
    val sending: StateFlow<Sending?> = now
    private val one = Mutex()

    /** A video this large waits for the charger, unless someone asked for it now. */
    const val LARGE = 200L shl 20

    /** Turned on, by somebody who is signed in. Never on the test server: nothing leaves the phone there, whatever was chosen. */
    fun on(app: App) = app.prefs.backup && app.prefs.session != null && !onTestServer(app)

    /**
     * @param asked someone pressed "Back up now": large videos go too, and what failed is tried at once.
     * @param mayCost they said that this once it may go without Wi-Fi.
     */
    suspend fun run(app: App, asked: Boolean, mayCost: Boolean = false): End {
        val p = app.prefs
        if (!on(app) || p.library == null) return End.OFF
        // Whoever comes second leaves, and looks again: the first may be about to end.
        if (!one.tryLock()) return End.WAIT
        try {
            running = currentCoroutineContext()[Job]
            val phone = Phone(app)
            if (phone.access() == Access.NONE) { p.trouble = "access"; return End.NO_ACCESS }
            if (asked) app.db.tryAgain()
            val uploader = Uploader(app.api, p.org!!, p.library!!, p.device)
            look(app, phone)
            var wrong: String? = null
            var end = End.DONE
            coroutineScope {
                // A long video has a lane of its own: what is photographed meanwhile does not wait behind it.
                val large = launch { lane(app, phone, uploader, asked, mayCost, large = true).let { (e, w) -> if (e != End.DONE) end = e; w?.let { wrong = it } } }
                while (true) {
                    val (e, w) = lane(app, phone, uploader, asked, mayCost, large = false)
                    if (e != End.DONE) { end = e; large.cancel() }
                    w?.let { wrong = it }
                    if (withTimeoutOrNull(10_000) { large.join() } != null) break
                    look(app, phone)
                }
            }
            if (end != End.DONE) return end
            p.trouble = wrong
            p.lastRun = System.currentTimeMillis()
            try {
                Sync.run(app.api, p.org!!, app.db)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Nothing was sent, so nobody was refused until now. Any other failure is told of after a day (Sync.last).
                if (e is ApiError && e.signedOut) { p.trouble = "signin"; return End.SIGNED_OUT }
            }
            return End.DONE
        } finally {
            running = null
            one.unlock()
        }
    }

    /** Sends what is due, one after another. The word is why something did not go. */
    private suspend fun lane(app: App, phone: Phone, uploader: Uploader, asked: Boolean, mayCost: Boolean, large: Boolean): Pair<End, String?> {
        val p = app.prefs
        var wrong: String? = null
        while (true) {
            if (!p.backup) return End.OFF to null
            if (large && !asked && p.largeCharging && !charging(app)) return End.DONE to wrong
            val i = app.db.due(p.folders, if (large) LARGE else 0, if (large) Long.MAX_VALUE else LARGE, System.currentTimeMillis()) ?: return End.DONE to wrong
            if (!mayCost && p.wifiOnly && metered(app)) return End.WAIT to wrong
            try {
                val file = phone.source(i)
                whileWanted(app, i, mayCost) {
                    val sum = i.sha1 ?: sha1(file).also { app.db.hashed(i, it) }
                    if (!app.db.wasRemoved(i, sum)) app.db.sent(i, uploader.send(file, sum) { now.value = Sending(i.id, i.video, i.name.takeUnless { i.locked }, it, file.size) }.asset)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: FileChanged) {
                // Deleted, or still being written: the next look says which.
                if (phone.list().none { it.id == i.id }) app.db.gone(i.id) else app.db.failed(i, "changed", later(i.tries))
            } catch (e: ApiError) {
                if (e.signedOut) { p.trouble = "signin"; return End.SIGNED_OUT to null }
                wrong = e.code
                app.db.failed(i, e.code, later(i.tries))
                // Nothing else would go either.
                if (e.code in STORAGE) { p.trouble = e.code; return End.WAIT to wrong }
            } catch (e: UploadEnded) {
                wrong = e.code
                app.db.failed(i, e.code, later(i.tries))
            } catch (_: IOException) {
                // No network, most likely: Android calls again when there is one.
                return End.WAIT to wrong
            } catch (_: RuntimeException) {
                // Something nobody thought of, with this file: the others go all the same.
                wrong = "unexpected"
                app.db.failed(i, "unexpected", later(i.tries))
            } finally {
                now.value = null
            }
        }
    }

    /** Ends it as soon as somebody turns the backup off, leaves its folder out or wants Wi-Fi only. What was sent of it stays for later. */
    private suspend fun whileWanted(app: App, i: Local, mayCost: Boolean, send: suspend () -> Unit) = supervisorScope {
        val p = app.prefs
        val work = async { send() }
        val watch = launch { p.changes.first { !p.backup || i.folderId !in p.folders || (!mayCost && p.wifiOnly && metered(app)) }; work.cancel() }
        try {
            work.await()
        } catch (e: CancellationException) {
            currentCoroutineContext().ensureActive()
        } finally {
            watch.cancel()
        }
    }

    @Volatile private var running: Job? = null

    /** Ends what runs, waits until it has ended, and does this before anything else begins. */
    suspend fun <T> still(what: suspend () -> T): T {
        while (!one.tryLock()) { running?.cancel(); delay(20) }
        return try { what() } finally { one.unlock() }
    }

    /** What is new on the phone: only that, where Android can say, and everything where it cannot. */
    fun look(app: App, phone: Phone = Phone(app)) {
        val db = app.db
        // Nothing to be seen is not the same as nothing there.
        if (phone.access() == Access.NONE) return
        val (version, at) = phone.stand()
        val seen = db.word("media")
        // With another set of photos allowed, what is listed changes though no file did.
        val was = "$version ${phone.access()}"
        val since = seen?.substringAfterLast(' ')?.toLongOrNull().takeIf { seen?.substringBeforeLast(' ') == was && phone.access() == Access.ALL && Build.VERSION.SDK_INT >= 30 }
        if (since == at) return
        db.seen(phone.list(since), all = since == null)
        db.word("media", "$was $at")
    }

    /** Deleted files are not told apart by a look at what is new. */
    fun lookAtAll(app: App) { app.db.word("media", ""); look(app) }

    private fun later(tries: Int) = System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(minOf(24 * 60L, 5L shl minOf(tries, 9)))
    private val STORAGE = setOf("no_connections", "no_room", "quota_exceeded", "storage_full", "library_encrypted", "library_forbidden", "library_not_found")

    fun charging(c: Context) = c.getSystemService(BatteryManager::class.java).isCharging
    fun metered(c: Context): Boolean {
        val m = c.getSystemService(ConnectivityManager::class.java)
        return m.getNetworkCapabilities(m.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) != true
    }

    /** What photos that could go just now are waiting for, where that is not in this app's hands. */
    enum class Hold { NETWORK, WIFI, INTERNET, CHARGER }

    /** The first thing in the way, or null when there is none, or nothing to send. */
    fun hold(app: App): Hold? {
        val p = app.prefs
        if (!p.backup || now.value != null) return null
        val due = app.db.unsent(p.folders).filter { it.nextTry <= System.currentTimeMillis() }
        if (due.isEmpty()) return null
        val m = app.getSystemService(ConnectivityManager::class.java)
        val net = m.getNetworkCapabilities(m.activeNetwork)
        return when {
            net == null -> Hold.NETWORK
            p.wifiOnly && metered(app) -> Hold.WIFI
            // Android starts nothing by itself on a network on which it found no internet. It may be there all the same.
            !net.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) -> Hold.INTERNET
            p.largeCharging && !charging(app) && due.all { it.size > LARGE } -> Hold.CHARGER
            else -> null
        }
    }

    // When Android starts it

    /** Everything that starts the backup by itself, as the person's choices say. Safe to call often. */
    fun plan(app: App) {
        val w = WorkManager.getInstance(app)
        if (!on(app)) {
            for (n in listOf(NOW, LATER, CHARGER, OFTEN, NIGHT)) w.cancelUniqueWork(n)
            NewPhotos.stop(app)
            BackUpNow.stop(app)
            return
        }
        NewPhotos.watch(app)
        w.enqueueUniquePeriodicWork(OFTEN, ExistingPeriodicWorkPolicy.UPDATE, PeriodicWorkRequestBuilder<Run>(4, TimeUnit.HOURS).setConstraints(network(app).build()).build())
        w.enqueueUniquePeriodicWork(NIGHT, ExistingPeriodicWorkPolicy.UPDATE, PeriodicWorkRequestBuilder<Run>(1, TimeUnit.HOURS).setConstraints(network(app).setRequiresCharging(true).build()).build())
    }

    /** As soon as there is a network that may be used. */
    fun soon(app: App, then: Runnable = Runnable { }) {
        if (!on(app)) return then.run()
        val run = OneTimeWorkRequestBuilder<Run>().setConstraints(network(app).build())
            // Sent in the first seconds, where Android has that to give; else as any other work.
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS).build()
        val w = WorkManager.getInstance(app)
        val before = w.getWorkInfosForUniqueWork(NOW)
        before.addListener({
            // Behind a run that is under way. One that only waits for its next try gives way: a new photo is not to wait with it.
            val busy = runCatching { before.get() }.getOrDefault(emptyList()).any { it.state == WorkInfo.State.RUNNING }
            w.enqueueUniqueWork(NOW, if (busy) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE, run).result.addListener(then, Runnable::run)
        }, Runnable::run)
    }

    /** For every file that waits, something that comes back to it (Wakes.kt). @return whether the run itself is to be repeated. */
    fun arrange(app: App, end: End): Boolean {
        val p = app.prefs
        val w = WorkManager.getInstance(app)
        val now = System.currentTimeMillis()
        for (wake in wakes(end, app.db.unsent(p.folders), LARGE.takeIf { p.largeCharging && !charging(app) }, now)) when (wake) {
            Wake.Retry -> return true
            // `trouble` tells them; signing in and allowing the photos open the app, and that starts a run.
            Wake.Person -> Unit
            is Wake.At -> w.enqueueUniqueWork(
                LATER, ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<Run>().setConstraints(network(app).build()).setInitialDelay(wake.time - now + 1000, TimeUnit.MILLISECONDS).build(),
            )
            Wake.Charger -> w.enqueueUniqueWork(CHARGER, ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<Run>().setConstraints(network(app).setRequiresCharging(true).build()).build())
        }
        return false
    }

    private fun network(app: App) = Constraints.Builder().setRequiredNetworkType(if (app.prefs.wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
    private const val NOW = "backup"
    private const val LATER = "backup-later"
    private const val CHARGER = "backup-charger"
    private const val OFTEN = "backup-often"
    private const val NIGHT = "backup-charging"
}

/** One run of the backup by itself. */
class Run(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun doWork(): Result {
        val app = App.of(applicationContext)
        if (Backup.on(app)) NewPhotos.watch(app)
        val end = Backup.run(app, asked = false)
        // What came into the library just now may belong in an album that was made before, or was edited here.
        if (withContext(Dispatchers.IO) { app.db.waits(1).isNotEmpty() || app.db.toSend() != null }) Changes.soon(app)
        // Arranging is the last thing done: this run may itself be the one that is replaced.
        return if (Backup.arrange(app, end)) Result.retry() else Result.success()
    }
    // Asked for before Android 12, where work that is to start at once shows itself.
    override suspend fun getForegroundInfo() = Notes.foreground(applicationContext)
}
