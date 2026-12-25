package app.pixelroll.android

import android.database.sqlite.SQLiteDatabase
import app.pixelroll.android.data.Db
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Copies
import app.pixelroll.engine.Stack
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class DbTest {
    private val app get() = RuntimeEnvironment.getApplication()
    private fun photo(n: Int, stack: Stack? = null) = Asset("ast_$n", "lib_1", "usr_1", "image", "image/jpeg", 7, takenAt = "2026-12-24T10:00:0${n}Z", replicaState = "ok", copies = Copies(1, 1), stack = stack)

    @Test fun `of a stack one is shown, and all the others when that one is not`() {
        val db = Db(app) { "lib_1" }
        val stack = Stack("stk_1", "ast_2", 3)
        db.keep((1..3).map { photo(it, stack) } + photo(4))
        fun wall() = db.wall().map { it.assetId }
        assertEquals(listOf("ast_4", "ast_2"), wall())
        assertEquals("all of them are in the library", 4, db.counts(emptySet()).library)
        assertEquals("the one that stands for it first", listOf("ast_2", "ast_1", "ast_3"), db.stack("ast_3").map { it.id })
        db.change(listOf("ast_2")) { it.copy(trashedAt = "2026-12-24T11:00:00Z") }
        assertEquals(listOf("ast_4", "ast_3", "ast_1"), wall())
        db.change(listOf("ast_2")) { it.copy(trashedAt = null) }
        db.change(listOf("ast_1", "ast_2", "ast_3")) { it.copy(stack = null) }
        assertEquals(listOf("ast_4", "ast_3", "ast_2", "ast_1"), wall())
        assertEquals(emptyList<Asset>(), db.stack("ast_2"))
        db.close()
    }

    @Test fun `what was done here stands until the server has heard of it, whatever it says meanwhile`() {
        val db = Db(app) { "lib_1" }
        db.keep((1..3).map { photo(it) })
        db.wait(Db.FAVOURITE, listOf("ast_1"), "1")
        db.wait(Db.TRASH, listOf("ast_2"), "2026-12-24T11:00:00Z")
        db.wait(Db.ADD, listOf("ast_3"), "alb_1")
        fun wall() = db.wall().map { it.assetId to it.favourite }
        val now = listOf("ast_3" to false, "ast_1" to true)
        assertEquals(now, wall())
        // The server's older word for all of them comes in.
        db.keep((1..3).map { photo(it) })
        assertEquals(now, wall())
        // Taken back: only the last of it goes to the server.
        db.wait(Db.TRASH, listOf("ast_2"), "")
        assertEquals(listOf("ast_3", "ast_2", "ast_1"), db.wall().map { it.assetId })
        assertEquals(listOf("favourite ast_1 1", "add ast_3 alb_1", "trash ast_2 "), db.waits().map { "${it.what} ${it.asset} ${it.value}" })
        db.heard(db.waits())
        db.keep(listOf(photo(1)))
        assertEquals("heard, and the server is believed again", listOf("ast_3" to false, "ast_2" to false, "ast_1" to false), wall())
        db.close()
    }

    /** As test version b5 and b6 left it. */
    @Test fun `what the version before knew of the phone is still known, and the library is read once more`() {
        val file = app.getDatabasePath("photos")
        file.parentFile!!.mkdirs()
        SQLiteDatabase.openOrCreateDatabase(file, null).use { old ->
            for (sql in listOf(
                """CREATE TABLE local (id INTEGER PRIMARY KEY, video INTEGER NOT NULL, folder_id TEXT NOT NULL, folder TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
                    size INTEGER NOT NULL, modified INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
                    sha1 TEXT, asset_id TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0, error TEXT)""",
                "CREATE INDEX local_asset ON local (asset_id)",
                "CREATE INDEX local_due ON local (folder_id, taken) WHERE asset_id IS NULL",
                """CREATE TABLE remote (id TEXT PRIMARY KEY, library TEXT NOT NULL, video INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL,
                    shown INTEGER NOT NULL, safe INTEGER NOT NULL, json TEXT NOT NULL, sha1 TEXT) WITHOUT ROWID""",
                "CREATE INDEX remote_wall ON remote (taken DESC, id, video, duration, safe) WHERE shown = 1",
                "CREATE TABLE word (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID",
                "CREATE TABLE removed (sha1 TEXT PRIMARY KEY, back INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID",
                "CREATE INDEX local_sum ON local (sha1) WHERE asset_id IS NULL",
                "INSERT INTO local VALUES (1, 0, 'c', 'Camera', '1.jpg', 'image/jpeg', 7, 1, 1, 0, 1, 1, 'sum1', 'ast_1', 0, 0, NULL)",
                "INSERT INTO removed VALUES ('sum1', 1), ('sum2', 0)",
                "INSERT INTO word VALUES ('cursor:org_1', 'x'), ('whose', 'me')",
            )) old.execSQL(sql)
            old.version = 4
        }
        val db = Db(app) { "lib_1" }
        assertEquals("ast_1", db.local(1)!!.assetId)
        assertEquals("deleted stays deleted", true, db.wasRemoved(db.local(1)!!, "sum2"))
        assertNull(db.word("cursor:org_1"))
        assertEquals("me", db.word("whose"))
        db.keep(listOf(photo(1)))
        assertEquals(1, db.wall().size)
        db.close()
    }
}
