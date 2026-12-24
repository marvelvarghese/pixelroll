package app.pixelroll.android.data

import app.pixelroll.engine.Api
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Keeps the phone's copy of the library as the server has it, from the change feed. Can stop anywhere and go on. */
object Sync {
    private val one = Mutex()

    /** Does something while nothing is read, and nothing that was being read is kept after it. */
    suspend fun <T> still(what: suspend () -> T): T = one.withLock { what() }

    suspend fun run(api: Api, org: String, db: Db) = one.withLock {
        if (db.word("cursor:$org") == null) readAll(api, org, db)
        while (true) {
            val page = api.changes(org, db.word("cursor:$org")!!)
            if (page.reset) { readAll(api, org, db); continue }
            // Others than photos are for the pages that show them.
            for (c in page.changes) if (c.kind == "asset") c.asset?.takeIf { c.op == "upsert" && it.visibility != "hidden" }?.let { db.keep(listOf(it)) } ?: db.drop(c.id!!)
                else if (c.kind == "library") db.word("again:$org", "1")
            db.word("cursor:$org", page.cursor)
            if (page.changes.isNotEmpty()) db.tell()
            if (!page.more) break
        }
    }

    /** The cursor is taken first: what changes while this reads is in the feed after it. Goes on from the page it was stopped at. */
    private suspend fun readAll(api: Api, org: String, db: Db) {
        val start = db.word("reading:$org")?.takeIf { it.isNotEmpty() } ?: api.changes(org, "now").cursor.also { db.forgetLibrary(); db.word("reading:$org", it); for (l in api.setup(org).libraries) db.word("page:${l.id}", "") }
        for (l in api.setup(org).libraries) {
            var at = db.word("page:${l.id}").orEmpty()
            while (at != "done") {
                val page = api.search(org, l.id, JsonObject(mapOf("visibility" to JsonPrimitive("timeline"))), at.ifEmpty { null })
                db.keep(page.data)
                at = page.meta.cursor ?: "done"
                db.word("page:${l.id}", at)
                db.tell()
            }
        }
        // What was read is only the wall's. What the phone sent and is not there may be archived or in the trash; what the server does not know was deleted.
        for (some in db.unknown().chunked(500)) {
            val there = api.view(org, some)
            db.keep(there)
            (some - there.map { it.id }.toSet()).forEach(db::drop)
        }
        db.tell()
        db.word("cursor:$org", start)
        db.word("reading:$org", "")
    }
}
