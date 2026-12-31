package app.pixelroll.android.data

import app.pixelroll.engine.Api
import app.pixelroll.engine.ApiError
import app.pixelroll.engine.AssetList
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Keeps the phone's copy of the library as the server has it, from the change feed. Can stop anywhere and go on. */
object Sync {
    private val one = Mutex()

    /** Does something while nothing is read, and nothing that was being read is kept after it. */
    suspend fun <T> still(what: suspend () -> T): T = one.withLock { what() }

    /** When the library was last read to its end; until it was, when that was first tried. Null before. */
    fun last(db: Db): Long? = db.word("read")?.toLongOrNull()

    suspend fun run(api: Api, org: String, db: Db) = one.withLock {
        if (last(db) == null) db.word("read", System.currentTimeMillis().toString())
        if (db.word("cursor:$org") == null) readAll(api, org, db)
        while (true) {
            val page = api.changes(org, db.word("cursor:$org")!!)
            if (page.reset) { readAll(api, org, db); continue }
            // Of albums it is kept what is in them, for looking for them. The rest is for the pages that show it.
            for (c in page.changes) if (c.kind == "asset") {
                if (c.op == "delete") c.id?.let(db::drop)
                // One that this app cannot read stays as it was: that is no word of its being deleted.
                else c.readable?.let { if (it.visibility == "hidden") db.drop(it.id) else { db.keep(listOf(it)); db.unsure(it.id) } }
            } else if (c.kind == "album_asset") {
                if (c.albumId != null && c.assetId != null) db.place(c.albumId!!, c.assetId!!, c.op != "delete")
            } else if (c.kind == "album") {
                if (c.op == "delete") c.id?.let { db.placed(it, null) }
            } else if (c.kind == "library") db.word("again:$org", "1")
            db.word("cursor:$org", page.cursor)
            if (page.changes.isNotEmpty()) db.tell()
            if (!page.more) break
        }
        db.word("read", System.currentTimeMillis().toString())
        db.tell()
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
        // What is locked has its own page, which is there without a network too.
        var at: String? = null
        do { val p = api.search(org, null, JsonObject(mapOf("visibility" to JsonPrimitive("locked"))), at); db.keep(p.data); at = p.meta.cursor } while (at != null)
        find(api, org, db)
        db.tell()
        db.word("cursor:$org", start)
        db.word("reading:$org", "")
    }

    /** What was read is only the wall's. What the phone sent and is not there may be archived or in the trash; what the server does not know was deleted. */
    private suspend fun find(api: Api, org: String, db: Db) {
        if (db.unknown().isEmpty()) return
        suspend fun all(page: suspend (String?) -> AssetList) {
            var at: String? = null
            do { val p = page(at); db.keep(p.data); at = p.meta.cursor } while (at != null)
        }
        all { api.search(org, null, JsonObject(mapOf("visibility" to JsonPrimitive("archive"))), it) }
        all { api.trashed(org, it) }
        for (some in db.unknown().chunked(500)) {
            val known = api.known(org, some)
            for (id in some) if (id !in known) db.drop(id) else try {
                db.keep(listOf(api.asset(org, id)))
            } catch (e: ApiError) {
                // It is there and may not be shown here: the wall has the phone's.
                if (e.signedOut || e.passing) throw e
            } catch (_: IllegalArgumentException) {
                // It is there and cannot be read: the same.
            }
        }
    }
}
