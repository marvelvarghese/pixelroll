package app.pixelroll.engine

import java.io.InputStream
import kotlin.random.Random
import kotlinx.coroutines.runBlocking
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The routes the other Live…Tests do not go through: storage, uploads, the feed and the files. All of Api.kt is then read from the real Workers. */
class LiveRoutesTest {
    private val server = System.getenv("PIXELROLL_LIBRARY").orEmpty()
    private val api by lazy { Api(server, httpClient()) { "usr_owner" } }

    @Before fun live() = assumeTrue(server.isNotEmpty())

    private class Bytes(override val name: String, override val type: String, val all: ByteArray) : FileSource {
        override val size = all.size.toLong()
        override val takenAt = "2026-12-24T10:00:00Z"
        override val folder = "Camera"
        override val deviceAssetId = name
        override fun open(from: Long): InputStream = all.inputStream(from.toInt(), all.size - from.toInt())
    }
    private suspend fun place() = api.organizations().single().id.let { org -> org to api.setup(org).libraries.first { it.role == "owner" }.id }

    @Test fun `storage is listed, connected and asked how it is`() = runBlocking<Unit> {
        val (org) = place()
        assertTrue(api.connections(org).any { it.role == "primary" && it.state == "active" })
        assertTrue(api.health(org).status.isNotEmpty())
        val made = api.connect(org, NewConnection("s3-compatible", "Second", "backup", mapOf("endpoint" to "https://second.test", "bucket" to "photos", "region" to "us-east-1", "accessKeyId" to "AKIAGOOD", "secretAccessKey" to "secret-secret")))
        assertEquals("Second", api.connections(org).single { it.id == made.id }.label)
    }

    @Test fun `a small and a large file arrive, once each`() = runBlocking<Unit> {
        val (org, library) = place()
        val seen = api.changes(org, "now").cursor
        val up = Uploader(api, org, library, "phone-1", pause = { })
        // A JPEG's first bytes; the rest is what makes it another file each time.
        fun file(name: String, n: Int) = Bytes(name, "image/jpeg", byteArrayOf(-1, -40, -1, -37) + Random.nextBytes(n))
        val (small, large) = file("Small.jpg", 5000) to file("Large.jpg", 20 shl 20)
        val sent = listOf(small, large).map { f -> up.send(f, sha1(f)).also { assertFalse(it.duplicate) }.asset }
        assertEquals(listOf(small.size, large.size), sent.map { it.sizeBytes })
        assertEquals(listOf("Small.jpg", "Large.jpg"), sent.map { it.originalName })
        assertEquals("the server says what it stored", listOf(small, large).map { sha1(it) }, sent.map { it.sha1 })
        for (f in listOf(small, large)) assertTrue(up.send(f, sha1(f)).duplicate)

        assertEquals(sent[0], api.asset(org, sent[0].id).copy(copies = sent[0].copies, replicaState = sent[0].replicaState, thumbnail = sent[0].thumbnail))
        assertEquals(setOf(sent[0].id), api.known(org, listOf(sent[0].id, "ast_99999999999999999999999999")))
        val feed = api.changes(org, seen)
        assertFalse(feed.reset)
        assertTrue(feed.changes.filter { it.kind == "asset" && it.op == "upsert" }.mapNotNull { it.readable?.id }.containsAll(sent.map { it.id }))
        assertTrue("every photo in it can be read", feed.changes.all { it.asset == null || it.readable != null })
        api.trash(org, listOf(sent[0].id))
        api.erase(org, listOf(sent[0].id))
        val gone = api.changes(org, feed.cursor).changes.last { it.kind == "asset" && it.id == sent[0].id }
        assertEquals("delete", gone.op)
        assertNull(gone.asset)

        val http = httpClient()
        http.newCall(Request.Builder().url(api.file(org, sent[1].id, "original")).header("authorization", "Bearer usr_owner").build()).execute().use { assertTrue(large.all.contentEquals(it.body.bytes())) }
        val drawn = api.search(org, library, kotlinx.serialization.json.JsonObject(emptyMap()), null).data.first { it.thumbnail == "ready" }
        for (part in listOf("thumbnail", "preview")) http.newCall(Request.Builder().url(api.file(org, drawn.id, part)).header("authorization", "Bearer usr_owner").build()).execute().use { assertEquals(200, it.code); assertNotNull(it.header("content-type")) }
    }
}
