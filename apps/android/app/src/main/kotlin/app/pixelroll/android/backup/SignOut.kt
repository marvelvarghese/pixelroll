package app.pixelroll.android.backup

import app.pixelroll.android.App
import app.pixelroll.android.data.Sync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The one way out, whoever asks for it. What runs ends first, so that nothing of
 * this account is written after it is gone. The session is the last to go: with
 * it the page changes, and the next person can come.
 */
suspend fun signOut(app: App) = withContext(Dispatchers.IO) {
    BackUpNow.stop(app)
    Backup.still {
        // Ended on the server too, where it can be reached; here in any case.
        try { withTimeoutOrNull(10_000) { app.api.logout() } } catch (e: CancellationException) { throw e } catch (_: Exception) { }
        Sync.still { app.db.leave(); app.prefs.signOut() }
        Backup.plan(app)
    }
}
