package app.pixelroll.engine

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** What the phone looks photos up by, from the real photos-worker and photos that have places and cameras. */
class LiveSearchTest {
    private val server = System.getenv("PIXELROLL_SCENE").orEmpty()
    private val api by lazy { Api(server, httpClient()) { "usr_owner" } }

    @Before fun live() = assumeTrue(server.isNotEmpty())

    @Test fun `it says where and with what camera each was taken, as its own lists of places do`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val all = ArrayList<Asset>()
        var at: String? = null
        do { val p = api.search(org, null, JsonObject(emptyMap()), at); all += p.data; at = p.meta.cursor } while (at != null)
        assertTrue("${all.size}", all.size > 60)
        val about = all.map { it.id }.chunked(500).fold(emptyMap<String, About>()) { m, some -> m + api.about(org, some) }
        assertEquals(all.size, about.size)
        assertEquals(setOf("X-T5", "iPhone 17 Pro", "ILCE-7M4"), about.values.mapNotNull { it.said("model") }.toSet())
        assertEquals(emptyMap<String, About>(), api.about(org, listOf("ast_00000000000000000000000000")))

        val places = api.countriesAndTowns(org)
        assertEquals(setOf("Nepal", "Portugal", "Japan", "India"), places.filter { it.city == null && it.state == null }.map { it.name }.toSet())
        assertEquals("Bagmati Province", places.single { it.city == "Kathmandu" }.state)
        for (p in places) assertEquals(p.name, p.count, about.values.count { a -> a.place?.let { it.country == p.country && (p.state == null || it.state == p.state) && (p.city == null || it.city == p.city) } == true })
    }
}
