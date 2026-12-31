package app.pixelroll.engine

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A link to some photos, as the server is asked for it. */
class LinkTest {
    @Test fun `a password and an end are said only where somebody wants them, and the key is read once`() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start()
            val url = server.url("/").toString()
            val keep = object : Keep { override fun read() = Held("t"); override fun swap(old: Held, new: Held) = true }
            val api = Api(url, httpClient(), Session(url, httpClient(), keep))
            server.enqueue(MockResponse(body = """{"data":{"id":"lnk_1","key":"k1","passwordProtected":true}}"""))
            server.enqueue(MockResponse(body = """{"data":{"id":"lnk_2"}}"""))
            assertEquals("k1", api.makeLink("org_1", listOf("ast_1", "ast_2"), "open", "2027-01-30T00:00:00Z").key)
            assertNull(api.makeLink("org_1", listOf("ast_1"), null, null).key)
            val first = server.takeRequest()
            assertEquals("POST /v1/organizations/org_1/photos/shared-links", "${first.method} ${first.url.encodedPath}")
            assertEquals("""{"assetIds":["ast_1","ast_2"],"password":"open","expiresAt":"2027-01-30T00:00:00Z"}""", first.body!!.utf8())
            assertEquals("""{"assetIds":["ast_1"]}""", server.takeRequest().body!!.utf8())
        }
    }
}
