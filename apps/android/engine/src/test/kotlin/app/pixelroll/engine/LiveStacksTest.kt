package app.pixelroll.engine

import java.io.ByteArrayOutputStream
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Details, live photos, stacks and tags, asked of the real photos-worker. scripts/live.mjs starts it and runs this. */
class LiveStacksTest {
    private val server = System.getenv("PIXELROLL_SCENE").orEmpty()
    private val http = httpClient()
    private val api by lazy { Api(server, http) { "usr_owner" } }

    @Before fun there() = assumeTrue(server.isNotEmpty())

    private suspend fun find(org: String, s: Search) = api.search(org, null, s.filter(ZoneId.of("UTC")), null).data
    private fun bytes(url: String) = http.newCall(Request.Builder().url(url).header("authorization", "Bearer usr_owner").build()).execute().use { assertEquals(url, 200, it.code); it.body.bytes() }

    @Test fun `details have the camera, the place and every copy`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val a = find(org, Search(camera = "X-T5", place = api.countriesAndTowns(org).single { it.city == "Kathmandu" })).first()
        val d = api.details(org, a.id)
        assertTrue(d.camera, d.camera!!.endsWith("X-T5"))
        assertEquals("Kathmandu" to "NP", d.place?.run { city to country })
        assertEquals(a.copies.verified, d.replicas!!.count { it.state == "ok" })
        val names = api.connections(org).associate { it.id to it.label }
        assertTrue(d.replicas.all { it.connectionId in names })
    }

    @Test fun `photos become one, another stands for them, and they are apart again`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val three = find(org, Search(words = "ridge")).take(3).map { it.id }
        val now = api.stack(org, three)
        assertEquals(three.toSet(), now.map { it.id }.toSet())
        assertTrue(now.all { it.stack == Stack(now[0].stack!!.id, three[0], 3) })
        val after = api.lead(org, now[0].stack!!.id, three[2])
        assertEquals("first in the answer too", three[2], after[0].id)
        assertEquals(three[2], api.asset(org, three[0]).stack!!.primaryAssetId)
        api.unstack(org, now[0].stack!!.id)
        assertTrue(three.all { api.asset(org, it).stack == null })
    }

    @Test fun `a photo with a film in its file is a live one, and the film is what was in it`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val still = bytes(api.file(org, find(org, Search(words = "lake")).first().id, "original"))
        val film = bytes(api.file(org, find(org, Search(kind = Search.Kind.VIDEOS)).first().id, "original"))
        val about = "http://ns.adobe.com/xap/1.0/\u0000<x GCamera:MicroVideoOffset=\"${film.size}\">".toByteArray()
        val file = ByteArrayOutputStream().apply { write(still, 0, 2); write(byteArrayOf(0xFF.toByte(), 0xE1.toByte(), ((about.size + 2) shr 8).toByte(), (about.size + 2).toByte())); write(about); write(still, 2, still.size - 2); write(film) }.toByteArray()
        val library = api.setup(org).libraries.first().id
        val sent = api.uploadWhole(org, library, file.toRequestBody("image/jpeg".toMediaType()), mapOf("x-pixelroll-filename" to "Moves.jpg", "x-pixelroll-taken-at" to "2026-12-01T10:00:00Z")).asset
        var a = sent
        for (i in 1..60) { a = api.asset(org, sent.id); if (a.motion) break; delay(1000) }
        assertTrue("$a", a.motion)
        assertArrayEquals(film, bytes(api.file(org, a.id, "motion")))
        api.trash(org, listOf(a.id)); api.erase(org, listOf(a.id))
    }

    @Test fun `a tag and in no album find what they say`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        fun post(path: String, body: String) = http.newCall(Request.Builder().url("$server/v1/organizations/$org/photos/$path").header("authorization", "Bearer usr_owner").post(body.toRequestBody(Api.JSON)).build()).execute().use { assertTrue(path, it.isSuccessful) }
        val two = find(org, Search(words = "coast")).take(2).map { it.id }
        post("tags", """{"name":"Trips/Sea"}""")
        val tag = api.tags(org).single { it.name == "Trips/Sea" }
        post("tags:assign", """{"tagIds":["${tag.id}"],"assetIds":["${two[0]}"]}""")
        assertEquals(listOf(two[0]), find(org, Search(tag = tag.name)).map { it.id })
        val album = api.makeAlbum(org, "One")
        api.addToAlbum(org, album.id, listOf(two[1]))
        val loose = find(org, Search(loose = true)).map { it.id }
        assertTrue(two[0] in loose && two[1] !in loose)
        api.deleteAlbum(org, album.id)
        assertNotNull(find(org, Search(loose = true)).find { it.id == two[1] })
    }

    @Test fun `a photo is proven with the checksum of its file, and not in the trash or when nobody knows it`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val library = api.setup(org).libraries.first().id
        val a = find(org, Search(words = "trail")).first()
        val file = bytes(api.file(org, a.id, "original"))
        val sum = java.security.MessageDigest.getInstance("SHA-1").digest(file).joinToString("") { "%02x".format(it) }
        fun about(all: List<Proof>) = stays(sum, file.size.toLong(), library, all.singleOrNull { it.assetId == a.id })
        assertEquals(null, about(api.prove(org, listOf(a.id))))
        assertEquals(emptyList<Proof>(), api.prove(org, listOf("ast_" + "0".repeat(26))))
        api.trash(org, listOf(a.id))
        assertEquals(Stays.NOT_THERE, about(api.prove(org, listOf(a.id))))
        api.restore(org, listOf(a.id))
        assertEquals(null, about(api.prove(org, listOf(a.id))))
    }

    @Test fun `date, place and description are changed and changed back`() = runBlocking<Unit> {
        val org = api.organizations().single().id
        val a = find(org, Search(words = "dusk")).first()
        val was = api.details(org, a.id)
        val taken = Edits.taken(was, java.time.Instant.parse(a.takenAt), ZoneId.of("UTC"))
        val new = Edits.Taken(java.time.LocalDateTime.parse("2001-02-03T04:05:06"), java.time.ZoneOffset.of("+05:45"))
        assertEquals("2001-02-02T22:20:06.000Z", api.edit(org, a.id, Edits.date(new))!!.takenAt)
        api.edit(org, a.id, Edits.place(Edits.spot("38.7223, -9.1393")))
        api.edit(org, a.id, Edits.description("The last boat"))
        api.details(org, a.id).run {
            assertEquals(new, Edits.taken(this, java.time.Instant.EPOCH, ZoneId.of("UTC")))
            assertEquals("Lisbon" to "The last boat", place?.city to description)
        }
        assertEquals(listOf(a.id), find(org, Search(year = 2001, month = 2)).map { it.id })
        api.edit(org, a.id, Edits.date(taken)); api.edit(org, a.id, Edits.place(was.place?.let { Edits.Spot(it.lat, it.lon) })); api.edit(org, a.id, Edits.description(was.description))
        api.details(org, a.id).run { assertEquals(Triple(was.localTime, was.place, was.description), Triple(localTime, place, description)) }
    }
}
