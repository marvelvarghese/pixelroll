package app.pixelroll.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import app.pixelroll.android.backup.Backup
import app.pixelroll.android.data.Phone
import app.pixelroll.android.data.Sync
import app.pixelroll.engine.Held
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking

/** What the device test sets and asks. Only adb may call it (it needs DUMP), and no release has it. */
class DebugSetup : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = App.of(context)
        val waiting = goAsync()
        thread {
            val answer = runCatching {
                when (intent.action) {
                    "setup" -> {
                        val p = app.prefs
                        app.db.belongTo("test ${intent.getStringExtra("org")}")
                        p.server = intent.getStringExtra("server")!!
                        p.org = intent.getStringExtra("org")
                        p.library = intent.getStringExtra("library")
                        p.email = "asha@example.com"
                        p.hasStorage = true
                        p.started = true
                        p.wifiOnly = false
                        p.largeCharging = false
                        p.folders = Phone(app).folders().map { it.id }.toSet()
                        // The session last, as in the app itself: a page that is open looks at the rest as soon as there is one.
                        p.held = intent.getStringExtra("session")?.let { Held(it) }
                        p.backup = intent.getBooleanExtra("backup", false)
                        Backup.plan(app)
                        "folders ${p.folders.size}"
                    }
                    "sync" -> { runBlocking { Sync.run(app.api, app.prefs.org!!, app.db) }; "library ${app.db.counts(emptySet()).library}" }
                    "state" -> app.db.counts(app.prefs.folders).let { "here ${it.onlyHere} library ${it.library} sending ${Backup.sending.value?.sent ?: -1} trouble ${app.prefs.trouble}" + app.db.waiting() }
                    else -> "?"
                }
            }.getOrElse { it.toString() }
            waiting.resultData = answer
            waiting.finish()
        }
    }
}
