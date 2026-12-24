package app.pixelroll.android

import app.pixelroll.android.data.Local
import app.pixelroll.android.data.Sync
import app.pixelroll.engine.Api
import app.pixelroll.engine.httpClient
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/** The app's copy of the library against the real photos-worker: a server that is made up answers what we believe. scripts/live.mjs starts it and runs this. */
@RunWith(RobolectricTestRunner::class)
class LiveSyncTest {
    private val server = System.getenv("PIXELROLL_LIBRARY").orEmpty()

    @Test fun `read anew, it knows of every photo that was sent, wherever it is now`() = runBlocking<Unit> {
        assumeTrue(server.isNotEmpty())
        val db = (RuntimeEnvironment.getApplication() as App).db
        val api = Api(server, httpClient()) { "usr_owner" }
        val org = api.organizations().single().id
        Sync.run(api, org, db)
        val all = db.wall()
        assertTrue("${all.size}", all.size > 100)
        val (stays, archived, trashed, erased) = all.takeLast(4).map { db.asset(it.assetId!!)!! }
        listOf(stays, archived, trashed, erased).forEachIndexed { n, a ->
            val l = Local(n + 1L, false, "c", "Camera", "$n.jpg", "image/jpeg", 10, 1, n + 1L, 0, 1, 1)
            db.seen(listOf(l), all = false)
            db.hashed(l, "sum$n")
            db.sent(l, a)
        }
        api.archive(org, listOf(archived.id), true)
        api.trash(org, listOf(trashed.id, erased.id))
        api.erase(org, listOf(erased.id))

        // As after signing in again, or when the feed starts anew.
        db.leave()
        Sync.run(api, org, db)
        assertEquals(listOf<String?>(stays.id, archived.id, trashed.id, null), (1L..4).map { db.local(it)!!.assetId })
        assertEquals("archive", db.asset(archived.id)!!.visibility)
        assertTrue(db.asset(trashed.id)!!.trashedAt != null)
        assertEquals("the erased one is only on the phone", listOf(4L), db.wall().filter { it.assetId == null }.map { it.localId })
        assertEquals(all.size - 2, db.wall().size)
        // It came to its end, so the next time only what changed is read.
        assertTrue(!db.word("cursor:$org").isNullOrEmpty())
        api.restore(org, listOf(trashed.id))
        Sync.run(api, org, db)
        assertEquals(all.size - 1, db.wall().size)
    }
}
