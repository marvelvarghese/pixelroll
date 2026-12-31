package app.pixelroll.android.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.core.database.sqlite.transaction
import app.pixelroll.engine.Album
import app.pixelroll.engine.Asset
import app.pixelroll.engine.Loose
import app.pixelroll.engine.Place
import app.pixelroll.engine.Point
import app.pixelroll.engine.Unsent
import app.pixelroll.engine.Safety
import app.pixelroll.engine.Search
import app.pixelroll.engine.SmallPicture
import app.pixelroll.engine.Taken
import app.pixelroll.engine.Town
import app.pixelroll.engine.Towns
import app.pixelroll.engine.countryName
import app.pixelroll.engine.json
import app.pixelroll.engine.plain
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** A photo or video on the phone. */
data class Local(
    val id: Long, val video: Boolean, val folderId: String, val folder: String, val name: String, val mime: String,
    val size: Long, val modified: Long, val takenAt: Long, val durationMs: Long, val width: Int, val height: Int,
    val sha1: String? = null, val assetId: String? = null, val tries: Int = 0, val error: String? = null, val locked: Boolean = false,
)

/**
 * One place in the wall: in the library, on the phone, or both.
 * @param localId its file on this phone, 0 when there is none
 * @param stack how many it stands for, when it stands for more than itself
 * @param ratio how wide it is for its height, 1 when nobody knows
 * @param look which picture of it is meant, where there is more than one: "m" and the file this app made of it,
 * "e" and when the library's edit was made, "o" for the original of one that was edited; nothing for one that was not
 */
class Tile(val assetId: String?, val localId: Long, val video: Boolean, val takenAt: Long, val durationMs: Long, val safe: Boolean, val stack: Int = 0, val motion: Boolean = false, val favourite: Boolean = false, val ratio: Float = 1f, val look: String = "") {
    val key: String get() = assetId ?: "l$localId"
    /** The library has an edit of it that was not made here, or not any more. */
    val editedThere: Boolean get() = look.startsWith("e")
    fun wide(ratio: Float) = Tile(assetId, localId, video, takenAt, durationMs, safe, stack, motion, favourite, ratio, look)
}

/** The same for a photo that only the server told of, as in an album. */
fun tileOf(a: Asset) = Tile(a.id, 0, a.kind == "video", millis(a.takenAt), a.durationMs ?: 0, Safety.isSafe(a), a.stack?.takeIf { it.primaryAssetId == a.id }?.count ?: 0, a.motion, a.favourite, ratio(a.width, a.height), lookOf(a))
private fun lookOf(a: Asset) = lookOf(a.edit?.updatedAt)
private fun lookOf(edit: String?) = when (edit) { null -> ""; "-" -> "o"; else -> "e$edit" }
private fun ratio(w: Int?, h: Int?) = if (w == null || h == null || w <= 0 || h <= 0) 1f else w.toFloat() / h

/** Something done to a photo of the library that the server has not been told of yet. `value` is what it is now, or the album. */
class Waiting(val n: Long, val what: String, val asset: String, val value: String)

/**
 * The checksums of files this phone sent. `back` is 0 once somebody deleted the
 * photo from the library, and 1 while it is there. It outlives the file on the
 * phone: one that comes back later is still what was deleted.
 */
private const val REMOVED = "CREATE TABLE removed (sha1 TEXT PRIMARY KEY, back INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID"
private const val BY_SUM = "CREATE INDEX local_sum ON local (sha1) WHERE asset_id IS NULL"
private const val WALL = "CREATE INDEX remote_wall ON remote (taken DESC, id, video, duration, safe, front, many, motion, fav, ratio, edit) WHERE shown = 1"
private const val WAITS = "CREATE TABLE waits (n INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT NOT NULL, asset TEXT NOT NULL, value TEXT NOT NULL)"
private const val BEHIND = "CREATE INDEX remote_front ON remote (front) WHERE front IS NOT NULL"
/** On the phone, in a folder that is backed up, and out because it was deleted from the library. */
private const val OUT = "asset_id IS NULL AND next_try = ${Long.MAX_VALUE}"

/** Files that went from the phone because they were locked, and where they stood: so they can come back as they were (Locked.kt). `back`: somebody wants it on the phone again. */
private const val PUT_AWAY = "CREATE TABLE put_away (asset TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, mime TEXT NOT NULL, video INTEGER NOT NULL, taken INTEGER NOT NULL, modified INTEGER NOT NULL, size INTEGER NOT NULL, sha1 TEXT NOT NULL, back INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID"
class PutAway(val asset: String, val name: String, val path: String, val mime: String, val video: Boolean, val taken: Long, val modified: Long, val size: Long, val sha1: String)

/**
 * What one can look for in a photo besides its name and its time (Known.kt), by its key on the wall.
 * `stamp` is empty while it may be old: it is asked for once more, and what was known counts until then.
 */
private const val ABOUT = "CREATE TABLE about (id TEXT PRIMARY KEY, stamp TEXT NOT NULL, country TEXT, state TEXT, city TEXT, camera TEXT, words TEXT NOT NULL, tags TEXT NOT NULL, lat REAL, lon REAL, day INTEGER) WITHOUT ROWID"
private const val PLACED = "CREATE TABLE placed (album TEXT NOT NULL, asset TEXT NOT NULL, PRIMARY KEY (album, asset)) WITHOUT ROWID"
class Fact(val key: String, val stamp: String, val country: String? = null, val state: String? = null, val city: String? = null, val camera: String? = null, val words: List<String?> = emptyList(), val tags: List<String> = emptyList(), val at: Point? = null, /** By the clock where it was taken, in days since 1970. */ val day: Int? = null)
/** Each photo that can be found: on the wall, or behind another of its stack. `tile` is its key on the wall. */
private const val FINDABLE = """p AS (SELECT r.id AS key, r.taken AS taken, r.video AS video, r.fav AS fav, r.name AS name, (SELECT h.folder FROM local h WHERE h.asset_id = r.id LIMIT 1) AS folder,
       CASE WHEN r.front IS NOT NULL AND EXISTS (SELECT 1 FROM remote q WHERE q.id = r.front AND q.shown = 1) THEN r.front ELSE r.id END AS tile FROM remote r WHERE r.shown = 1
    UNION ALL SELECT 'l' || l.id, l.taken, l.video, l.fav, l.name, l.folder, 'l' || l.id FROM local l WHERE l.away = 0 AND l.locked = 0 AND (l.asset_id IS NULL OR NOT EXISTS (SELECT 1 FROM remote x WHERE x.id = l.asset_id)))"""

/**
 * Photos that were edited on this phone: the original stays as it is, and the picture this app made
 * of it is what is looked at. `was` is the original's file and `asset` its photo in the library,
 * `made` is the picture's file; the sizes and the time tell a file from another one that has its number later.
 *
 * The picture is no photo of its own, and never sent as one: it goes to the library beside its original
 * (Remade.kt). `base` is the edit there that this one goes on from, `sent` the one it became, and `at` when
 * that was. Where the library's is another by now, that one counts.
 */
private const val EDITED = "CREATE TABLE edited (made INTEGER PRIMARY KEY, size INTEGER NOT NULL, modified INTEGER NOT NULL, was INTEGER NOT NULL, was_size INTEGER NOT NULL, asset TEXT, edit TEXT NOT NULL, base INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, at TEXT)"
/** Once the original is in the library, it can leave the phone and is still known. */
private const val EDITED_SENT = "CREATE TRIGGER edited_sent AFTER UPDATE OF asset_id ON local WHEN new.asset_id IS NOT NULL BEGIN UPDATE edited SET asset = new.asset_id WHERE was = new.id AND was_size = new.size; END"
/** The pictures of `edited` that are still what was made: numbers can be given anew when Android builds its list again. */
private const val MADE_HERE = "edited e JOIN local m ON m.id = e.made AND m.size = e.size AND m.modified = e.modified"
/** A file that is to go by itself: none that was made of a photo that is still somewhere. */
private const val OF_ITS_OWN = "id NOT IN (SELECT e.made FROM $MADE_HERE WHERE EXISTS (SELECT 1 FROM remote x WHERE x.id = e.asset) OR EXISTS (SELECT 1 FROM local o WHERE o.id = e.was AND o.size = e.was_size))"
/** @param here its file is there and is the one that was made */
class Edited(val made: Long, val was: Long, val asset: String?, val edit: String, val base: Int, val sent: Int, val at: String?, val here: Boolean)

/**
 * What was seen in each picture on the phone (Looking.kt): a small picture of it, which is empty where the file
 * could not be read, and how sharp it is. `keep`: somebody said that it stays, and is not asked about it again.
 */
private const val LOOKED = "CREATE TABLE looked (id INTEGER PRIMARY KEY, stamp TEXT NOT NULL, light BLOB, colour BLOB, sharp REAL, keep INTEGER NOT NULL DEFAULT 0)"
class Looked(val file: Local, val small: SmallPicture?, val sharp: Double?)
/** The journeys that somebody said yes or no to, by their first and their last day. */
private const val ANSWERED = "CREATE TABLE answered (first INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (first, last)) WITHOUT ROWID"
/** Photos that go into an album once they are in the library. */
private const val JOINS = "CREATE TABLE joins (album TEXT NOT NULL, file INTEGER NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (album, file)) WITHOUT ROWID"

/** `onlyHere`: on its way. `out`: deleted from the library, and so only on the phone. */
data class Counts(val safe: Int, val sent: Int, val onlyHere: Int, val library: Int, val out: Int)

/**
 * What the app knows: the phone's photos and how far each is, and a copy of the
 * library. Everything in it can be found again, from the phone and the server.
 *
 * @param into the library this phone sends to. A photo that somebody else's has is not one that was sent.
 */
class Db(context: Context, private val into: () -> String?) : SQLiteOpenHelper(context, "photos", null, 9) {
    private val changed = MutableStateFlow(0)
    val changes: StateFlow<Int> = changed
    fun tell() { changed.value++ }

    init { setWriteAheadLoggingEnabled(true) }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE local (id INTEGER PRIMARY KEY, video INTEGER NOT NULL, folder_id TEXT NOT NULL, folder TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
            size INTEGER NOT NULL, modified INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
            sha1 TEXT, asset_id TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0, error TEXT, fav INTEGER NOT NULL DEFAULT 0, away INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0)""")
        db.execSQL("CREATE INDEX local_asset ON local (asset_id)")
        db.execSQL("CREATE INDEX local_due ON local (folder_id, taken) WHERE asset_id IS NULL")
        db.execSQL("""CREATE TABLE remote (id TEXT PRIMARY KEY, library TEXT NOT NULL, video INTEGER NOT NULL, taken INTEGER NOT NULL, duration INTEGER NOT NULL,
            shown INTEGER NOT NULL, safe INTEGER NOT NULL, json TEXT NOT NULL, sha1 TEXT, front TEXT, many INTEGER NOT NULL DEFAULT 0, motion INTEGER NOT NULL DEFAULT 0, fav INTEGER NOT NULL DEFAULT 0, ratio REAL NOT NULL DEFAULT 1, name TEXT, locked INTEGER NOT NULL DEFAULT 0, edit TEXT) WITHOUT ROWID""")
        db.execSQL(WALL)
        db.execSQL(BEHIND)
        db.execSQL("CREATE TABLE word (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID")
        db.execSQL(REMOVED)
        db.execSQL(BY_SUM)
        db.execSQL(WAITS)
        db.execSQL(PUT_AWAY)
        db.execSQL(ABOUT)
        db.execSQL(PLACED)
        db.execSQL(EDITED)
        db.execSQL(EDITED_SENT)
        for (t in listOf(LOOKED, ANSWERED, JOINS)) db.execSQL(t)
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
        if (from < 5) {
            db.execSQL("ALTER TABLE remote ADD COLUMN front TEXT")
            db.execSQL("ALTER TABLE remote ADD COLUMN many INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE remote ADD COLUMN motion INTEGER NOT NULL DEFAULT 0")
            db.execSQL(BEHIND)
        }
        if (from < 6) {
            db.execSQL("ALTER TABLE remote ADD COLUMN fav INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE remote ADD COLUMN ratio REAL NOT NULL DEFAULT 1")
            db.execSQL("ALTER TABLE remote ADD COLUMN name TEXT")
            db.execSQL("ALTER TABLE remote ADD COLUMN edit TEXT")
            db.execSQL("ALTER TABLE local ADD COLUMN fav INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE local ADD COLUMN away INTEGER NOT NULL DEFAULT 0")
            db.execSQL("DROP INDEX IF EXISTS remote_wall")
            db.execSQL(WALL)
            db.execSQL(WAITS)
        }
        if (from < 7) {
            db.execSQL("ALTER TABLE remote ADD COLUMN locked INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE local ADD COLUMN locked INTEGER NOT NULL DEFAULT 0")
            db.execSQL(PUT_AWAY)
            db.execSQL(ABOUT)
            db.execSQL(PLACED)
            // The library is read once more, for the stacks, the favourites, the names and what is locked.
            db.execSQL("DELETE FROM word WHERE k LIKE 'cursor:%'")
        }
        if (from < 8) { db.execSQL(EDITED); db.execSQL(EDITED_SENT) }
        if (from in 7..8) {
            for (c in listOf("lat REAL", "lon REAL", "day INTEGER")) db.execSQL("ALTER TABLE about ADD COLUMN $c")
            // Each is read once more, for where it was taken.
            db.execSQL("UPDATE about SET stamp = ''")
        }
        for (t in listOf(LOOKED, ANSWERED, JOINS)) db.execSQL(t)
    }

    /**
     * Whose list this is: a server, a person and a workspace. The same again keeps
     * what is known of the phone, what they deleted from the library included. The
     * first one takes over what was done on this phone before anybody signed in.
     * For anybody else nothing here is true, but what was locked on this phone stays locked.
     */
    fun belongTo(who: String) {
        val was = word("whose")
        if (was == who) return
        writableDatabase.transaction {
            for (t in if (was == null) listOf("remote", "waits") else listOf("remote", "word", "removed", "waits", "put_away", "about", "placed", "looked", "answered", "joins")) execSQL("DELETE FROM $t")
            if (was != null) { execSQL("DELETE FROM local WHERE locked = 0"); execSQL("UPDATE local SET sha1 = NULL, asset_id = NULL, tries = 0, next_try = 0, error = NULL, fav = 0, away = 0") }
            // What was done to a file on this phone stays true of it.
            if (was != null) { execSQL("DELETE FROM edited WHERE was = 0"); execSQL("UPDATE edited SET asset = NULL, base = 0, sent = 0, at = NULL") }
        }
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
            if (all) {
                db.execSQL("DELETE FROM local WHERE id NOT IN (SELECT id FROM now)")
                db.execSQL("DELETE FROM about WHERE id GLOB 'l[0-9]*' AND CAST(substr(id, 2) AS INTEGER) NOT IN (SELECT id FROM now)")
                db.execSQL("DELETE FROM looked WHERE id NOT IN (SELECT id FROM now)")
                db.execSQL("DELETE FROM joins WHERE file NOT IN (SELECT id FROM now)")
            }
        }
        tell()
        return fresh
    }

    /** What to send next: the newest first, so that what was just taken is safe soonest. */
    fun due(folders: Set<String>, largerThan: Long, upTo: Long, now: Long): Local? {
        if (folders.isEmpty()) return null
        val marks = folders.joinToString(",") { "?" }
        return readableDatabase.rawQuery(
            "SELECT * FROM local WHERE asset_id IS NULL AND $OF_ITS_OWN AND folder_id IN ($marks) AND next_try <= $now AND size > $largerThan AND size <= $upTo ORDER BY tries > 0, taken DESC LIMIT 1", folders.toTypedArray(),
        ).use { if (it.moveToFirst()) it.local() else null }
    }
    /** Every file that is to go and has not. One that somebody deleted from the library is not to go. */
    fun unsent(folders: Set<String>): List<Unsent> {
        if (folders.isEmpty()) return emptyList()
        val marks = folders.joinToString(",") { "?" }
        return readableDatabase.rawQuery("SELECT size, next_try FROM local WHERE asset_id IS NULL AND size > 0 AND next_try < ${Long.MAX_VALUE} AND $OF_ITS_OWN AND folder_id IN ($marks)", folders.toTypedArray())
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
        // What was done to it while it was only here goes along.
        val (fav, away, locked) = readableDatabase.rawQuery("SELECT fav, away, locked FROM local WHERE id = ?", arrayOf(i.id.toString())).use { c -> List(3) { c.moveToFirst() && c.getInt(it) == 1 } }
        if (fav && !asset.favourite) wait(FAVOURITE, listOf(asset.id), "1")
        if (away && asset.visibility != "archive") wait(ARCHIVE, listOf(asset.id), "1")
        if (locked && asset.visibility != "locked") wait(LOCK, listOf(asset.id), "1")
        join()
        tell()
    }
    fun failed(i: Local, why: String, nextTry: Long) {
        writableDatabase.execSQL("UPDATE local SET error = ?, tries = tries + 1, next_try = ? WHERE id = ?", arrayOf<Any>(why, nextTry, i.id))
        tell()
    }
    /** What did not go, why, and in how many seconds it is due. */
    fun waiting(): String = readableDatabase.rawQuery("SELECT id, error, tries, next_try FROM local WHERE asset_id IS NULL AND $OF_ITS_OWN LIMIT 20", null).use {
        buildString { while (it.moveToNext()) append(", ${it.getLong(0)} ${it.getString(1)} tries ${it.getInt(2)} in ${(it.getLong(3) - System.currentTimeMillis()) / 1000}") }
    }
    fun gone(id: Long) { writableDatabase.execSQL("DELETE FROM local WHERE id = ?", arrayOf<Any>(id)); tell() }
    /** Someone asked for another try now. What was deleted from the library is none of it. */
    fun tryAgain() = writableDatabase.execSQL("UPDATE local SET next_try = 0 WHERE next_try < ${Long.MAX_VALUE}")
    /** The same as `change`, for photos that are only on this phone. */
    fun mark(ids: List<Long>, favourite: Boolean? = null, away: Boolean? = null) {
        writableDatabase.transaction {
            for (id in ids) {
                favourite?.let { execSQL("UPDATE local SET fav = ? WHERE id = ?", arrayOf<Any>(if (it) 1 else 0, id)) }
                away?.let { execSQL("UPDATE local SET away = ? WHERE id = ?", arrayOf<Any>(if (it) 1 else 0, id)) }
            }
        }
        tell()
    }
    /** Out of everything but Locked, or back; known here at once, and by the server when it hears of it. */
    fun lock(files: List<Long>, assets: List<String>, on: Boolean) {
        val to = if (on) 1 else 0
        writableDatabase.transaction {
            for (id in files) execSQL("UPDATE local SET locked = ? WHERE id = ?", arrayOf<Any>(to, id))
            for (id in assets) { execSQL("UPDATE local SET locked = ?1 WHERE asset_id = ?2 OR id IN (SELECT made FROM edited WHERE asset = ?2)", arrayOf<Any>(to, id)); execSQL("UPDATE put_away SET back = ? WHERE asset = ?", arrayOf<Any>(1 - to, id)) }
        }
        wait(LOCK, assets, "$to")
    }
    /** What is in Locked, the newest first. */
    fun locked(): List<Tile> = readableDatabase.rawQuery(
        """SELECT r.id, (SELECT h.id FROM local h WHERE h.asset_id = r.id LIMIT 1), r.video, r.taken, r.duration, r.safe, r.motion, r.fav, r.ratio, r.edit FROM remote r WHERE r.locked = 1
           UNION ALL SELECT NULL, l.id, l.video, l.taken, l.duration, 0, 0, l.fav, CASE WHEN l.width > 0 AND l.height > 0 THEN CAST(l.width AS REAL) / l.height ELSE 1 END, NULL FROM local l WHERE l.locked = 1 AND (l.asset_id IS NULL OR NOT EXISTS (SELECT 1 FROM remote x WHERE x.id = l.asset_id))
           ORDER BY 4 DESC, 1""", null,
    ).use { c -> buildList { while (c.moveToNext()) add(Tile(c.getString(0), c.getLong(1), c.getInt(2) == 1, c.getLong(3), c.getLong(4), c.getInt(5) == 1, 0, c.getInt(6) == 1, c.getInt(7) == 1, c.getFloat(8), lookOf(c.getString(9)))) } }.let(::asEdited)
    fun isLocked(t: Tile): Boolean = if (t.assetId == null) local(t.localId)?.locked == true else asset(t.assetId)?.visibility == "locked"
    /** The files of those that other apps still show. */
    fun lockedHere(): List<Local> = readableDatabase.rawQuery("SELECT * FROM local WHERE locked = 1 ORDER BY taken DESC", null).use { buildList { while (it.moveToNext()) add(it.local()) } }
    /** Written down before a file goes, so that nothing is forgotten when the app ends under it. One whose file stayed does no harm. */
    fun putAway(some: List<PutAway>) = writableDatabase.transaction {
        for (a in some) execSQL("INSERT OR REPLACE INTO put_away VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)", arrayOf<Any>(a.asset, a.name, a.path, a.mime, if (a.video) 1 else 0, a.taken, a.modified, a.size, a.sha1))
    }
    /** Those that somebody wants on the phone again. */
    fun toPutBack(): List<PutAway> = readableDatabase.rawQuery("SELECT * FROM put_away WHERE back = 1", null)
        .use { c -> buildList { while (c.moveToNext()) add(PutAway(c.getString(0), c.getString(1), c.getString(2), c.getString(3), c.getInt(4) == 1, c.getLong(5), c.getLong(6), c.getLong(7), c.getString(8))) } }
    fun isPutBack(asset: String) = writableDatabase.execSQL("DELETE FROM put_away WHERE asset = ?", arrayOf<Any>(asset))

    /** These files went to Android's own trash. */
    fun trashed(ids: List<Long>) { writableDatabase.transaction { for (id in ids) execSQL("DELETE FROM local WHERE id = ?", arrayOf<Any>(id)) }; tell() }
    /** And came back: what was known of them is true again, unless the file is another by now. */
    fun back(files: List<Local>) {
        writableDatabase.transaction { for (f in files) execSQL("UPDATE local SET sha1 = ?, asset_id = ? WHERE id = ? AND size = ?", arrayOf<Any?>(f.sha1, f.assetId, f.id, f.size)) }
        tell()
    }
    /** What was deleted from the library and is still on the phone, the newest first. */
    fun out(folders: Set<String>): List<Tile> = readableDatabase.rawQuery("SELECT id, video, taken, duration FROM local WHERE $OUT AND locked = 0 AND folder_id IN (${folders.joinToString(",") { "?" }}) ORDER BY taken DESC", folders.toTypedArray())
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

    fun keep(said: List<Asset>) {
        val db = writableDatabase
        // The server does not know yet what waits here, so what it says of that is old.
        val later: Map<String, List<Waiting>> = waits().groupBy { it.asset }
        val assets = if (later.isEmpty()) said else said.map { a -> later[a.id].orEmpty().fold(a) { x, w -> after(x, w) } }
        val waitsHere = db.rawQuery("SELECT 1 FROM local WHERE locked = 1 AND asset_id IS NULL LIMIT 1", null).use { it.count > 0 }
        val lock = ArrayList<String>()
        db.transaction {
            for (a in assets) db.insertWithOnConflict("remote", null, ContentValues(17).apply {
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
                put("fav", if (a.favourite) 1 else 0)
                put("ratio", ratio(a.width, a.height))
                put("name", a.originalName)
                put("locked", if (a.visibility == "locked" && a.trashedAt == null) 1 else 0)
                // Taken back here, and the library has yet to hear of it: its pictures are still the edited ones.
                put("edit", a.edit?.updatedAt ?: "-".takeIf { later[a.id].orEmpty().any { w -> w.what == UNEDIT } })
            }, SQLiteDatabase.CONFLICT_REPLACE)
            // Its file goes along, wherever it was locked: while the library is read anew, the wall is the phone's.
            for (a in assets) (if (a.visibility == "locked") 1 else 0).let { db.execSQL("UPDATE local SET locked = ?1 WHERE (asset_id = ?2 OR id IN (SELECT made FROM edited WHERE asset = ?2)) AND locked <> ?1", arrayOf<Any>(it, a.id)) }
            // The same file, added from somewhere else or added again: one photo, and not deleted any more.
            val into = into()
            for (a in assets) if (a.sha1 != null && a.libraryId == into) {
                // Locked here before the library had it: that counts, and the library is told.
                if (waitsHere && a.visibility != "locked" && db.rawQuery("SELECT 1 FROM local WHERE asset_id IS NULL AND sha1 = ? AND locked = 1", arrayOf(a.sha1)).use { it.count > 0 }) lock += a.id
                db.execSQL("UPDATE local SET asset_id = ?, error = NULL, tries = 0, next_try = 0 WHERE asset_id IS NULL AND sha1 = ?", arrayOf(a.id, a.sha1))
                db.execSQL("UPDATE removed SET back = 1 WHERE sha1 = ?", arrayOf(a.sha1))
            }
        }
        if (lock.isNotEmpty()) wait(LOCK, lock, "1")
    }
    fun drop(id: String) {
        // What this phone sent stays out, also when the file is not on it just now. What it never had is no word about a file that comes one day.
        writableDatabase.execSQL("UPDATE removed SET back = 0 WHERE sha1 = (SELECT sha1 FROM remote WHERE id = ? AND library = ?)", arrayOf<Any>(id, into().orEmpty()))
        writableDatabase.execSQL("DELETE FROM remote WHERE id = ?", arrayOf<Any>(id))
        // Nor does the picture that was made of it come back as a photo of its own.
        writableDatabase.execSQL("UPDATE local SET error = 'removed', next_try = ${Long.MAX_VALUE} WHERE asset_id IS NULL AND id IN (SELECT e.made FROM $MADE_HERE WHERE e.asset = ?)", arrayOf<Any>(id))
        writableDatabase.execSQL("UPDATE edited SET asset = NULL, base = 0, sent = 0, at = NULL WHERE asset = ?", arrayOf<Any>(id))
        writableDatabase.execSQL("DELETE FROM waits WHERE asset = ?", arrayOf<Any>(id))
        for (t in listOf("put_away WHERE asset", "placed WHERE asset", "about WHERE id")) writableDatabase.execSQL("DELETE FROM $t = ?", arrayOf<Any>(id))
        // No longer in the library: if it is on the phone, it is only there now.
        writableDatabase.execSQL("INSERT OR REPLACE INTO removed SELECT sha1, 0 FROM local WHERE asset_id = ? AND sha1 IS NOT NULL", arrayOf<Any>(id))
        writableDatabase.execSQL("UPDATE local SET asset_id = NULL, error = 'removed', next_try = ${Long.MAX_VALUE} WHERE asset_id = ?", arrayOf<Any>(id))
    }
    /** Photos that were sent and are not in the copy of the library: archived, in the trash, or gone. The server knows. */
    fun unknown(): List<String> = readableDatabase.rawQuery("SELECT DISTINCT asset_id FROM local WHERE asset_id IS NOT NULL AND asset_id NOT IN (SELECT id FROM remote)", null)
        .use { buildList { while (it.moveToNext()) add(it.getString(0)) } }
    fun forgetLibrary() = writableDatabase.transaction {
        execSQL("DELETE FROM remote")
        // What changed meanwhile, nobody knows: it is all asked for once more.
        execSQL("UPDATE about SET stamp = '' WHERE id NOT GLOB 'l[0-9]*'")
        execSQL("DELETE FROM word WHERE k LIKE 'read:%'")
    }
    fun asset(id: String): Asset? = readableDatabase.rawQuery("SELECT json FROM remote WHERE id = ?", arrayOf(id)).use { if (it.moveToFirst()) json.decodeFromString(Asset.serializer(), it.getString(0)) else null }

    /** What was just done to photos, where the library's copy here has them; the feed says the same a little later. */
    fun change(ids: List<String>, how: (Asset) -> Asset) { keep(ids.mapNotNull(::asset).map(how)); tell() }

    // What was done here and the server is to hear of (Changes.kt)

    /** Done here at once. For the same photo the later one counts. */
    fun wait(what: String, ids: List<String>, value: String) {
        writableDatabase.transaction {
            for (id in ids) {
                if (what == ADD || what == TAKE) execSQL("DELETE FROM waits WHERE asset = ? AND value = ? AND what IN ('$ADD', '$TAKE')", arrayOf<Any>(id, value))
                else execSQL("DELETE FROM waits WHERE asset = ? AND what = ?", arrayOf<Any>(id, what))
                execSQL("INSERT INTO waits (what, asset, value) VALUES (?, ?, ?)", arrayOf<Any>(what, id, value))
            }
        }
        keep(ids.mapNotNull(::asset))
        tell()
    }
    fun waits(most: Int = Int.MAX_VALUE): List<Waiting> = readableDatabase.rawQuery("SELECT n, what, asset, value FROM waits ORDER BY n LIMIT $most", null)
        .use { buildList { while (it.moveToNext()) add(Waiting(it.getLong(0), it.getString(1), it.getString(2), it.getString(3))) } }
    /** The server has heard of these, or will not have them. */
    fun heard(some: List<Waiting>) = writableDatabase.transaction { for (w in some) execSQL("DELETE FROM waits WHERE n = ?", arrayOf<Any>(w.n)) }
    private fun after(a: Asset, w: Waiting): Asset = when (w.what) {
        FAVOURITE -> a.copy(favourite = w.value == "1")
        ARCHIVE -> a.copy(visibility = if (w.value == "1") "archive" else "timeline")
        LOCK -> a.copy(visibility = if (w.value == "1") "locked" else "timeline")
        UNEDIT -> a.copy(edit = null)
        TRASH -> if (w.value.isEmpty()) a.copy(trashedAt = null) else a.copy(trashedAt = a.trashedAt ?: w.value)
        else -> a
    }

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
            """SELECT r.id, (SELECT h.id FROM local h WHERE h.asset_id = r.id LIMIT 1), r.video, r.taken, r.duration, r.safe, r.many, r.motion, r.fav, r.ratio, r.edit FROM remote r WHERE r.shown = 1 AND (r.front IS NULL OR NOT EXISTS (SELECT 1 FROM remote p WHERE p.id = r.front AND p.shown = 1))
               UNION ALL SELECT NULL, l.id, l.video, l.taken, l.duration, 0, 0, 0, l.fav, CASE WHEN l.width > 0 AND l.height > 0 THEN CAST(l.width AS REAL) / l.height ELSE 1 END, NULL FROM local l WHERE l.away = 0 AND l.locked = 0 AND (l.asset_id IS NULL OR NOT EXISTS (SELECT 1 FROM remote x WHERE x.id = l.asset_id))
               ORDER BY 4 DESC, 1""", null,
        ).use { c -> while (c.moveToNext()) out += Tile(c.getString(0), c.getLong(1), c.getInt(2) == 1, c.getLong(3), c.getLong(4), c.getInt(5) == 1, c.getInt(6), c.getInt(7) == 1, c.getInt(8) == 1, c.getFloat(9), lookOf(c.getString(10))) }
        return asEdited(out)
    }

    /** Archived here, and not in the library: the library's own are asked of the server. */
    fun away(): List<Tile> = readableDatabase.rawQuery("SELECT id, video, taken, duration, fav, width, height FROM local WHERE away = 1 AND locked = 0 AND asset_id IS NULL ORDER BY taken DESC", null)
        .use { c -> buildList { while (c.moveToNext()) add(Tile(null, c.getLong(0), c.getInt(1) == 1, c.getLong(2), c.getLong(3), false, favourite = c.getInt(4) == 1, ratio = ratio(c.getInt(5), c.getInt(6)))) } }

    // Edited photos (ui/Edits.kt)

    /** @param was the original's file while it is there, or 0 @param kept its original is in the library, and this the edit that is there, or on its way */
    private class Remade(val made: Long, val asset: String?, val was: Long, val kept: Boolean, val counts: Boolean, val ratio: Float)
    private fun remade(): List<Remade> = readableDatabase.rawQuery(
        """SELECT e.made, e.asset, coalesce(o.id, 0), r.id IS NOT NULL, e.sent = 0 OR e.at = coalesce(r.edit, ''), m.width, m.height FROM $MADE_HERE
           LEFT JOIN local o ON o.id = e.was AND o.size = e.was_size LEFT JOIN remote r ON r.id = e.asset""", null,
    ).use { c -> buildList { while (c.moveToNext()) add(Remade(c.getLong(0), c.getString(1), c.getLong(2), c.getInt(3) == 1, c.getInt(4) == 1, ratio(c.getInt(5), c.getInt(6)))) } }
    /** What is not shown by itself, by its key, and what is there for it: in the library the photo, and before that the picture that was made of it. */
    private fun under(of: List<Remade> = remade()): Map<String, String> = buildMap {
        for (e in of) if (e.kept) { put("l${e.made}", e.asset!!); if (e.was != 0L) put("l${e.was}", e.asset) } else if (e.was != 0L) put("l${e.was}", "l${e.made}")
    }
    /** An edited photo is there once, and is looked at as it is now: from the file that was made here, or as the library has it. */
    private fun asEdited(all: List<Tile>): List<Tile> {
        val of = remade()
        if (of.isEmpty() && all.none { it.look.isNotEmpty() }) return all
        val under = under(of)
        val here = of.filter { it.kept && it.counts }.associateBy { it.asset }
        return all.mapNotNull { t ->
            if (t.key in under) return@mapNotNull null
            val e = t.assetId?.let(here::get)
            if (e != null) t.with(e.made, "m${e.made}", e.ratio) else if (t.editedThere) t.with(0, t.look, t.ratio) else t
        }
    }
    private fun Tile.with(file: Long, look: String, ratio: Float) = Tile(assetId, file, video, takenAt, durationMs, safe, stack, false, favourite, ratio, look)

    /** What was done to this photo on this phone, whether it is the original or the picture that was made of it; nothing where the library's edit is another by now. */
    fun editOf(t: Tile): Edited? = edits("(m.id = ?1 OR o.id = ?1 OR e.asset = ?2) AND (e.sent = 0 OR r.id IS NULL OR e.at = coalesce(r.edit, '')) LIMIT 1", t.localId.toString(), t.assetId.orEmpty()).firstOrNull()
    private fun edits(where: String, vararg with: String): List<Edited> = readableDatabase.rawQuery(
        """SELECT e.made, e.was, e.asset, e.edit, e.base, e.sent, e.at, m.id IS NOT NULL FROM edited e LEFT JOIN local m ON m.id = e.made AND m.size = e.size AND m.modified = e.modified
           LEFT JOIN local o ON o.id = e.was AND o.size = e.was_size LEFT JOIN remote r ON r.id = e.asset WHERE $where""", with,
    ).use { buildList { while (it.moveToNext()) add(Edited(it.getLong(0), it.getLong(1), it.getString(2), it.getString(3), it.getInt(4), it.getInt(5), it.getString(6), it.getInt(7) == 1)) } }
    /** The photo it was made of, or null when that is nowhere any more. */
    fun first(e: Edited): Tile? = e.asset?.let(::asset)?.takeIf { it.trashedAt == null }?.let(::first)
        ?: local(e.was)?.let { Tile(null, it.id, it.video, it.takenAt, it.durationMs, false, ratio = ratio(it.width, it.height)) }
    /** A photo of the library as it was before anything was done to it. */
    fun first(a: Asset): Tile {
        val file = localOf(a.id)
        // The library says how large the picture is that was made of it. Of the original only its file does.
        return tileOf(a).run { Tile(assetId, file?.id ?: 0, video, takenAt, durationMs, safe, stack, motion, favourite, if (a.edit == null) ratio else file?.let { ratio(it.width, it.height) } ?: 0f, if (a.edit == null) "" else "o") }
    }
    /** Those, and the originals under them that are not in the library yet: what is done to one is done to both. */
    fun withFirst(tiles: List<Tile>): List<Tile> = tiles.flatMap { t -> listOfNotNull(t, if (t.assetId == null) editOf(t)?.takeIf { it.made == t.localId }?.let(::first) else null) }.distinctBy { it.key }
    /** All that this phone has of these photos: the original and what was made of it. */
    fun filesOf(tiles: List<Tile>): List<Local> = tiles.flatMap { t -> listOfNotNull(t.localId.takeIf { it != 0L }?.let(::local), t.assetId?.let(::localOf)) + edits("e.asset = ?1 AND m.id IS NOT NULL", t.assetId ?: "-").mapNotNull { local(it.made) } }.distinctBy { it.id }
    /** @param of the original, `size` and `modified` those of the picture as the phone has it now @param base the library's edit that this one goes on from */
    fun edited(made: Long, size: Long, modified: Long, of: Tile, edit: String, base: Int) {
        val was = (if (of.localId != 0L) local(of.localId) else of.assetId?.let(::localOf))
        unedited(of)
        writableDatabase.execSQL("INSERT OR REPLACE INTO edited (made, size, modified, was, was_size, asset, edit, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", arrayOf<Any?>(made, size, modified, was?.id ?: 0, was?.size ?: 0, of.assetId ?: was?.assetId, edit, base))
        tell()
    }
    fun unedited(of: Tile) { editOf(of)?.let(::forget); tell() }
    /** The picture is a photo like any other from now on, if it is still there. */
    fun forget(e: Edited) = writableDatabase.execSQL("DELETE FROM edited WHERE made = ?", arrayOf<Any>(e.made))
    /** A picture that the library is to have beside its original, which is there. */
    fun toSend(): Edited? = edits("m.id IS NOT NULL AND e.sent = 0 AND r.id IS NOT NULL").firstOrNull { asset(it.asset!!)?.trashedAt == null }
    /** Those of locked photos that the library has as they are here. @param some only of these */
    fun madeOfLocked(some: Set<String>?): List<Edited> = edits("m.id IS NOT NULL AND e.sent > 0 AND r.locked = 1 AND e.at = coalesce(r.edit, '')").filter { some == null || it.asset in some }
    /** Pictures of an edit that is no longer the one that counts. */
    fun old(): List<Edited> = edits("e.sent > 0 AND r.id IS NOT NULL AND e.at <> coalesce(r.edit, '')")
    /** The library has it. What was done to the same photo meanwhile goes on from there. @return false when somebody took it back meanwhile */
    fun kept(e: Edited, asset: Asset): Boolean {
        val now = asset.edit ?: return true
        keep(listOf(asset))
        writableDatabase.execSQL("UPDATE edited SET sent = ?, at = ?, base = ? WHERE made = ? AND asset = ?", arrayOf<Any>(now.revision, now.updatedAt, now.revision, e.made, asset.id))
        writableDatabase.execSQL("UPDATE edited SET base = ? WHERE asset = ? AND sent = 0", arrayOf<Any>(now.revision, asset.id))
        tell()
        return edits("e.asset = ?1", asset.id).isNotEmpty()
    }

    // What can go (ui/Cleanup.kt), and journeys (ui/Trips.kt)

    /**
     * The photos on this phone, for the rules of what can go. One that is a favourite, edited or in an album,
     * or that somebody said to keep, says so; what is locked or archived is not among them.
     */
    fun loose(): List<Loose> = readableDatabase.rawQuery(
        """SELECT l.id, l.taken, l.width, l.height, l.size, l.sha1, k.light, k.colour, k.sharp, l.video, l.folder, l.name,
              l.fav = 1 OR coalesce(r.fav, 0) = 1 OR coalesce(k.keep, 0) = 1 OR l.id IN (SELECT made FROM edited) OR l.id IN (SELECT was FROM edited) OR l.id IN (SELECT file FROM joins)
              OR EXISTS (SELECT 1 FROM placed p WHERE p.asset = l.asset_id) OR EXISTS (SELECT 1 FROM waits w WHERE w.asset = l.asset_id AND w.what = '$ADD')
           FROM local l LEFT JOIN looked k ON k.id = l.id AND k.stamp = l.size || ':' || l.modified LEFT JOIN remote r ON r.id = l.asset_id
           WHERE l.locked = 0 AND l.away = 0 AND (r.id IS NULL OR r.shown = 1)""", null,
    ).use { c ->
        buildList {
            while (c.moveToNext()) {
                val light = if (c.isNull(6)) null else c.getBlob(6)
                val small = light?.takeIf { it.isNotEmpty() }?.let { SmallPicture(ints(it), ints(c.getBlob(7))) }
                add(Loose("l${c.getLong(0)}", c.getLong(1), c.getInt(2), c.getInt(3), c.getLong(4), c.getString(5), small, if (c.isNull(8)) null else c.getDouble(8),
                    c.getInt(9) == 1, ofScreen(c.getString(10), c.getString(11)), sentBySomebody(c.getString(10), c.getString(11)), c.getInt(12) == 1))
            }
        }
    }
    private fun ints(b: ByteArray) = IntArray(b.size) { b[it].toInt() and 0xff }
    /** Pictures that nobody looked into yet, or that changed since, the newest first. */
    fun toLook(most: Int): List<Local> = readableDatabase.rawQuery("SELECT l.* $NOT_LOOKED ORDER BY l.taken DESC LIMIT $most", null).use { buildList { while (it.moveToNext()) add(it.local()) } }
    fun leftToLook(): Int = readableDatabase.rawQuery("SELECT count(*) $NOT_LOOKED", null).use { it.moveToFirst(); it.getInt(0) }
    fun lookedAt(some: List<Looked>) = writableDatabase.transaction {
        fun bytes(a: IntArray?) = ByteArray(a?.size ?: 0) { a!![it].toByte() }
        for (s in some) execSQL("INSERT INTO looked VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT (id) DO UPDATE SET light = excluded.light, colour = excluded.colour, sharp = excluded.sharp, keep = CASE WHEN stamp = excluded.stamp THEN keep ELSE 0 END, stamp = excluded.stamp",
            arrayOf<Any?>(s.file.id, "${s.file.size}:${s.file.modified}", bytes(s.small?.light), bytes(s.small?.colour), s.sharp))
    }
    /** Files that are as large as another, and whose checksum nobody has reckoned: they may be the same. */
    fun sameSize(): List<Local> = readableDatabase.rawQuery("SELECT * FROM local WHERE sha1 IS NULL AND locked = 0 AND size IN (SELECT size FROM local WHERE locked = 0 GROUP BY size HAVING count(*) > 1)", null)
        .use { buildList { while (it.moveToNext()) add(it.local()) } }
    /** Somebody said that these stay, or takes that back. */
    fun stays(files: List<Long>, on: Boolean) {
        writableDatabase.transaction {
            for (id in files) execSQL("INSERT INTO looked (id, stamp, keep) SELECT id, size || ':' || modified, ?1 FROM local WHERE id = ?2 ON CONFLICT (id) DO UPDATE SET keep = excluded.keep, light = CASE WHEN stamp = excluded.stamp THEN light END, stamp = excluded.stamp", arrayOf<Any>(if (on) 1 else 0, id))
        }
        tell()
    }
    /**
     * The photos of the library that go along when these files go: not those of which the phone keeps
     * the same file under another name. That one is the photo from then on.
     */
    fun goWith(files: List<Local>): List<String> {
        val ids = files.mapTo(HashSet()) { it.id }
        return files.mapNotNull { it.assetId }.distinct().filter { a ->
            readableDatabase.rawQuery("SELECT id FROM local WHERE asset_id = ?1 OR (sha1 IS NOT NULL AND sha1 IN (SELECT sha1 FROM local WHERE asset_id = ?1))", arrayOf(a)).use { c -> generateSequence { if (c.moveToNext()) c.getLong(0) else null }.all { it in ids } }
        }
    }

    /** What the wall has, with the day and the place of each where they are known. @param day of a moment, by the phone's own clock */
    fun taken(day: (Long) -> Int): List<Taken> {
        val under = under()
        val towns = HashMap<Town, Point?>()
        return readableDatabase.rawQuery("WITH $FINDABLE SELECT p.key, p.taken, p.name, p.folder, a.city, a.state, a.country, a.lat, a.lon, a.day FROM p LEFT JOIN about a ON a.id = p.key WHERE p.tile = p.key", null).use { c ->
            buildList {
                while (c.moveToNext()) {
                    val key = c.getString(0)
                    if (key in under) continue
                    val town = if (c.isNull(4) || c.isNull(6)) null else Town(c.getString(4), c.getString(5), c.getString(6))
                    // Of those in the library only the town is known here, which is near enough.
                    val at = if (!c.isNull(7)) Point(c.getDouble(7), c.getDouble(8)) else town?.let { towns.getOrPut(it) { Towns.here.where(it) } }
                    add(Taken(key, c.getLong(1), if (c.isNull(9)) day(c.getLong(1)) else c.getInt(9), at, town?.city, c.getString(6), ofScreen(c.getString(3).orEmpty(), c.getString(2).orEmpty())))
                }
            }
        }
    }
    fun answered(): List<Pair<Int, Int>> = readableDatabase.rawQuery("SELECT first, last FROM answered", null).use { buildList { while (it.moveToNext()) add(it.getInt(0) to it.getInt(1)) } }
    fun answer(first: Int, last: Int, on: Boolean) {
        writableDatabase.execSQL(if (on) "INSERT OR IGNORE INTO answered VALUES (?, ?)" else "DELETE FROM answered WHERE first = ? AND last = ?", arrayOf<Any>(first, last))
        tell()
    }

    /** An album of these, at once here, and on the server when it hears of it. What is not in the library yet comes into it later. */
    fun makeAlbum(name: String, tiles: List<Tile>) {
        val id = NEW + UUID.randomUUID()
        wait(MAKE, listOf(id), name)
        writableDatabase.transaction { for (t in tiles) if (t.assetId == null) execSQL("INSERT OR IGNORE INTO joins SELECT ?, id, size FROM local WHERE id = ?", arrayOf<Any>(id, editOf(t)?.takeIf { it.made == t.localId && local(it.was) != null }?.was ?: t.localId)) }
        wait(ADD, tiles.mapNotNull { it.assetId }, id)
    }
    /** The albums that the server does not have yet. */
    fun newAlbums(): List<Waiting> = waits().filter { it.what == MAKE }
    /** The server has it, under a name of its own; null: it will not have it. */
    fun made(w: Waiting, id: String?) {
        writableDatabase.transaction {
            execSQL("DELETE FROM waits WHERE n = ?", arrayOf<Any>(w.n))
            if (id == null) { execSQL("DELETE FROM waits WHERE value = ?", arrayOf<Any>(w.asset)); execSQL("DELETE FROM joins WHERE album = ?", arrayOf<Any>(w.asset)) }
            else { execSQL("UPDATE waits SET value = ? WHERE value = ? AND what = '$ADD'", arrayOf<Any>(id, w.asset)); execSQL("UPDATE joins SET album = ? WHERE album = ?", arrayOf<Any>(id, w.asset)) }
        }
        tell()
    }
    /** Those that have come into the library since go into their albums. */
    fun join() {
        val all = readableDatabase.rawQuery("SELECT j.album, j.file, l.asset_id FROM joins j JOIN local l ON l.id = j.file AND l.size = j.size WHERE l.asset_id IS NOT NULL AND j.album NOT GLOB '$NEW*'", null)
            .use { buildList { while (it.moveToNext()) add(Triple(it.getString(0), it.getLong(1), it.getString(2))) } }
        for ((album, some) in all.groupBy { it.first }) {
            wait(ADD, some.map { it.third }.distinct(), album)
            writableDatabase.transaction { for (s in some) execSQL("DELETE FROM joins WHERE album = ? AND file = ?", arrayOf<Any>(album, s.second)) }
        }
    }

    // Looking for photos: all of it is here, and no server is asked

    /**
     * The photos that all of it is true of, the newest first; of a stack the one that stands for it.
     * A word may be in the name, the folder, the place, the camera, a tag, what somebody wrote, an
     * album's name, or be a year or a month.
     * @param months what the months are called in the phone's language, January first
     */
    fun find(s: Search, albums: List<Album>, zone: ZoneId, months: List<String>): List<Tile> {
        val parts = s.parts
        val where = ArrayList<String>()
        val with = ArrayList<String>()
        fun on(sql: String, vararg v: String) { where += sql; with += v }
        s.time(zone)?.let { where += "p.taken BETWEEN ${it.first} AND ${it.last}" }
        s.place?.let { p -> on("a.country = ?", p.country); p.state?.let { on("a.state = ?", it) }; p.city?.let { on("a.city = ?", it) } }
        s.camera?.let { on("a.camera = ?", it) }
        s.kind?.let { where += "p.video = ${if (it == Search.Kind.VIDEOS) 1 else 0}" }
        if (s.favourites) where += "p.fav = 1"
        // A tag brings those under it: "Trips" has "Trips/Nepal" too.
        s.tag?.let { t -> on("(instr(a.tags, char(10) || ? || char(10)) > 0 OR instr(a.tags, char(10) || ? || '/') > 0)", t, t) }
        if (s.loose) where += "NOT EXISTS (SELECT 1 FROM placed x WHERE x.asset = p.key)"
        class Part(val word: String) {
            val within = albums.filter { word in plain(it.name) }.flatMapTo(HashSet()) { inAlbum(it.id) }
            val year = word.toIntOrNull()?.takeIf { it in 1800..2200 }
            val month = if (word.length < 3) 0 else months.indexOfFirst { plain(it).startsWith(word) } + 1
        }
        val each = parts.map(::Part)
        val dated = each.any { it.year != null || it.month > 0 }
        val tiles = HashSet<String>()
        readableDatabase.rawQuery("WITH $FINDABLE SELECT p.tile, p.key, p.taken, p.name, p.folder, a.words FROM p LEFT JOIN about a ON a.id = p.key" + if (where.isEmpty()) "" else " WHERE " + where.joinToString(" AND "), with.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                val tile = c.getString(0)
                if (tile in tiles) continue
                if (each.isNotEmpty()) {
                    val said = plain(c.getString(3).orEmpty() + "\n" + c.getString(4).orEmpty()) + "\n" + c.getString(5).orEmpty()
                    val day = if (dated) Instant.ofEpochMilli(c.getLong(2)).atZone(zone) else null
                    if (!each.all { it.word in said || (it.within.isNotEmpty() && c.getString(1) in it.within) || (day != null && (it.year == day.year || it.month == day.monthValue)) }) continue
                }
                tiles += tile
            }
        }
        if (tiles.isEmpty()) return emptyList()
        // What is true of an original is true of the picture that stands for it.
        val under = under()
        val keys = if (under.isEmpty()) tiles else tiles.mapTo(HashSet()) { under[it] ?: it }
        return wall().filter { it.key in keys }
    }
    private fun inAlbum(id: String): List<String> = readableDatabase.rawQuery("SELECT asset FROM placed WHERE album = ?", arrayOf(id)).use { buildList { while (it.moveToNext()) add(it.getString(0)) } }

    /** Each place there are photos of and its newest photo, by how many: countries, or with `towns` each town. */
    fun places(towns: Boolean): List<Pair<Place, Tile>> {
        val by = if (towns) "a.country, a.state, a.city" else "a.country"
        val found = readableDatabase.rawQuery("WITH $FINDABLE SELECT $by, count(*), max(p.taken), p.tile FROM p JOIN about a ON a.id = p.key WHERE a.country IS NOT NULL${if (towns) " AND a.city IS NOT NULL" else ""} GROUP BY $by ORDER BY count(*) DESC", null).use { c ->
            buildList {
                while (c.moveToNext()) {
                    val n = if (towns) 3 else 1
                    add(Place(c.getString(0), countryName(c.getString(0)), if (towns) c.getString(1) else null, if (towns) c.getString(2) else null, c.getInt(n)) to c.getString(n + 2))
                }
            }
        }
        val tiles = if (found.isEmpty()) emptyMap() else wall().associateBy { it.key }
        val under = if (found.isEmpty()) emptyMap() else under()
        return found.mapNotNull { (p, key) -> tiles[under[key] ?: key]?.let { p to it } }
    }
    fun cameras(): List<Pair<String, Int>> = readableDatabase.rawQuery("WITH $FINDABLE SELECT a.camera, count(*) FROM p JOIN about a ON a.id = p.key WHERE a.camera IS NOT NULL GROUP BY a.camera ORDER BY 2 DESC", null)
        .use { buildList { while (it.moveToNext()) add(it.getString(0) to it.getInt(1)) } }
    fun tags(): List<Pair<String, Int>> = readableDatabase.rawQuery("WITH $FINDABLE SELECT a.tags FROM p JOIN about a ON a.id = p.key WHERE a.tags <> ''", null)
        .use { c -> buildList { while (c.moveToNext()) addAll(c.getString(0).split("\n").filter(String::isNotEmpty)) } }.groupingBy { it }.eachCount().toList().sortedBy { it.first.lowercase() }

    // What there is to find (Known.kt)

    fun learn(some: List<Fact>) = writableDatabase.transaction {
        for (f in some) execSQL("INSERT OR REPLACE INTO about VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", arrayOf<Any?>(f.key, f.stamp, f.country, f.state, f.city, f.camera, plain(f.words.filterNotNull().joinToString("\n")), if (f.tags.isEmpty()) "" else f.tags.joinToString("\n", "\n", "\n"), f.at?.lat, f.at?.lon, f.day))
    }
    /** Photos of the library that nothing is known of yet, or only something old, the newest first. */
    fun toAsk(most: Int): List<String> = readableDatabase.rawQuery("SELECT r.id FROM remote r LEFT JOIN about a ON a.id = r.id WHERE r.shown = 1 AND (a.id IS NULL OR a.stamp = '') ORDER BY r.taken DESC LIMIT $most", null)
        .use { buildList { while (it.moveToNext()) add(it.getString(0)) } }
    /** Photos that only the phone has and that were not read yet, or changed since. @param how is part of the stamp: read another way, there may be more */
    fun toRead(most: Int, how: String): List<Local> = readableDatabase.rawQuery(
        "SELECT l.* FROM local l LEFT JOIN about a ON a.id = 'l' || l.id WHERE l.locked = 0 AND (l.asset_id IS NULL OR NOT EXISTS (SELECT 1 FROM remote x WHERE x.id = l.asset_id)) AND (a.id IS NULL OR a.stamp <> l.size || ':' || l.modified || ?) ORDER BY l.taken DESC LIMIT $most", arrayOf(how),
    ).use { buildList { while (it.moveToNext()) add(it.local()) } }
    /** It changed in the library, perhaps its place or its words. */
    fun unsure(id: String) = writableDatabase.execSQL("UPDATE about SET stamp = '' WHERE id = ?", arrayOf<Any>(id))
    fun place(album: String, asset: String, on: Boolean) = writableDatabase.execSQL(if (on) "INSERT OR IGNORE INTO placed VALUES (?, ?)" else "DELETE FROM placed WHERE album = ? AND asset = ?", arrayOf<Any>(album, asset))
    /** All that is in an album; null when there is no such album any more. */
    fun placed(album: String, assets: Set<String>?) = writableDatabase.transaction {
        execSQL("DELETE FROM placed WHERE album = ?", arrayOf<Any>(album))
        for (a in assets.orEmpty()) execSQL("INSERT OR IGNORE INTO placed VALUES (?, ?)", arrayOf<Any>(album, a))
        if (assets == null) execSQL("DELETE FROM word WHERE k = ?", arrayOf<Any>("read:$album"))
        else execSQL("INSERT OR REPLACE INTO word VALUES (?, '1')", arrayOf<Any>("read:$album"))
    }

    /** The months there are photos of, the newest first, as "2026-12": what one can look for by time. */
    fun months(): List<String> = readableDatabase.rawQuery("SELECT DISTINCT strftime('%Y-%m', taken / 1000, 'unixepoch', 'localtime') FROM (SELECT taken FROM remote WHERE shown = 1 UNION ALL SELECT taken FROM local WHERE locked = 0) ORDER BY 1 DESC", null)
        .use { buildList { while (it.moveToNext()) add(it.getString(0)) } }

    fun counts(folders: Set<String>): Counts {
        val marks = folders.joinToString(",") { "?" }
        val at = folders.toTypedArray()
        fun n(sql: String, a: Array<String>? = null) = readableDatabase.rawQuery(sql, a).use { it.moveToFirst(); it.getInt(0) }
        return Counts(
            safe = n("SELECT count(*) FROM remote WHERE shown = 1 AND safe = 1"),
            sent = n("SELECT count(*) FROM remote WHERE shown = 1 AND safe = 0"),
            onlyHere = n("SELECT count(*) FROM local WHERE asset_id IS NULL AND $OF_ITS_OWN AND next_try < ${Long.MAX_VALUE} AND folder_id IN ($marks)", at),
            library = n("SELECT count(*) FROM remote WHERE shown = 1"),
            out = n("SELECT count(*) FROM local WHERE $OUT AND locked = 0 AND folder_id IN ($marks)", at),
        )
    }

    /** Signed out: nothing of the library stays, nor where its feed was. */
    fun leave() {
        writableDatabase.transaction { execSQL("DELETE FROM remote"); execSQL("DELETE FROM waits"); execSQL("DELETE FROM joins"); execSQL("DELETE FROM placed"); execSQL("DELETE FROM about WHERE id NOT GLOB 'l[0-9]*'"); execSQL("DELETE FROM word WHERE k NOT IN ('whose', 'media')") }
        tell()
    }

    private fun Cursor.local(): Local {
        fun s(n: String) = getString(getColumnIndexOrThrow(n))
        fun l(n: String) = getLong(getColumnIndexOrThrow(n))
        return Local(l("id"), l("video") == 1L, s("folder_id"), s("folder"), s("name"), s("mime"), l("size"), l("modified"), l("taken"), l("duration"), l("width").toInt(), l("height").toInt(), s("sha1"), s("asset_id"), l("tries").toInt(), s("error"), l("locked") == 1L)
    }

    companion object {
        /** What is looked into: no video, and nothing that is locked. */
        private const val NOT_LOOKED = "FROM local l LEFT JOIN looked k ON k.id = l.id AND k.stamp = l.size || ':' || l.modified WHERE l.video = 0 AND l.locked = 0 AND k.light IS NULL"
        const val FAVOURITE = "favourite"
        const val ARCHIVE = "archive"
        const val LOCK = "lock"
        /** `value` is when, or nothing when it came back. */
        const val TRASH = "trash"
        /** The library's edit is taken back; `value` is which. */
        const val UNEDIT = "unedit"
        const val ADD = "add"
        const val TAKE = "take"
        /** An album that was made here: `asset` is what it is called until the server has it, and `value` its name. */
        const val MAKE = "make"
        const val NEW = "new:"
    }
}

/** By its folder or its name, which Android gives in English everywhere. */
internal fun ofScreen(folder: String, name: String) = folder.contains("screenshot", true) || name.startsWith("screenshot", true)
/** It came in a message or from the web, and is not what a camera wrote. */
internal fun sentBySomebody(folder: String, name: String) = FROM_OTHERS.containsMatchIn(folder) || "-WA\\d{4}".toRegex().containsMatchIn(name)
private val FROM_OTHERS = Regex("whatsapp|telegram|signal|messenger|viber|download|bluetooth|quick share|nearby|messages", RegexOption.IGNORE_CASE)

private fun millis(iso: String): Long = runCatching { Instant.parse(iso).toEpochMilli() }.getOrElse { runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrDefault(0) }
