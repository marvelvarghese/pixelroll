package app.pixelroll.android.backup

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.provider.MediaStore
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.pixelroll.android.App
import app.pixelroll.android.data.Access
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Sync
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.FileChanged
import app.pixelroll.engine.UploadEnded
import app.pixelroll.engine.Uploader
import app.pixelroll.engine.sha1
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withTimeoutOrNull

/** What is being sent just now. */
data class Sending(val localId: Long, val video: Boolean, val name: String, val sent: Long, val size: Long)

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

    enum class End { DONE, WAIT, SIGNED_OUT }

    /** @param asked someone pressed "Back up now": large videos go too, and what failed is tried at once. */
    suspend fun run(app: App, asked: Boolean): End {
        val p = app.prefs
        if (!p.backup || p.session == null || p.library == null) return End.DONE
        // Whoever comes second leaves: the one that runs looks for new photos until there are none.
        if (!one.tryLock()) return End.DONE
        try {
            val phone = Phone(app)
            if (phone.access() == Access.NONE) { p.trouble = "access"; return End.DONE }
            if (asked) app.db.tryAgain()
            val uploader = Uploader(app.api, p.org!!, p.library!!, p.device)
            look(app, phone)
            var wrong: String? = null
            var end = End.DONE
            coroutineScope {
                // A long video has a lane of its own: what is photographed meanwhile does not wait behind it.
                val large = launch { lane(app, phone, uploader, asked, large = true).let { (e, w) -> if (e != End.DONE) end = e; w?.let { wrong = it } } }
                while (true) {
                    val (e, w) = lane(app, phone, uploader, asked, large = false)
                    if (e != End.DONE) { end = e; large.cancel() }
                    w?.let { wrong = it }
                    if (withTimeoutOrNull(10_000) { large.join() } != null) break
                    look(app, phone)
                }
            }
            if (end != End.DONE) return end
            p.trouble = wrong
            p.lastRun = System.currentTimeMillis()
            runCatching { Sync.run(app.api, p.org!!, app.db) }.onFailure { if (it is CancellationException) throw it }
            return End.DONE
        } finally {
            one.unlock()
        }
    }

    /** Sends what is due, one after another. The word is why something did not go. */
    private suspend fun lane(app: App, phone: Phone, uploader: Uploader, asked: Boolean, large: Boolean): Pair<End, String?> {
        val p = app.prefs
        var wrong: String? = null
        while (true) {
            if (large && !asked && p.largeCharging && !charging(app)) return End.DONE to wrong
            val i = app.db.due(p.folders, if (large) LARGE else 0, if (large) Long.MAX_VALUE else LARGE, System.currentTimeMillis()) ?: return End.DONE to wrong
            if (!asked && p.wifiOnly && metered(app)) return End.WAIT to wrong
            try {
                val file = phone.source(i)
                val sum = i.sha1 ?: sha1(file).also { app.db.hashed(i, it) }
                val done = uploader.send(file, sum) { now.value = Sending(i.id, i.video, i.name, it, file.size) }
                app.db.sent(i, done.asset)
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
            } finally {
                now.value = null
            }
        }
    }

    /** What is new on the phone: only that, where Android can say, and everything where it cannot. */
    fun look(app: App, phone: Phone = Phone(app)) {
        val db = app.db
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

    // When Android starts it

    /** Everything that starts the backup by itself, as the person's choices say. Safe to call often. */
    fun plan(app: App) {
        val w = WorkManager.getInstance(app)
        if (!app.prefs.backup || app.prefs.session == null) {
            for (n in listOf(NOW, WATCH, OFTEN, NIGHT)) w.cancelUniqueWork(n)
            return
        }
        watch(app, ExistingWorkPolicy.KEEP)
        w.enqueueUniquePeriodicWork(OFTEN, ExistingPeriodicWorkPolicy.UPDATE, PeriodicWorkRequestBuilder<Run>(4, TimeUnit.HOURS).setConstraints(network(app).build()).build())
        w.enqueueUniquePeriodicWork(NIGHT, ExistingPeriodicWorkPolicy.UPDATE, PeriodicWorkRequestBuilder<Run>(1, TimeUnit.HOURS).setConstraints(network(app).setRequiresCharging(true).build()).build())
    }

    /** As soon as there is a network that may be used. */
    fun soon(app: App) {
        if (!app.prefs.backup || app.prefs.session == null) return
        val run = OneTimeWorkRequestBuilder<Run>().setConstraints(network(app).build())
            // Sent in the first seconds, where Android has that to give; else as any other work.
            .setExpedited(androidx.work.OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build()
        WorkManager.getInstance(app).enqueueUniqueWork(NOW, ExistingWorkPolicy.APPEND_OR_REPLACE, run)
    }

    /** Android calls once when MediaStore changes, so each call asks for the next. */
    internal fun watch(app: App, policy: ExistingWorkPolicy) {
        val on = Constraints.Builder()
            .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
            .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
            .setTriggerContentUpdateDelay(1, TimeUnit.SECONDS)
            .setTriggerContentMaxDelay(10, TimeUnit.SECONDS)
        WorkManager.getInstance(app).enqueueUniqueWork(WATCH, policy, OneTimeWorkRequestBuilder<Watch>().setConstraints(on.build()).build())
    }

    private fun network(app: App) = Constraints.Builder().setRequiredNetworkType(if (app.prefs.wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
    private const val NOW = "backup"
    private const val WATCH = "new-photos"
    private const val OFTEN = "backup-often"
    private const val NIGHT = "backup-charging"
}

/** One run of the backup by itself. */
class Run(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun doWork(): Result = when (Backup.run(App.of(applicationContext), asked = false)) {
        Backup.End.WAIT -> Result.retry()
        else -> Result.success()
    }
    // Asked for before Android 12, where work that is to start at once shows itself.
    override suspend fun getForegroundInfo() = Notes.foreground(applicationContext)
}

/** A photo was taken, or something else changed among them. */
class Watch(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun doWork(): Result {
        val app = App.of(applicationContext)
        Backup.soon(app)
        Backup.watch(app, ExistingWorkPolicy.APPEND_OR_REPLACE)
        return Result.success()
    }
}
