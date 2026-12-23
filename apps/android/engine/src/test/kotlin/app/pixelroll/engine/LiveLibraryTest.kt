package app.pixelroll.engine

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Albums, archive and trash, against the real photos-worker. scripts/live.mjs starts it and runs this. */
class LiveLibraryTest {
    private val server = System.getenv("PIXELROLL_LIBRARY").orEmpty()
    private val api by lazy { Api(server, httpClient()) { "usr_owner" } }

    @Before fun live() = assumeTrue(server.isNotEmpty())

    private suspend fun photos(org: String, visibility: String = "timeline"): List<Asset> {
        val out = ArrayList<Asset>()
        for (l in api.setup(org).libraries) {
            var at: String? = null
            do { val p = api.search(org, l.id, JsonObject(mapOf("visibility" to JsonPrimitive(visibility))), at); out += p.data; at = p.meta.cursor } while (at != null)
        }
        return out
    }

    @Test fun `an album is made, filled, renamed, emptied and deleted`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val some = photos(org).take(130).map { it.id }
        assertTrue("the scene has enough for two requests: ${some.size}", some.size > 100)
        val made = api.makeAlbum(org, "Nepal")
        assertEquals("owner", made.role)
        assertEquals(some.toSet(), api.addToAlbum(org, made.id, some).done.toSet())
        // Again: neither added nor refused.
        assertEquals(Did(emptyList(), 0), api.addToAlbum(org, made.id, some.take(3)))
        val seen = ArrayList<String>()
        var at: String? = null
        do { val p = api.albumAssets(org, made.id, at); seen += p.data.map { it.id }; at = p.meta.cursor } while (at != null)
        assertEquals(some.toSet(), seen.toSet())
        assertEquals(Did(some.take(2), 1), api.removeFromAlbum(org, made.id, some.take(2) + "ast_00000000000000000000000000").let { Did(it.done.sortedBy(some::indexOf), it.refused) })
        assertEquals("Nepal 2026", api.renameAlbum(org, made.id, "Nepal 2026").name)
        val now = api.albums(org).single { it.id == made.id }
        assertEquals(some.size - 2, now.assetCount)
        assertTrue(now.coverAssetId!! in some)
        api.deleteAlbum(org, made.id)
        assertFalse(api.albums(org).any { it.id == made.id })
        assertTrue(photos(org).map { it.id }.containsAll(some))
    }

    @Test fun `archive and trash, and back`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val two = photos(org).takeLast(2).map { it.id }
        assertEquals(two.toSet(), api.archive(org, two, true).done.toSet())
        assertTrue(photos(org, "archive").map { it.id }.containsAll(two))
        assertFalse(photos(org).any { it.id in two })
        api.archive(org, two, false)

        assertEquals(two.toSet(), api.trash(org, two).done.toSet())
        val bin = api.trashed(org, null).data.associateBy { it.id }
        assertTrue(two.all { bin[it]?.trashedAt != null })
        assertEquals(two.toSet(), api.restore(org, two).done.toSet())
        // Only what is in the trash is deleted for good.
        assertEquals(Did(emptyList(), 2), api.erase(org, two))
        assertTrue(photos(org).map { it.id }.containsAll(two))
        api.trash(org, two)
        assertEquals(two.toSet(), api.erase(org, two).done.toSet())
        assertFalse(api.trashed(org, null).data.any { it.id in two })
        val last = photos(org).first().id
        api.favourite(org, listOf(last), true)
        val every = JsonObject(mapOf("visibility" to JsonPrimitive("unlocked"), "favourite" to JsonPrimitive(true)))
        assertTrue(api.search(org, null, every, null).data.any { it.id == last })
        api.trash(org, listOf(last))
        api.emptyTrash(org)
        assertEquals(emptyList<Asset>(), api.trashed(org, null).data)
    }
}
