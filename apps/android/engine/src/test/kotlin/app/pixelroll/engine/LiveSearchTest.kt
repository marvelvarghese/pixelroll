package app.pixelroll.engine

import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Search as the app asks it, against the real photos-worker and photos that have places and cameras. */
class LiveSearchTest {
    private val server = System.getenv("PIXELROLL_SCENE").orEmpty()
    private val api by lazy { Api(server, httpClient()) { "usr_owner" } }
    private val zone = ZoneId.of("America/New_York")

    @Before fun live() = assumeTrue(server.isNotEmpty())

    private suspend fun find(org: String, s: Search): List<Asset> {
        val out = ArrayList<Asset>()
        var at: String? = null
        do { val p = api.search(org, null, s.filter(zone), at); out += p.data; at = p.meta.cursor } while (at != null)
        return out
    }

    @Test fun `each way to look finds what it says, and no more`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val all = find(org, Search())
        assertTrue("${all.size}", all.size > 60)

        val named = find(org, Search(words = "harbour"))
        assertEquals(all.filter { "Harbour" in it.originalName.orEmpty() }.map { it.id }.toSet(), named.map { it.id }.toSet())
        assertTrue(named.isNotEmpty())

        assertEquals(all.filter { it.kind == "video" }.map { it.id }, find(org, Search(kind = Search.Kind.VIDEOS)).map { it.id })
        assertEquals(all.filter { it.kind != "video" }.map { it.id }, find(org, Search(kind = Search.Kind.PHOTOS)).map { it.id })

        val time = Instant.parse(all[all.size / 2].takenAt).atZone(zone)
        val inMonth = all.filter { Instant.parse(it.takenAt).atZone(zone).run { year == time.year && month == time.month } }
        assertEquals(inMonth.map { it.id }.toSet(), find(org, Search(year = time.year, month = time.monthValue)).map { it.id }.toSet())

        val cameras = api.suggestions(org, "model")
        assertEquals(setOf("X-T5", "iPhone 17 Pro", "ILCE-7M4"), cameras.map { it.value }.toSet())
        for (c in cameras) assertEquals(c.value, c.count, find(org, Search(camera = c.value)).size)

        assertEquals(setOf("Nepal", "Portugal", "Japan", "India"), api.places(org).map { it.name }.toSet())
        val places = api.countriesAndTowns(org)
        assertTrue(places.all { it.coverAssetId != null })
        assertEquals(listOf("Nepal", "Kathmandu"), places.filter { it.country == "NP" }.map { it.name })
        assertEquals("Bagmati Province", places.single { it.city == "Kathmandu" }.state)
        assertTrue("each country with its towns", places.map { it.country }.let { c -> c.distinct().all { x -> c.lastIndexOf(x) - c.indexOf(x) + 1 == c.count { it == x } } })
        for (p in places) assertEquals(p.name, p.count, find(org, Search(place = p)).size)

        val liked = all.take(2).map { it.id }
        api.favourite(org, liked, true)
        assertEquals(liked.toSet(), find(org, Search(favourites = true)).map { it.id }.toSet())

        val p = places.first()
        val both = find(org, Search(place = p, camera = "X-T5", kind = Search.Kind.PHOTOS)).map { it.id }.toSet()
        assertEquals(find(org, Search(place = p)).map { it.id }.toSet() intersect find(org, Search(camera = "X-T5")).map { it.id }.toSet(), both)
    }
}
