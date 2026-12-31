package app.pixelroll.android

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.Key
import java.security.KeyStoreSpi
import java.security.MessageDigest
import java.security.Provider
import java.security.SecureRandom
import java.security.Security
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.util.Collections
import java.util.Date
import java.util.Enumeration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest

/** A photo on the phone, as FakeMedia has it. */
data class Shot(val id: Long, val folder: String = "Camera", val bytes: ByteArray = "photo $id".toByteArray(), val modified: Long = 1000, val video: Boolean = false, val name: String = "$id.jpg", val path: String = "DCIM/$folder/")

/** MediaStore, as far as Phone.kt asks it. */
class FakeMedia : ContentProvider() {
    val shots = Collections.synchronizedMap(sortedMapOf<Long, Shot>())
    var generation = 1L
    fun put(s: Shot) { shots[s.id] = s; generation++ }
    override fun onCreate() = true
    override fun call(method: String, arg: String?, extras: Bundle?) = Bundle().apply { putString("version", "v1"); putLong("generation", generation); putString("android.intent.extra.TEXT", "v1"); putLong("android.intent.extra.INDEX", generation) }
    override fun query(uri: Uri, columns: Array<String>?, where: String?, args: Array<String>?, sort: String?): Cursor = MatrixCursor(columns!!).apply {
        val one = uri.lastPathSegment?.toLongOrNull()
        for (s in shots.values.toList()) if (s.id !in pending && (one == null || s.id == one)) addRow(columns.map<String, Any?> { c ->
            when (c) {
                "_id" -> s.id; "media_type" -> if (s.video) 3 else 1; "bucket_id", "bucket_display_name" -> s.folder; "_display_name" -> s.name; "mime_type" -> "image/jpeg"; "_size" -> s.bytes.size
                "date_modified" -> s.modified; "datetaken" -> s.id * 1000; "width", "height" -> 10; "relative_path" -> s.path; "_data" -> null; else -> 0
            }
        })
    }
    /** What an app is putting there: nobody else sees it until it says that it is whole. */
    val pending = mutableSetOf<Long>()
    /** Folders that this app may not write into. */
    var shut = "Android/"
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        val id = uri.lastPathSegment!!.toLong()
        val f = written[id] ?: File.createTempFile("shot", null).apply { deleteOnExit(); writeBytes(shots[id]!!.bytes) }
        return ParcelFileDescriptor.open(f, if ("w" in mode) ParcelFileDescriptor.MODE_READ_WRITE else ParcelFileDescriptor.MODE_READ_ONLY)
    }
    override fun getType(uri: Uri) = "image/jpeg"
    private val written = HashMap<Long, File>()
    private var last = 0L
    override fun insert(uri: Uri, values: ContentValues?): Uri {
        val path = values!!.getAsString("relative_path")
        require(!path.startsWith(shut)) { "Primary directory not allowed" }
        // Android gives a number once only.
        val id = maxOf(last, shots.keys.maxOrNull() ?: 0) + 100
        last = id
        shots[id] = Shot(id, path.trimEnd('/').substringAfterLast('/'), ByteArray(0), name = values.getAsString("_display_name"), path = path)
        pending += id
        written[id] = File.createTempFile("shot", null).apply { deleteOnExit() }
        return Uri.withAppendedPath(uri, "$id")
    }
    override fun delete(uri: Uri, where: String?, args: Array<String>?): Int { val id = uri.lastPathSegment!!.toLong(); pending -= id; written -= id; return if (shots.remove(id) != null) 1 else 0 }
    override fun update(uri: Uri, values: ContentValues?, where: String?, args: Array<String>?): Int {
        val id = uri.lastPathSegment!!.toLong()
        if (values!!.getAsInteger("is_pending") == 0) { pending -= id; put(shots[id]!!.copy(bytes = written.remove(id)!!.readBytes())) }
        return 1
    }
}

/** One library on a server: what is sent to it, what is asked of it, and a feed that can start anew. */
class FakeLibrary : AutoCloseable {
    class Photo(val id: String, val sum: String, val library: String = "lib_1", var visibility: String = "timeline", var trashed: Boolean = false)
    val server = MockWebServer()
    val photos = Collections.synchronizedMap(linkedMapOf<String, Photo>())
    val sizes = HashMap<String, Int>()
    private val originals = HashMap<String, ByteArray>()
    /** What an original says, instead of what it is; null: there is no way to it. */
    var spoils: (ByteArray) -> ByteArray? = { it }
    /** Photos that are somebody else's: they are not to be changed. */
    val theirs = mutableSetOf<String>()
    /** The files that came, by checksum, as often as they came. */
    val came: MutableList<String> = Collections.synchronizedList(mutableListOf())
    var reset = false
    /** What it says of a photo besides, as in `"place":{…}`; how many it was asked about; and what is in its albums, by "alb_" and their name. */
    val about = HashMap<String, String>()
    var viewed = 0
    val albums = linkedMapOf<String, List<String>>()
    /** Photos of which it says what no app can read. */
    val odd = mutableSetOf<String>()
    /** What the feed says next, once. */
    @Volatile var says = ""
    var out = false
    /** What it finds out about a photo when it is asked to prove it; null: it does not say. */
    @Volatile var proof: (Photo) -> String? = { p -> """{"assetId":"${p.id}","at":"2026-12-24T00:00:00Z","proven":true,"copies":{"good":1,"wanted":1},"libraryId":"${p.library}","sizeBytes":${sizes[p.sum]},"checksum":"${p.sum}"}""" }
    @Volatile var proveCode = 200
    /** Set, it takes this many questions at once and one more every two seconds, as api-edge does (30 a minute). */
    var limit: Double? = null
    private var left = -1.0
    private var last = 0L
    private fun refused(): Boolean = synchronized(this) {
        val most = limit ?: return false
        val now = android.os.SystemClock.elapsedRealtime()
        left = if (left < 0) most else minOf(most, left + (now - last) / 1000.0 * most / 60)
        last = now
        if (left >= 1) { left--; false } else true
    }
    val asked: MutableList<Int> = Collections.synchronizedList(mutableListOf())
    /** An upload waits here when it is set, until it is counted down. */
    @Volatile var hold: CountDownLatch? = null
    @Volatile var arrived = CountDownLatch(1)
    val url get() = server.url("/").toString()

    private fun json(p: Photo) = if (p.id in odd) """{"id":"${p.id}","takenAt":7}""" else """{"id":"${p.id}","libraryId":"${p.library}","checksum":"${p.sum}","ownerId":"usr_1","kind":"image","mime":"image/jpeg","sizeBytes":${sizes[p.sum] ?: 1},"takenAt":"2026-12-24T00:00:00Z","visibility":"${p.visibility}","trashedAt":${if (p.trashed) "\"2026-12-24T00:00:00Z\"" else "null"},"replicaState":"ok","copies":{"verified":1,"wanted":1}}"""
    private fun ok(data: String, cursor: String? = null) = MockResponse(body = """{"data":$data,"meta":{"requestId":"r","cursor":${cursor?.let { "\"$it\"" }}}}""")

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.url.encodedPath
                if (out) return MockResponse(401, body = """{"error":{"code":"unauthenticated","message":"Sign in again"}}""")
                return when {
                    path.endsWith("/tenants") -> ok("""{"libraries":[{"id":"lib_1","name":"Photos","role":"owner"}]}""")
                    path.endsWith("/changes") -> if (reset && request.url.queryParameter("since") != "now") { reset = false; ok("""{"changes":[],"cursor":"c0","more":false,"reset":true}""") } else ok("""{"changes":[${says.also { says = "" }}],"cursor":"c1","more":false,"reset":false}""")
                    path.endsWith("/trash") -> ok("[" + photos.values.toList().filter { it.trashed }.joinToString(",", transform = ::json) + "]")
                    path.endsWith("/search") -> ok("[" + request.body!!.utf8().let { b -> photos.values.toList().filter { "\"visibility\":\"${it.visibility}\"" in b && !it.trashed } }.joinToString(",", transform = ::json) + "]")
                    path.endsWith("assets:prove") -> if (refused()) MockResponse(429, okhttp3.Headers.headersOf("Retry-After", "2"), """{"error":{"code":"rate_limited","message":"slower"}}""")
                    else if (proveCode != 200) MockResponse(proveCode, body = """{"error":{"code":"internal_error","message":"no"}}""")
                    else Regex("ast_\\w+").findAll(request.body!!.utf8()).toList().let { ids -> asked += ids.size; ok("""{"proofs":[${ids.mapNotNull { photos[it.value]?.let(proof) }.joinToString(",")}]}""") }
                    path.endsWith("assets:view") -> Regex("ast_\\w+").findAll(request.body!!.utf8()).mapNotNull { photos[it.value] }.toList().let { all -> viewed += all.size; ok("""{"assets":{${all.joinToString(",") { "\"${it.id}\":{\"id\":\"${it.id}\",\"takenAt\":1${about[it.id]?.let { a -> ",$a" }.orEmpty()}}" }}}}""") }
                    path.endsWith("/photos/albums") && request.method == "POST" -> { val name = Regex("\"name\":\"([^\"]*)\"").find(request.body!!.utf8())!!.groupValues[1]; albums["alb_$name"] = emptyList(); ok("""{"id":"alb_$name","ownerId":"usr_1","name":"$name","role":"owner","assetCount":0}""") }
                    "/photos/albums/" in path && path.endsWith("/assets") && request.method == "POST" -> { val id = path.substringBeforeLast('/').substringAfterLast('/'); val new = Regex("ast_\\w+").findAll(request.body!!.utf8()).map { it.value }.toList(); albums[id] = albums[id]!! + new; ok("""{"added":[${new.joinToString(",") { "\"$it\"" }}],"refused":[]}""") }
                    path.endsWith("/photos/albums") -> ok("[${albums.keys.joinToString(",") { """{"id":"$it","ownerId":"usr_1","name":"${it.drop(4)}","role":"owner","assetCount":${albums[it]!!.size}}""" }}]")
                    "/photos/albums/" in path && path.endsWith("/assets") -> ok("[" + albums[path.substringBeforeLast('/').substringAfterLast('/')]!!.mapNotNull { photos[it] }.joinToString(",", transform = ::json) + "]")
                    path.endsWith("assets:update") -> request.body!!.utf8().let { b ->
                        val (no, yes) = Regex("ast_\\w+").findAll(b).map { it.value }.partition { it in theirs }
                        val to = Regex("\"visibility\":\"(\\w+)\"").find(b)?.groupValues?.get(1)
                        for (id in yes) photos[id]?.let { if (to != null) it.visibility = to }
                        ok("""{"assets":[${yes.mapNotNull { photos[it] }.joinToString(",", transform = ::json)}],"refused":[${no.joinToString(",") { "\"$it\"" }}]}""")
                    }
                    path.endsWith("/original") -> originals[path.substringBeforeLast('/').substringAfterLast('/')]?.let(spoils)?.let { MockResponse.Builder().body(okio.Buffer().write(it)).build() } ?: MockResponse(503, body = "{}")
                    "/photos/assets/ast_" in path -> photos[path.substringAfterLast('/')]?.let { ok(json(it)) } ?: MockResponse(404, body = """{"error":{"code":"not_found","message":"none"}}""")
                    path.endsWith("/libraries/lib_1/assets") -> {
                        val body = request.body!!.toByteArray()
                        arrived.countDown()
                        hold?.await(20, TimeUnit.SECONDS)
                        val sum = MessageDigest.getInstance("SHA-1").digest(body).joinToString("") { "%02x".format(it) }
                        came += sum
                        sizes[sum] = body.size
                        originals["ast_$sum"] = body
                        val p = photos.getOrPut("ast_$sum") { Photo("ast_$sum", sum) }
                        ok("""{"asset":${json(p)},"duplicate":false}""")
                    }
                    else -> MockResponse(404, body = """{"error":{"code":"not_found","message":"$path"}}""")
                }
            }
        }
        server.start()
    }
    override fun close() { hold?.countDown(); server.close() }
}

/** The phone's Keystore, in memory. */
class FakeKeystore : Provider("AndroidKeyStore", 1.0, "for tests") {
    init { put("KeyStore.AndroidKeyStore", Store::class.java.name); put("KeyGenerator.AES", Maker::class.java.name) }
    class Maker : KeyGeneratorSpi() {
        override fun engineInit(r: SecureRandom?) = Unit
        override fun engineInit(p: AlgorithmParameterSpec?, r: SecureRandom?) = Unit
        override fun engineInit(size: Int, r: SecureRandom?) = Unit
        override fun engineGenerateKey(): SecretKey = SecretKeySpec(ByteArray(16) { 7 }, "AES").also { key = it }
    }
    class Store : KeyStoreSpi() {
        override fun engineGetKey(alias: String?, password: CharArray?): Key? = key
        override fun engineGetCertificateChain(alias: String?): Array<Certificate>? = null
        override fun engineGetCertificate(alias: String?): Certificate? = null
        override fun engineGetCreationDate(alias: String?) = Date()
        override fun engineSetKeyEntry(alias: String?, k: Key?, password: CharArray?, chain: Array<out Certificate>?) = Unit
        override fun engineSetKeyEntry(alias: String?, k: ByteArray?, chain: Array<out Certificate>?) = Unit
        override fun engineSetCertificateEntry(alias: String?, cert: Certificate?) = Unit
        override fun engineDeleteEntry(alias: String?) { key = null }
        override fun engineAliases(): Enumeration<String> = Collections.emptyEnumeration()
        override fun engineContainsAlias(alias: String?) = key != null
        override fun engineSize() = 1
        override fun engineIsKeyEntry(alias: String?) = true
        override fun engineIsCertificateEntry(alias: String?) = false
        override fun engineGetCertificateAlias(cert: Certificate?): String? = null
        override fun engineStore(s: OutputStream?, password: CharArray?) = Unit
        override fun engineLoad(s: InputStream?, password: CharArray?) = Unit
    }
    companion object {
        private var key: SecretKey? = null
        fun install() { if (Security.getProvider("AndroidKeyStore") == null) Security.addProvider(FakeKeystore()) }
    }
}
