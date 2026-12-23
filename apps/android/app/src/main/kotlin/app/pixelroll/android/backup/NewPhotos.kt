package app.pixelroll.android.backup

import android.annotation.SuppressLint
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import app.pixelroll.android.App
import java.util.concurrent.TimeUnit

/**
 * Android's word that a photo was taken, also while nothing of the app runs.
 *
 * It is a job of our own and not WorkManager's. When somebody swipes the app away,
 * WorkManager takes it for a force-stop at its next start, plans all its work anew,
 * and with that drops the very call it was started for: the photo would wait for
 * the next run by the clock (seen with WorkManager 2.12.0; scripts/device.mjs).
 */
@SuppressLint("SpecifyJobSchedulerIdRange") // App.workManagerConfiguration does.
object NewPhotos {
    private const val JOB = 15

    /** Android calls once, so each call asks for the next. Does nothing if it is asked for already. */
    fun watch(c: Context, again: Boolean = false) {
        val jobs = c.getSystemService(JobScheduler::class.java)
        if (!again && jobs.getPendingJob(JOB) != null) return
        jobs.schedule(
            JobInfo.Builder(JOB, ComponentName(c, NewPhotosJob::class.java))
                .addTriggerContentUri(on(MediaStore.Images.Media.EXTERNAL_CONTENT_URI))
                .addTriggerContentUri(on(MediaStore.Video.Media.EXTERNAL_CONTENT_URI))
                .setTriggerContentUpdateDelay(TimeUnit.SECONDS.toMillis(1))
                .setTriggerContentMaxDelay(TimeUnit.SECONDS.toMillis(10))
                .build(),
        )
    }
    fun stop(c: Context) = c.getSystemService(JobScheduler::class.java).cancel(JOB)

    private fun on(uri: Uri) = JobInfo.TriggerContentUri(uri, JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS)
}

class NewPhotosJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val app = App.of(this)
        if (!app.prefs.backup) return false
        // The next call first: what is taken from here on belongs to it.
        NewPhotos.watch(this, again = true)
        Backup.soon(app) { jobFinished(params, false) }
        return true
    }
    override fun onStopJob(params: JobParameters) = false
}

/** Android forgets that job when the phone is restarted or the app is updated. */
class Restarted : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val app = App.of(context)
        val waiting = goAsync()
        Backup.plan(app)
        // What was taken while nobody listened.
        Backup.soon(app) { waiting.finish() }
    }
}
