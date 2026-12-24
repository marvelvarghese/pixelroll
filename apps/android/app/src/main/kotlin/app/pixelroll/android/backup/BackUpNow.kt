package app.pixelroll.android.backup

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.PersistableBundle
import androidx.annotation.RequiresApi
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import app.pixelroll.android.App
import app.pixelroll.android.MainActivity
import app.pixelroll.android.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * "Back up now": someone pressed it with the app open. That is what Android's
 * user-initiated jobs are for, and before Android 14 a foreground service. The
 * backup that runs by itself uses neither (docs/architecture.md).
 */
@SuppressLint("SpecifyJobSchedulerIdRange") // App.workManagerConfiguration does.
object BackUpNow {
    private const val JOB = 14
    private const val WORK = "asked"
    const val MAY_COST = "may-cost"

    /** Whether it would go over a line that may cost, which "Only on Wi-Fi" is there to prevent: then the person is asked first. */
    fun wouldCost(app: App) = app.prefs.wifiOnly && Backup.metered(app) && app.getSystemService(ConnectivityManager::class.java).activeNetwork != null

    /** @param mayCost they said so this once; otherwise "Only on Wi-Fi" holds, and it waits for one. */
    fun start(app: App, mayCost: Boolean = false) {
        val anyNetwork = mayCost || !app.prefs.wifiOnly
        if (Build.VERSION.SDK_INT >= 34) schedule(app, mayCost, anyNetwork)
        else WorkManager.getInstance(app).enqueueUniqueWork(
            WORK, ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<Asked>().setInputData(workDataOf(MAY_COST to mayCost))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(if (anyNetwork) NetworkType.CONNECTED else NetworkType.UNMETERED).build()).build(),
        )
    }
    fun stop(app: App) {
        app.getSystemService(JobScheduler::class.java).cancel(JOB)
        WorkManager.getInstance(app).cancelUniqueWork(WORK)
    }

    @RequiresApi(34)
    private fun schedule(app: App, mayCost: Boolean, anyNetwork: Boolean) {
        val need = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).apply { if (!anyNetwork) addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) }.build()
        val job = JobInfo.Builder(JOB, ComponentName(app, BackUpNowJob::class.java)).setUserInitiated(true).setExtras(PersistableBundle().apply { putBoolean(MAY_COST, mayCost) }).setRequiredNetwork(need)
            .setEstimatedNetworkBytes(0, JobInfo.NETWORK_BYTES_UNKNOWN.toLong()).build()
        app.getSystemService(JobScheduler::class.java).schedule(job)
    }
}

class BackUpNowJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var work: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        if (Build.VERSION.SDK_INT < 34) return false
        val app = App.of(this)
        fun show(s: Sending?) = setNotification(params, Notes.BACKUP, Notes.sending(this, s), JOB_END_NOTIFICATION_POLICY_REMOVE)
        show(null)
        work = scope.launch {
            val notes = launch { while (true) { show(Backup.sending.value); delay(1000) } }
            val end = Backup.run(app, asked = true, params.extras.getBoolean(BackUpNow.MAY_COST))
            notes.cancel()
            jobFinished(params, Backup.arrange(app, end))
        }
        return true
    }

    /** The network went, or someone pressed stop. What was sent stays, and the next run goes on. */
    override fun onStopJob(params: JobParameters): Boolean {
        work?.cancel()
        return Build.VERSION.SDK_INT >= 31 && params.stopReason != JobParameters.STOP_REASON_USER
    }

    override fun onDestroy() { scope.cancel(); super.onDestroy() }
}

/** The same before Android 14. */
class Asked(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun doWork(): Result {
        setForeground(getForegroundInfo())
        val app = App.of(applicationContext)
        return if (Backup.arrange(app, Backup.run(app, asked = true, inputData.getBoolean(BackUpNow.MAY_COST, false)))) Result.retry() else Result.success()
    }
    override suspend fun getForegroundInfo() = Notes.foreground(applicationContext)
}

object Notes {
    const val BACKUP = 1

    fun sending(c: Context, s: Sending?): Notification = Notification.Builder(c, App.BACKUP_CHANNEL)
        .setSmallIcon(R.drawable.ic_note)
        .setContentTitle(c.getString(R.string.backing_up))
        .setContentText(s?.name)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setProgress(1000, if (s == null || s.size == 0L) 0 else (s.sent * 1000 / s.size).toInt(), s == null)
        .setContentIntent(PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .build()

    /** Only before Android 14, so it needs no type, and Google Play no declaration of one. */
    fun foreground(c: Context) = ForegroundInfo(BACKUP, sending(c, Backup.sending.value))

    fun clear(c: Context) = c.getSystemService(NotificationManager::class.java).cancel(BACKUP)
}
