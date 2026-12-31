package app.pixelroll.engine

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What can be set about oneself and the workspace, as the server is asked for it. */
class ProfileTest {
    @Test fun `a name is changed, and a plan is there or not`() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start()
            val url = server.url("/").toString()
            val keep = object : Keep { override fun read() = Held("t"); override fun swap(old: Held, new: Held) = true }
            val api = Api(url, httpClient(), Session(url, httpClient(), keep))
            server.enqueue(MockResponse(body = """{"data":{"user":{"id":"usr_1","email":"a@example.com","displayName":"Asha"}}}"""))
            server.enqueue(MockResponse(body = """{"data":{"customer":null,"activeSubscription":null,"plan":{"id":"p","code":"pro","name":"Pro"},"entitlements":[]}}"""))
            server.enqueue(MockResponse(body = """{"data":{"customer":null,"activeSubscription":null,"plan":null,"entitlements":[]}}"""))
            server.enqueue(MockResponse(body = """{"data":{"preferences":[]}}"""))
            assertEquals("Asha", api.rename("Asha").displayName)
            assertEquals("Pro", api.plan("org_1").name)
            assertNull(api.plan("org_1").name)
            assertEquals("what was never chosen is on", Letters(), api.letters("org_1"))
            val first = server.takeRequest()
            assertEquals("PATCH /v1/auth/profile {\"displayName\":\"Asha\"}", "${first.method} ${first.url.encodedPath} ${first.body!!.utf8()}")
            assertEquals("/v1/organizations/org_1/billing/summary", server.takeRequest().url.encodedPath)
        }
    }
}
