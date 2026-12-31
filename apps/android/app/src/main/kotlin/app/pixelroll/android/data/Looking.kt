package app.pixelroll.android.data

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.pixelroll.android.App
import app.pixelroll.android.MainActivity
import app.pixelroll.android.R
import app.pixelroll.android.ui.CLEANUP
import app.pixelroll.android.ui.Cleaning
import app.pixelroll.android.ui.OPENS
import app.pixelroll.engine.FileChanged
import app.pixelroll.engine.SmallPicture
import app.pixelroll.engine.Tidying
import app.pixelroll.engine.sha1
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext

/**
 * Looks into each picture on the phone once, for what Cleanup asks: how sharp it is, and a small
 * picture of it to compare with those beside it. It is done while the phone charges, or while
 * somebody has that page open. Nothing of it leaves the phone.
 */
object Looking {
    private val one = Mutex()
    private val now = MutableStateFlow<Int?>(null)
    /** How many are left, while it looks. */
    val left: StateFlow<Int?> = now
    private const val WORK = "looking"
    private const val LONG = 512

    fun plan(app: App) {
        if (!Cleaning.POSSIBLE) return
        WorkManager.getInstance(app).enqueueUniquePeriodicWork(
            WORK, ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<LookThrough>(12, TimeUnit.HOURS).setConstraints(Constraints.Builder().setRequiresCharging(true).build()).build(),
        )
    }

    /** Goes on where it was stopped, the newest first. Whoever comes second leaves. @return whether all of it is done */
    suspend fun run(app: App): Boolean {
        if (!Cleaning.POSSIBLE || Phone(app).access() == Access.NONE || !one.tryLock()) return false
        try {
            withContext(Dispatchers.IO) { sums(app); pictures(app) }
            return true
        } finally {
            now.value = null
            one.unlock()
        }
    }

    /** Only of those that are as large as another: a file of a size of its own is the same as none. */
    private suspend fun sums(app: App) {
        val phone = Phone(app)
        val some = app.db.sameSize()
        now.value = app.db.leftToLook()
        for (f in some) {
            currentCoroutineContext().ensureActive()
            try { app.db.hashed(f, sha1(phone.source(f))) } catch (e: CancellationException) { throw e } catch (_: FileChanged) { } catch (_: IOException) { } catch (_: RuntimeException) { }
        }
    }
    private suspend fun pictures(app: App) {
        while (true) {
            val some = app.db.toLook(40)
            if (some.isEmpty()) return
            app.db.lookedAt(some.map { currentCoroutineContext().ensureActive(); look(app, it) })
            now.value = app.db.leftToLook()
        }
    }

    private fun look(app: App, f: Local): Looked = try {
        val b = ImageDecoder.decodeBitmap(ImageDecoder.createSource(app.contentResolver, Phone.uri(f.id, false))) { d, about, _ ->
            val k = min(1f, LONG.toFloat() / max(about.size.width, about.size.height))
            d.setTargetSize(max(1, (about.size.width * k).roundToInt()), max(1, (about.size.height * k).roundToInt()))
            d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            d.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
        }
        seen(f, b).also { b.recycle() }
    } catch (_: IOException) { Looked(f, null, null) } catch (_: RuntimeException) { Looked(f, null, null) } catch (_: OutOfMemoryError) { Looked(f, null, null) }

    internal fun seen(f: Local, b: Bitmap): Looked {
        val (w, h) = b.width to b.height
        val p = IntArray(w * h).also { b.getPixels(it, 0, w, 0, 0, w, h) }
        val sum = LongArray(3)
        val light = IntArray(p.size) { i ->
            val (r, g, l) = Triple(p[i] shr 16 and 255, p[i] shr 8 and 255, p[i] and 255)
            sum[0] += r; sum[1] += g; sum[2] += l
            (299 * r + 587 * g + 114 * l + 500) / 1000
        }
        return Looked(f, SmallPicture(small(light, w, h), IntArray(3) { (sum[it] / p.size).toInt() }), Tidying.sharpness(light, w, h))
    }
    /** Each of 16 × 16 parts, as light as it is on the whole. */
    private fun small(light: IntArray, w: Int, h: Int): IntArray {
        val n = SmallPicture.SIDE
        return IntArray(n * n) { i ->
            val (x0, y0) = (i % n) * w / n to (i / n) * h / n
            val (x1, y1) = max(x0 + 1, (i % n + 1) * w / n) to max(y0 + 1, (i / n + 1) * h / n)
            var s = 0L
            for (y in y0 until min(h, y1)) for (x in x0 until min(w, x1)) s += light[y * w + x]
            (s / max(1, (min(h, y1) - y0) * (min(w, x1) - x0))).toInt()
        }
    }

    /** Says that there is much to clean up: once a week at most, and never where that is switched off. */
    internal fun nudge(app: App, at: Long = System.currentTimeMillis()): Boolean {
        val notes = app.getSystemService(NotificationManager::class.java)
        if (!app.prefs.nudges || !notes.areNotificationsEnabled()) return false
        val n = Cleaning.find(app, at)?.count ?: return false
        if (!Tidying.worthANudge(n, at, app.prefs.nudged.takeIf { it > 0 })) return false
        app.prefs.nudged = at
        notes.notify(NOTE, Notification.Builder(app, App.CLEANUP_CHANNEL).setSmallIcon(R.drawable.ic_note).setAutoCancel(true)
            .setContentTitle(app.resources.getQuantityString(R.plurals.look_through, n, n)).setContentText(app.getString(R.string.cleanup_what))
            .setContentIntent(PendingIntent.getActivity(app, NOTE, Intent(app, MainActivity::class.java).putExtra(OPENS, CLEANUP).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)).build())
        return true
    }
    private const val NOTE = 2
}

/** While the phone charges. Android stops it after ten minutes, and it goes on the next time. */
class LookThrough(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun doWork(): Result {
        val app = App.of(applicationContext)
        val done = Looking.run(app)
        if (done) withContext(Dispatchers.IO) { Looking.nudge(app) }
        return Result.success()
    }
}
