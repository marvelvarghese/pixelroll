package app.pixelroll.engine

import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.Headers.Companion.headersOf

/** The upload routes as packages/contracts describes them, and a bucket, which can both be made to fail. */
class FakePixelRoll(
    val partBytes: Int = 8 * 1024,
    val direct: Boolean = true,
    /** Of a hundred requests, so many are cut: half of them after they took effect. */
    private val cuts: Int = 0,
    seed: Int = 1,
) : AutoCloseable {
    val api = MockWebServer()
    val bucket = MockWebServer()
    private val random = Random(seed)
    private val parts = sortedMapOf<Int, ByteArray>()
    private var size = 0L
    private var name = ""
    var state = "none"
    var stored: ByteArray? = null
    var has: String? = null
    var bucketStatus = 200
    var loseOnce = false
    /** So many bytes of a small file never arrive. */
    var short = 0
    /** What the server says the file's checksum is, where it says one. */
    var says: String? = null
    val uploads = AtomicInteger()
    val bucketRequests = mutableListOf<RecordedRequest>()
    val bytesTaken = AtomicInteger()

    init {
        api.dispatcher = dispatcher { answer(it) }
        bucket.dispatcher = dispatcher { put(it) }
        api.start()
        bucket.start()
    }

    private fun dispatcher(f: (RecordedRequest) -> MockResponse) = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse = synchronized(this@FakePixelRoll) {
            val cut = random.nextInt(100) < cuts
            val before = cut && random.nextBoolean()
            if (before) return MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build()
            val r = f(request)
            if (cut) MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build() else r
        }
    }

    private fun ok(data: String) = MockResponse(200, headersOf("content-type", "application/json"), """{"data":$data,"meta":{"requestId":"r","cursor":null}}""")
    private fun no(status: Int, code: String) = MockResponse(status, headersOf("content-type", "application/json"), """{"error":{"code":"$code","message":"$code"}}""")
    private fun asset() = """{"id":"ast_1","libraryId":"lib_1","ownerId":"usr_1","kind":"video","mime":"video/mp4","sizeBytes":$size,${says?.let { "\"checksum\":\"$it\"," }.orEmpty()}"originalName":"$name","takenAt":"2026-12-23T10:00:00Z","replicaState":"ok","copies":{"verified":1,"wanted":1},"thumbnail":"ready","something":"new"}"""
    private fun held(): Long { var n = 0; while (parts.containsKey(n + 1)) n++; return minOf(size, n.toLong() * partBytes) }
    private fun upload() = """{"id":"ups_1","state":"$state","sizeBytes":$size,"partBytes":$partBytes,"receivedBytes":${held()},"parts":${if (direct) parts.keys.toList().toString() else "null"},"direct":$direct,"sendBytes":${partBytes * 2},"error":${if (state == "failed") """{"code":"upload_lost","message":"gone"}""" else "null"},"asset":${if (state == "done") asset() else "null"},"duplicate":false}"""

    private fun answer(r: RecordedRequest): MockResponse {
        val path = r.url.encodedPath
        val body = r.body?.toByteArray() ?: ByteArray(0)
        return when {
            path.endsWith("/uploads") -> {
                val text = String(body)
                if (has != null && text.contains(has!!)) return ok("""{"duplicate":true,"asset":${asset()}}""")
                if (state != "open") {
                    uploads.incrementAndGet()
                    state = "open"
                    parts.clear()
                    size = Regex("\"sizeBytes\":(\\d+)").find(text)!!.groupValues[1].toLong()
                    name = Regex("\"filename\":\"([^\"]*)").find(text)!!.groupValues[1]
                }
                ok("""{"duplicate":false,"upload":${upload()}}""")
            }
            path.endsWith("/links") -> {
                if (loseOnce && parts.isNotEmpty()) { loseOnce = false; state = "failed"; return no(409, "upload_lost") }
                val wanted = Regex("\\d+").findAll(String(body)).map { it.value.toInt() }
                ok("""{"kind":"parts","expiresAt":1,"parts":[${wanted.joinToString(",") { """{"n":$it,"url":"${bucket.url("/part/$it")}"}""" }}]}""")
            }
            path.endsWith("/content") -> {
                val offset = r.url.queryParameter("offset")!!.toLong()
                if (offset != held()) return no(409, "upload_offset_mismatch")
                body.toList().chunked(partBytes).forEachIndexed { i, b -> parts[(offset / partBytes).toInt() + i + 1] = b.toByteArray() }
                bytesTaken.addAndGet(body.size)
                ok(upload())
            }
            path.endsWith(":complete") -> {
                if (state == "open") {
                    if (held() < size) return no(409, "upload_incomplete")
                    stored = parts.values.fold(ByteArray(0)) { a, b -> a + b }
                    val sum = MessageDigest.getInstance("SHA-1").digest(stored!!).joinToString("") { "%02x".format(it) }
                    if (!String(body).contains(sum)) return no(422, "checksum_mismatch")
                    state = "checking"
                }
                ok(upload())
            }
            // Its storage does not answer just now: how far it is cannot be said, and is not nothing.
            path.endsWith("/uploads/ups_1") && state == "open" && random.nextInt(100) < cuts -> ok(upload().replace("\"partBytes\":$partBytes", "\"partBytes\":0").replace(Regex("\"receivedBytes\":\\d+"), "\"receivedBytes\":0").replace(Regex("\"parts\":\\[[^]]*]"), "\"parts\":null").replace("\"direct\":true", "\"direct\":false").replace(Regex("\"sendBytes\":\\d+"), "\"sendBytes\":0"))
            path.endsWith("/uploads/ups_1") -> ok(upload()).also { if (state == "checking") state = "done" }
            path.endsWith("/assets") -> { size = body.size.toLong() - short; stored = body; name = r.headers["x-pixelroll-filename"]!!; ok("""{"asset":${asset()},"duplicate":false}""") }
            else -> no(404, "not_found")
        }
    }

    private fun put(r: RecordedRequest): MockResponse {
        bucketRequests += r
        if (bucketStatus != 200) return MockResponse(bucketStatus)
        val bytes = r.body!!.toByteArray()
        bytesTaken.addAndGet(bytes.size)
        parts[r.url.pathSegments.last().toInt()] = bytes
        return MockResponse(200)
    }

    override fun close() { api.close(); bucket.close() }
}

class Bytes(val all: ByteArray, override val name: String = "Beach è.mp4") : FileSource {
    override val type = "video/mp4"
    override val size = all.size.toLong()
    override val takenAt = "2026-12-23T10:00:00Z"
    override val folder = "Camera"
    override val deviceAssetId = "42"
    override fun open(from: Long): InputStream = all.inputStream(from.toInt(), all.size - from.toInt())
}
