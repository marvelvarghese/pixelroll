package app.pixelroll.engine

import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The app and the real server, together. scripts/live.mjs starts the server and runs this. */
class LiveSignInTest {
    private val server = System.getenv("PIXELROLL_LIVE").orEmpty()
    private val http = httpClient()
    private val email = "${UUID.randomUUID()}@example.com"

    @Before fun live() = assumeTrue(server.isNotEmpty())

    private inner class Phone(var held: Held?) {
        var clock = System.currentTimeMillis()
        val api = Api(server, http, Session(server, http, object : Keep {
            override fun read() = held
            override fun swap(old: Held, new: Held) = (held == old).also { if (it) held = new }
        }) { clock })
        /** Time for the next session. */
        fun later() { clock += Session.RENEW_AFTER }
        suspend fun works() = assertEquals("org_1", api.organizations().single().id)
        fun isOut() = assertTrue(assertThrows(ApiError::class.java) { runBlocking { api.organizations() } }.signedOut)
    }
    private suspend fun signIn(name: String = "Pixel"): Phone {
        val api = Api(server, http) { null }
        val s = api.loginStart(email)
        return Phone(Session.held(api.loginComplete(s.challengeId, s.delivery!!.code!!, name), System.currentTimeMillis()))
    }
    private suspend fun test(what: String) = Api(server, http) { null }.raw("POST", "/__test/$what") { }

    @Test fun `renews, again and again, and many at once`() = runBlocking<Unit> {
        val p = signIn()
        p.works()
        repeat(5) {
            val before = p.held!!
            p.later()
            (1..20).map { async { p.works() } }.awaitAll()
            assertNotEquals(before.renewal, p.held!!.renewal)
            assertEquals(before.device, p.held!!.device)
        }
        assertNull(p.api.copied())
    }

    @Test fun `a cut line does no harm`() = runBlocking<Unit> {
        val p = signIn()
        repeat(3) {
            val before = p.held!!
            p.later()
            // OkHttp may ask a second time by itself, with the same token, before it gives up.
            repeat(2) { test("cut") }
            p.works()
            p.works()
            p.works()
            assertNotEquals(before.renewal, p.held!!.renewal)
        }
        repeat(3) { test("cut") }
        assertThrows(IOException::class.java) { runBlocking { p.api.token(p.held!!.token) } }
        repeat(3) { p.works() }
        assertNull(p.api.copied())
    }

    @Test fun `a copied sign-in ends for both, and the person is told`() = runBlocking<Unit> {
        val p = signIn()
        val thief = Phone(p.held)
        repeat(2) { p.later(); p.works() }
        thief.later()
        // The session it copied is let go on for a minute; what it cannot get is another.
        thief.api.token(null)
        assertNull(thief.held!!.renewal)
        test("later")
        p.isOut()
        thief.isOut()
        assertNull(p.held!!.renewal)
        assertNotNull(signIn().api.copied())
    }

    @Test fun `a phone is ended from another`() = runBlocking<Unit> {
        val (lost, mine) = listOf(signIn("Lost"), signIn("Mine"))
        lost.works()
        assertEquals(mapOf("Lost" to false, "Mine" to true), mine.api.devices().associate { it.name to it.current })
        val id = mine.api.devices().single { it.name == "Lost" }.id
        // Twice is no harm.
        repeat(2) { mine.api.endDevice(id) }
        assertEquals(listOf("Mine"), mine.api.devices().map { it.name })
        test("later")
        lost.isOut()
        mine.later()
        mine.works()
        assertNull(mine.api.copied())
    }

    @Test fun `a server that deletes no accounts says so`() = runBlocking<Unit> { assertFalse(signIn().api.deletable()) }

    @Test fun `the ways to sign in are listed`() = runBlocking<Unit> { Api(server, http) { null }.providers() }

    @Test fun `signing out is at once, and for good`() = runBlocking<Unit> {
        val p = signIn()
        p.works()
        p.api.logout()
        p.isOut()
        assertNull(p.held!!.renewal)
    }

    @Test fun `a code is over after some wrong tries, and a new one works`() = runBlocking<Unit> {
        val api = Api(server, http) { null }
        val first = api.loginStart(email)
        val right = first.delivery!!.code!!
        val wrong = if (right == "000000") "000001" else "000000"
        val said = (1..6).map { assertThrows(ApiError::class.java) { runBlocking { api.loginComplete(first.challengeId, wrong, "Pixel") } }.code }
        assertEquals("not_found", said.first())
        assertEquals("precondition_failed", said.last())
        assertEquals("precondition_failed", assertThrows(ApiError::class.java) { runBlocking { api.loginComplete(first.challengeId, right, "Pixel") } }.code)
        signIn().works()
    }
}
