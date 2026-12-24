package app.pixelroll.engine

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Renewal as identity-worker does it: the token known and the one sent last are good, any other of the phone's ends it. */
class SessionTest {
    private val server = MockWebServer()
    private var known = "r0"
    private var next: String? = null
    private var ended = false
    private var good = "t0"
    private var lose = false
    private var deletion = 200
    private val renewals = AtomicInteger()
    private var clock = 0L
    private var held: Held? = Held("t0", "r0", "dev", 1000)
    private val keep = object : Keep {
        override fun read() = held
        override fun swap(old: Held, new: Held) = (held == old).also { if (it) held = new }
    }
    private val api by lazy { Api(server.url("/").toString(), httpClient(), Session(server.url("/").toString(), httpClient(), keep) { clock }) }

    init {
        server.dispatcher = object : Dispatcher() {
            @Synchronized override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.url.encodedPath == "/v1/auth/devices:renew") {
                    assertNull(request.headers["authorization"])
                    val r = Regex("\"renewalToken\":\"(\\w+)\"").find(request.body!!.utf8())!!.groupValues[1]
                    if (r != known && r != next) ended = true
                    if (ended) return MockResponse(401, body = """{"error":{"code":"unauthenticated","message":"Sign in again"}}""")
                    val n = renewals.incrementAndGet()
                    known = r; next = "r$n"; good = "t$n"
                    if (lose) { lose = false; return MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build() }
                    return MockResponse(body = """{"data":{"token":"t$n","renewalToken":"r$n","deviceId":"dev","tokenType":"bearer"}}""")
                }
                if (ended || request.headers["authorization"] != "Bearer $good") return MockResponse(401, body = "{}")
                if (request.url.encodedPath.endsWith("security-events")) return MockResponse(
                    body = """{"data":{"securityEvents":[{"id":"e3","eventType":"device.ended","metadata":{"why":"ended"}},{"id":"e2","eventType":"device.ended","metadata":{"why":"copied"}},{"id":"e1","eventType":"session.created"}]}}""",
                )
                if (request.url.encodedPath.endsWith("account/deletion")) return MockResponse(deletion, body = if (deletion == 404) """{"error":{"code":"not_found","message":"Not found"}}""" else "{}")
                return MockResponse(body = """{"data":{"organizations":[]}}""")
            }
        }
        server.start()
    }
    @After fun stop() = server.close()

    @Test fun `asks for nothing while the session is good`() = runBlocking<Unit> {
        api.organizations()
        assertEquals(0, renewals.get())
    }

    @Test fun `many requests at once renew once`() = runBlocking<Unit> {
        clock = 1000
        (1..20).map { async { api.organizations() } }.awaitAll()
        assertEquals(1, renewals.get())
        assertEquals("r1", held!!.renewal)
    }

    @Test fun `a session that is refused is renewed, and the request goes again`() = runBlocking<Unit> {
        good = "gone"
        api.organizations()
        assertEquals(1, renewals.get())
    }

    @Test fun `an answer that is lost does no harm`() = runBlocking<Unit> {
        good = "gone"
        lose = true
        assertThrows(java.io.IOException::class.java) { runBlocking { api.organizations() } }
        assertEquals("r0", held!!.renewal)
        api.organizations()
        api.token("t2")
        assertEquals(false, ended)
    }

    @Test fun `a phone that was ended is told so, and asks once`() = runBlocking<Unit> {
        ended = true
        repeat(3) { assertTrue(assertThrows(ApiError::class.java) { runBlocking { api.organizations() } }.signedOut) }
        assertNull(held!!.renewal)
        assertEquals(1, (1..server.requestCount).count { server.takeRequest().url.encodedPath.endsWith(":renew") })
    }

    @Test fun `signing out meanwhile stays signed out`() = runBlocking<Unit> {
        clock = 1000
        val gone = object : Keep {
            var reads = 0
            override fun read() = if (reads++ < 2) held else null
            override fun swap(old: Held, new: Held) = false
        }
        assertNull(Session(server.url("/").toString(), httpClient(), gone) { clock }.token(null))
    }

    @Test fun `a session from before there were phones goes on as it was`() = runBlocking<Unit> {
        held = Held("t0")
        clock = Long.MAX_VALUE
        api.organizations()
        good = "gone"
        assertThrows(ApiError::class.java) { runBlocking { api.organizations() } }
        assertEquals(0, renewals.get())
    }

    @Test fun `pictures renew too, and another address gets no session`() {
        clock = 1000
        val http = httpClient().newBuilder().addInterceptor(api.signing()).build()
        http.newCall(Request.Builder().url(server.url("/v1/x")).build()).execute().use { assertEquals(200, it.code) }
        MockWebServer().use { other ->
            other.enqueue(MockResponse())
            other.start()
            http.newCall(Request.Builder().url(other.url("/x")).build()).execute().close()
            assertNull(other.takeRequest().headers["authorization"])
        }
    }

    @Test fun `tells of a copied sign-in, not of a phone that someone ended`() = runBlocking<Unit> { assertEquals("e2", api.copied()) }

    @Test fun `a server that deletes no accounts is told from one that cannot say`() = runBlocking<Unit> {
        assertTrue(api.deletable())
        deletion = 404
        assertFalse(api.deletable())
        deletion = 500
        assertThrows(ApiError::class.java) { runBlocking { api.deletable() } }
    }
}
