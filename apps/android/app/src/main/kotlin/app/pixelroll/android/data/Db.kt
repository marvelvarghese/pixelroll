package app.pixelroll.android.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.core.database.sqlite.transaction
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Unsent
import app.pixelroll.engine.Safety
import app.pixelroll.engine.json
import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** A photo or video on the phone. */
data class Local(
    val id: Long, val video: Boolean, val folderId: String, val folder: String, val name: String, val mime: String,
    val size: Long, val modified: Long, val takenAt: Long, val durationMs: Long, val width: Int, val height: Int,
    val sha1: String? = null, val assetId: String? = null, val tries: Int = 0, val error: String? = null,
)

/** One place in the wall: in the library, on the phone, or both. */
class Tile(val assetId: String?, val localId: Long, val video: Boolean, val takenAt: Long, val durationMs: Long, val safe: Boolean, /** How many it stands for, when it stands for more than itself. */ val stack: Int = 0, val motion: Boolean = false) {
    val key: String get() = assetId ?: "l$localId"
}

/** The same for a photo that only the server told of, as in an album. */
fun tileOf(a: Asset) = Tile(a.id, 0, a.kind == "video", millis(a.takenAt), a.durationMs ?: 0, Safety.isSafe(a), a.stack?.takeIf { it.primaryAssetId == a.id }?.count ?: 0, a.motion)

/**
 * The checksums of files this phone sent. `back` is 0 once somebody deleted the
 * photo from the library, and 1 while it is there. It outlives the file on the
 * phone: one that comes back later is still what was deleted.
 */
private const val REMOVED = "CREATE TABLE removed (sha1 TEXT PRIMARY KEY, back INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID"
private const val BY_SUM = "CREATE INDEX local_sum ON local (sha1) WHERE asset_id IS NULL"
private const val WALL = "CREATE INDEX remote_wall ON remote (taken DESC, id, video, duration, safe, front, many, motion) WHERE shown = 1"
private const val BEHIND = "CREATE INDEX remote_front ON remote (front) WHERE front IS NOT NULL"
/** On the phone, in a folder that is backed up, and out because it was deleted from the library. */
private const val OUT = "asset_id IS NULL AND next_try = ${Long.MAX_VALUE}"

/** `onlyHere`: on its way. `out`: deleted from the library, and so only on the phone. */
data class Counts(val safe: Int, val sent: Int, val onlyHere: Int, val library: Int, val out: Int)

/**
 * What the app knows: the phone's photos and how far each is, and a copy of the
 * library. Everything in it can be found again, from the phone and the server.
 *
 * @param into the library this phone sends to. A photo that somebody else's has is not one that was sent.
 */
class Db(context: Context, private val into: () -> String?) : SQLiteOpenHelper(context, "photos", null, 5) {
    private val changed = MutableStateFlow(0)
    val changes: StateFlow<Int> = changed
    fun tell() { changed.value++ }

    init { setWriteAheadLoggingEnabled(true) }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE local (id INTEGER PRIMARY KEY, video INTEGER NOT NULL, folder_id TEXT NOT NULL, folder TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
            size INTEGER NOT NULL, modified INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
            sha1 TEXT, asset_id TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0, error TEXT)""")
        db.execSQL("CREATE INDEX local_asset ON local (asset_id)")
        db.execSQL("CREATE INDEX local_due ON local (folder_id, taken) WHERE asset_id IS NULL")
        db.execSQL("""CREATE TABLE remote (id TEXT PRIMARY KEY, library TEXT NOT NULL, video INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL,
            shown INTEGER NOT NULL, safe INTEGER NOT NULL, json TEXT NOT NULL, sha1 TEXT, front TEXT, many INTEGER NOT NULL DEFAULT 0, motion INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID""")
        db.execSQL(WALL)
        db.execSQL(BEHIND)
        db.execSQL("CREATE TABLE word (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID")
        db.execSQL(REMOVED)
        db.execSQL(BY_SUM)
    }
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) {
        if (from < 2) {
            db.execSQL(REMOVED)
            db.execSQL("INSERT OR IGNORE INTO removed (sha1) SELECT sha1 FROM local WHERE error = 'removed' AND sha1 IS NOT NULL")
        } else if (from < 4) db.execSQL("ALTER TABLE removed ADD COLUMN back INTEGER NOT NULL DEFAULT 0")
        if (from < 4) db.execSQL("INSERT OR IGNORE INTO removed SELECT sha1, 1 FROM local WHERE asset_id IS NOT NULL AND sha1 IS NOT NULL")
        if (from < 3) {
            db.execSQL("ALTER TABLE remote ADD COLUMN sha1 TEXT")
            db.execSQL(BY_SUM)
        }
        db.execSQL("ALTER TABLE remote ADD COLUMN front TEXT")
        db.execSQL("ALTER TABLE remote ADD COLUMN many INTEGER NOT NULL DEFAULT 0")
        db.execSQL("ALTER TABLE remote ADD COLUMN motion INTEGER NOT NULL DEFAULT 0")
        db.execSQL("DROP INDEX IF EXISTS remote_wall")
        db.execSQL(WALL)
        db.execSQL(BEHIND)
        // The library is read once more, for the stacks.
        db.execSQL("DELETE FROM word WHERE k LIKE 'cursor:%'")
    }

    /**
     * Whose list this is: a server, a person and a workspace. The same again keeps
     * what is known of the phone, what they deleted from the library included. For
     * anybody else nothing here is true.
     */
    fun belongTo(who: String) {
        if (word("whose") == who) return
        writableDatabase.transaction { for (t in listOf("local", "remote", "word", "removed")) execSQL("DELETE FROM $t") }
        word("whose", who)
        tell()
    }

    fun word(k: String): String? = readableDatabase.rawQuery("SELECT v FROM word WHERE k = ?", arrayOf(k)).use { if (it.moveToFirst()) it.getString(0) else null }
    fun word(k: String, v: String) { writableDatabase.execSQL("INSERT INTO word (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", arrayOf(k, v)) }

    // The phone

    /** Takes what MediaStore says now. A file that changed is new again: its checksum and photo were another file's. */
    fun seen(items: List<Local>, all: Boolean): Int {
        var fresh = 0
        val db = writableDatabase
        db.transaction {
            if (all) db.execSQL("CREATE TEMP TABLE IF NOT EXISTS now (id INTEGER PRIMARY KEY)").also { db.execSQL("DELETE FROM now") }
            val known = db.compileStatement("SELECT count(*) FROM local WHERE id = ? AND size = ? AND modified = ?")
            val add = db.compileStatement("""INSERT INTO local (id, video, folder_id, folder, name, mime, size, modified, taken, duration, width, height) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT (id) DO UPDATE SET video = excluded.video, folder_id = excluded.folder_id, folder = excluded.folder, name = excluded.name, mime = excluded.mime, taken = excluded.taken,
                duration = excluded.duration, width = excluded.width, height = excluded.height,
                sha1 = CASE WHEN size = excluded.size AND modified = excluded.modified THEN sha1 END, asset_id = CASE WHEN size = excluded.size AND modified = excluded.modified THEN asset_id END,
                tries = CASE WHEN size = excluded.size AND modified = excluded.modified THEN tries ELSE 0 END, next_try = CASE WHEN size = excluded.size AND modified = excluded.modified THEN next_try ELSE 0 END,
                error = CASE WHEN size = excluded.size AND modified = excluded.modified THEN error END, size = excluded.size, modified = excluded.modified""")
            val here = if (all) db.compileStatement("INSERT OR IGNORE INTO now (id) VALUES (?)") else null
            for (i in items) {
                here?.run { bindLong(1, i.id); executeInsert() }
                known.bindLong(1, i.id); known.bindLong(2, i.size); known.bindLong(3, i.modified)
                if (known.simpleQueryForLong() == 0L) fresh++ else if (!all) continue
                add.bindAllArgsAsStrings(arrayOf<Any>(i.id, if (i.video) 1 else 0, i.folderId, i.folder, i.name, i.mime, i.size, i.modified, i.takenAt, i.durationMs, i.width, i.height).map { it.toString() }.toTypedArray())
                add.executeInsert()
            }
            if (all) db.execSQL("DELETE FROM local WHERE id NOT IN (SELECT id FROM now)")
        }
        tell()
        return fresh
    }

    /** What to send next: the newest first, so that what was just taken is safe soonest. */
    fun due(folders: Set<String>, largerThan: Long, upTo: Long, now: Long): Local? {
        if (folders.isEmpty()) return null
        val marks = folders.joinToString(",") { "?" }
        return readableDatabase.rawQuery(
            "SELECT * FROM local WHERE asset_id IS NULL AND folder_id IN ($marks) AND next_try <= $now AND size > $largerThan AND size <= $upTo ORDER BY tries > 0, taken DESC LIMIT 1", folders.toTypedArray(),
        ).use { if (it.moveToFirst()) it.local() else null }
    }
    /** Every file that is to go and has not. One that somebody deleted from the library is not to go. */
    fun unsent(folders: Set<String>): List<Unsent> {
        if (folders.isEmpty()) return emptyList()
        val marks = folders.joinToString(",") { "?" }
        return readableDatabase.rawQuery("SELECT size, next_try FROM local WHERE asset_id IS NULL AND size > 0 AND next_try < ${Long.MAX_VALUE} AND folder_id IN ($marks)", folders.toTypedArray())
            .use { buildList { while (it.moveToNext()) add(Unsent(it.getLong(0), it.getLong(1))) } }
    }
    fun local(id: Long): Local? = readableDatabase.rawQuery("SELECT * FROM local WHERE id = ?", arrayOf(id.toString())).use { if (it.moveToFirst()) it.local() else null }
    fun localOf(assetId: String): Local? = readableDatabase.rawQuery("SELECT * FROM local WHERE asset_id = ? LIMIT 1", arrayOf(assetId)).use { if (it.moveToFirst()) it.local() else null }

    /** Photos on the phone whose copy in the library was safe when last heard of, the oldest first: what might go from here. */
    fun safeHere(before: Long): List<Local> = readableDatabase.rawQuery(
        "SELECT l.* FROM local l JOIN remote r ON r.id = l.asset_id WHERE r.safe = 1 AND r.library = ? AND l.sha1 IS NOT NULL AND l.taken < $before ORDER BY l.taken, l.id", arrayOf(into().orEmpty()),
    ).use { buildList { while (it.moveToNext()) add(it.local()) } }

    fun hashed(i: Local, sha1: String) = writableDatabase.execSQL("UPDATE local SET sha1 = ? WHERE id = ? AND size = ? AND modified = ?", arrayOf<Any>(sha1, i.id, i.size, i.modified))
    fun sent(i: Local, asset: Asset) {
        keep(listOf(asset))
        writableDatabase.execSQL("UPDATE local SET asset_id = ?, error = NULL, tries = 0 WHERE id = ? AND size = ? AND modified = ?", arrayOf<Any>(asset.id, i.id, i.size, i.modified))
        writableDatabase.execSQL("INSERT OR REPLACE INTO removed SELECT sha1, 1 FROM local WHERE id = ? AND sha1 IS NOT NULL", arrayOf<Any>(i.id))
        tell()
    }
    fun failed(i: Local, why: String, nextTry: Long) {
        writableDatabase.execSQL("UPDATE local SET error = ?, tries = tries + 1, next_try = ? WHERE id = ?", arrayOf<Any>(why, nextTry, i.id))
        tell()
    }
    /** What did not go, why, and in how many seconds it is due. */
    fun waiting(): String = readableDatabase.rawQuery("SELECT id, error, tries, next_try FROM local WHERE asset_id IS NULL LIMIT 20", null).use {
        buildString { while (it.moveToNext()) append(", ${it.getLong(0)} ${it.getString(1)} tries ${it.getInt(2)} in ${(it.getLong(3) - System.currentTimeMillis()) / 1000}") }
    }
    fun gone(id: Long) { writableDatabase.execSQL("DELETE FROM local WHERE id = ?", arrayOf<Any>(id)); tell() }
    /** Someone asked for another try now. What was deleted from the library is none of it. */
    fun tryAgain() = writableDatabase.execSQL("UPDATE local SET next_try = 0 WHERE next_try < ${Long.MAX_VALUE}")
    /** What was deleted from the library and is still on the phone, the newest first. */
    fun out(folders: Set<String>): List<Tile> = readableDatabase.rawQuery("SELECT id, video, taken, duration FROM local WHERE $OUT AND folder_id IN (${folders.joinToString(",") { "?" }}) ORDER BY taken DESC", folders.toTypedArray())
        .use { c -> buildList { while (c.moveToNext()) add(Tile(null, c.getLong(0), c.getInt(1) == 1, c.getLong(2), c.getLong(3), false)) } }
    /** Somebody wants these in the library again. */
    fun sendAgain(ids: List<Long>) {
        writableDatabase.transaction {
            for (id in ids) {
                execSQL("UPDATE removed SET back = 1 WHERE sha1 = (SELECT sha1 FROM local WHERE id = ?)", arrayOf<Any>(id))
                execSQL("UPDATE local SET error = NULL, tries = 0, next_try = 0 WHERE id = ? AND asset_id IS NULL", arrayOf<Any>(id))
            }
        }
        tell()
    }
    /** Whether this very file was deleted from the library, though the phone may call it something else by now. */
    fun wasRemoved(i: Local, sha1: String): Boolean {
        if (readableDatabase.rawQuery("SELECT 1 FROM removed WHERE sha1 = ? AND back = 0", arrayOf(sha1)).use { it.count } == 0) return false
        writableDatabase.execSQL("UPDATE local SET sha1 = ?, error = 'removed', next_try = ${Long.MAX_VALUE} WHERE id = ?", arrayOf<Any>(sha1, i.id))
        tell()
        return true
    }

    // The library

    fun keep(assets: List<Asset>) {
        val db = writableDatabase
        db.transaction {
            for (a in assets) db.insertWithOnConflict("remote", null, ContentValues(12).apply {
                put("id", a.id)
                put("library", a.libraryId)
                put("video", if (a.kind == "video") 1 else 0)
                put("taken", millis(a.takenAt))
                put("duration", a.durationMs ?: 0)
                put("shown", if (a.visibility == "timeline" && a.trashedAt == null) 1 else 0)
                put("safe", if (Safety.isSafe(a)) 1 else 0)
                put("json", json.encodeToString(Asset.serializer(), a))
                put("sha1", a.sha1)
                put("front", a.stack?.primaryAssetId?.takeIf { it != a.id })
                put("many", a.stack?.takeIf { it.primaryAssetId == a.id }?.count ?: 0)
                put("motion", if (a.motion) 1 else 0)
            }, SQLiteDatabase.CONFLICT_REPLACE)
            // The same file, added from somewhere else or added again: one photo, and not deleted any more.
            val into = into()
            for (a in assets) if (a.sha1 != null && a.libraryId == into) {
                db.execSQL("UPDATE local SET asset_id = ?, error = NULL, tries = 0, next_try = 0 WHERE asset_id IS NULL AND sha1 = ?", arrayOf(a.id, a.sha1))
                db.execSQL("UPDATE removed SET back = 1 WHERE sha1 = ?", arrayOf(a.sha1))
            }
        }
    }
    fun drop(id: String) {
        // What this phone sent stays out, also when the file is not on it just now. What it never had is no word about a file that comes one day.
        writableDatabase.execSQL("UPDATE removed SET back = 0 WHERE sha1 = (SELECT sha1 FROM remote WHERE id = ? AND library = ?)", arrayOf<Any>(id, into().orEmpty()))
        writableDatabase.execSQL("DELETE FROM remote WHERE id = ?", arrayOf<Any>(id))
        // No longer in the library: if it is on the phone, it is only there now.
        writableDatabase.execSQL("INSERT OR REPLACE INTO removed SELECT sha1, 0 FROM local WHERE asset_id = ? AND sha1 IS NOT NULL", arrayOf<Any>(id))
        writableDatabase.execSQL("UPDATE local SET asset_id = NULL, error = 'removed', next_try = ${Long.MAX_VALUE} WHERE asset_id = ?", arrayOf<Any>(id))
    }
    /** Photos that were sent and are not in the copy of the library: archived, in the trash, or gone. The server knows. */
    fun unknown(): List<String> = readableDatabase.rawQuery("SELECT DISTINCT asset_id FROM local WHERE asset_id IS NOT NULL AND asset_id NOT IN (SELECT id FROM remote)", null)
        .use { buildList { while (it.moveToNext()) add(it.getString(0)) } }
    fun forgetLibrary() = writableDatabase.execSQL("DELETE FROM remote")
    fun asset(id: String): Asset? = readableDatabase.rawQuery("SELECT json FROM remote WHERE id = ?", arrayOf(id)).use { if (it.moveToFirst()) json.decodeFromString(Asset.serializer(), it.getString(0)) else null }

    /** What was just done to photos, where the library's copy here has them; the feed says the same a little later. */
    fun change(ids: List<String>, how: (Asset) -> Asset) { keep(ids.mapNotNull(::asset).map(how)); tell() }

    /** The photos of the stack this one is in, the one that stands for it first; nothing when it is in none. What is archived or in the trash is not among them. */
    fun stack(id: String): List<Asset> {
        val front = asset(id)?.stack?.primaryAssetId ?: return emptyList()
        return readableDatabase.rawQuery("SELECT json FROM remote WHERE shown = 1 AND (id = ?1 OR front = ?1) ORDER BY id <> ?1, taken, id", arrayOf(front))
            .use { buildList { while (it.moveToNext()) add(json.decodeFromString(Asset.serializer(), it.getString(0))) } }.takeIf { it.size > 1 }.orEmpty()
    }

    /** The wall, newest first. Of a stack there is the one that stands for it, or all of them where that one is not shown. A photo that is in both places is there once. While the library is read anew, what it has not come to yet is shown from the phone. */
    fun wall(): List<Tile> {
        val out = ArrayList<Tile>(1024)
        readableDatabase.rawQuery(
            """SELECT r.id, 0, r.video, r.taken, r.duration, r.safe, r.many, r.motion FROM remote r WHERE r.shown = 1 AND (r.front IS NULL OR NOT EXISTS (SELECT 1 FROM remote p WHERE p.id = r.front AND p.shown = 1))
               UNION ALL SELECT NULL, l.id, l.video, l.taken, l.duration, 0, 0, 0 FROM local l WHERE l.asset_id IS NULL OR NOT EXISTS (SELECT 1 FROM remote x WHERE x.id = l.asset_id)
               ORDER BY 4 DESC, 1""", null,
        ).use { c -> while (c.moveToNext()) out += Tile(c.getString(0), c.getLong(1), c.getInt(2) == 1, c.getLong(3), c.getLong(4), c.getInt(5) == 1, c.getInt(6), c.getInt(7) == 1) }
        return out
    }

    /** The months there are photos of, the newest first, as "2026-12": what one can look for by time. */
    fun months(): List<String> = readableDatabase.rawQuery("SELECT DISTINCT strftime('%Y-%m', taken / 1000, 'unixepoch', 'localtime') FROM remote WHERE shown = 1 ORDER BY 1 DESC", null)
        .use { buildList { while (it.moveToNext()) add(it.getString(0)) } }

    fun counts(folders: Set<String>): Counts {
        val marks = folders.joinToString(",") { "?" }
        val at = folders.toTypedArray()
        fun n(sql: String, a: Array<String>? = null) = readableDatabase.rawQuery(sql, a).use { it.moveToFirst(); it.getInt(0) }
        return Counts(
            safe = n("SELECT count(*) FROM remote WHERE shown = 1 AND safe = 1"),
            sent = n("SELECT count(*) FROM remote WHERE shown = 1 AND safe = 0"),
            onlyHere = n("SELECT count(*) FROM local WHERE asset_id IS NULL AND next_try < ${Long.MAX_VALUE} AND folder_id IN ($marks)", at),
            library = n("SELECT count(*) FROM remote WHERE shown = 1"),
            out = n("SELECT count(*) FROM local WHERE $OUT AND folder_id IN ($marks)", at),
        )
    }

    /** Signed out: nothing of the library stays, nor where its feed was. */
    fun leave() {
        writableDatabase.transaction { execSQL("DELETE FROM remote"); execSQL("DELETE FROM word WHERE k NOT IN ('whose', 'media')") }
        tell()
    }

    private fun Cursor.local(): Local {
        fun s(n: String) = getString(getColumnIndexOrThrow(n))
        fun l(n: String) = getLong(getColumnIndexOrThrow(n))
        return Local(l("id"), l("video") == 1L, s("folder_id"), s("folder"), s("name"), s("mime"), l("size"), l("modified"), l("taken"), l("duration"), l("width").toInt(), l("height").toInt(), s("sha1"), s("asset_id"), l("tries").toInt(), s("error"))
    }

}

private fun millis(iso: String): Long = runCatching { Instant.parse(iso).toEpochMilli() }.getOrElse { runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrDefault(0) }
