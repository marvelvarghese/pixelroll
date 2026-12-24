package app.pixelroll.engine

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class UploaderTest {
    private val quick = OkHttpClient.Builder().readTimeout(5, TimeUnit.SECONDS).retryOnConnectionFailure(false).build()
    private fun uploader(s: FakePixelRoll) = Uploader(Api(s.api.url("/").toString(), quick) { "secret-session" }, "org", "lib", "phone", small = 1000, pause = { })
    private fun file(n: Int) = Bytes(Random(n).nextBytes(n))

    @Test fun `a small file goes in one request`() = runBlocking {
        FakePixelRoll().use { s ->
            val f = file(900)
            assertEquals("ast_1", uploader(s).send(f, sha1(f)).asset.id)
            assertArrayEquals(f.all, s.stored)
            assertEquals(0, s.uploads.get())
        }
    }

    @Test fun `a small file that arrives as another is not taken for sent`() {
        for (wrong in listOf<(FakePixelRoll) -> Unit>({ it.short = 1 }, { it.says = "0".repeat(40) })) FakePixelRoll().use { s ->
            wrong(s)
            val f = file(900)
            assertEquals("other_file", assertThrows(UploadEnded::class.java) { runBlocking { uploader(s).send(f, sha1(f)) } }.code)
        }
    }

    @Test fun `a large file goes to the storage itself, without the session`() = runBlocking {
        FakePixelRoll().use { s ->
            val f = file(100_000)
            val seen = mutableListOf<Long>()
            uploader(s).send(f, sha1(f)) { seen += it }
            assertArrayEquals(f.all, s.stored)
            assertEquals(13, s.bucketRequests.size)
            assertTrue(s.bucketRequests.all { it.headers["authorization"] == null && it.headers["cookie"] == null })
            assertEquals(100_000L, seen.last())
            assertEquals(seen.sorted(), seen)
        }
    }

    @Test fun `through PixelRoll where the storage needs its key`() = runBlocking {
        FakePixelRoll(direct = false).use { s ->
            val f = file(100_001)
            uploader(s).send(f, sha1(f))
            assertArrayEquals(f.all, s.stored)
            assertEquals(0, s.bucketRequests.size)
        }
    }

    @Test fun `a storage that refuses us is gone round`() = runBlocking {
        FakePixelRoll().use { s ->
            s.bucketStatus = 403
            val f = file(50_000)
            uploader(s).send(f, sha1(f))
            assertArrayEquals(f.all, s.stored)
        }
    }

    @Test fun `a file that is there already is not sent`() = runBlocking {
        FakePixelRoll().use { s ->
            val f = file(50_000)
            s.has = sha1(f)
            assertTrue(uploader(s).send(f, sha1(f)).duplicate)
            assertEquals(0, s.bytesTaken.get())
        }
    }

    /** Each run may give up; the next goes on. Never two uploads, and the bytes are the same at the end. */
    @Test fun `whatever is cut, it arrives whole`() = runBlocking {
        for (seed in 1..60) for (direct in listOf(true, false)) FakePixelRoll(direct = direct, cuts = 35, seed = seed).use { s ->
            val f = file(90_000 + seed)
            val sum = sha1(f)
            var runs = 0
            while (s.state != "done" || runs == 0) {
                assertTrue("seed $seed", runs++ < 50)
                try { uploader(s).send(f, sum); break } catch (_: IOException) { }
            }
            assertArrayEquals("seed $seed", f.all, s.stored)
            assertEquals("seed $seed", 1, s.uploads.get())
        }
    }

    @Test fun `stopped in the middle, it goes on from there`() = runBlocking {
        FakePixelRoll().use { s ->
            val f = file(200_000)
            val sum = sha1(f)
            val first = async { uploader(s).send(f, sum) { if (it > 100_000) throw CancellationException("stop") } }
            runCatching { first.await() }
            val before = s.bytesTaken.get()
            assertTrue(before in 100_000..120_000)
            uploader(s).send(f, sum)
            assertArrayEquals(f.all, s.stored)
            assertEquals("no byte twice", 200_000, s.bytesTaken.get())
        }
    }

    @Test fun `an upload the storage forgot is sent anew, once`() = runBlocking {
        FakePixelRoll().use { s ->
            s.loseOnce = true
            val f = file(90_000)
            uploader(s).send(f, sha1(f))
            assertArrayEquals(f.all, s.stored)
            assertEquals(2, s.uploads.get())
        }
    }

    @Test fun `a file cut short meanwhile is not sent`() {
        FakePixelRoll().use { s ->
            val f = file(50_000)
            val shorter = object : FileSource by f { override fun open(from: Long) = f.all.inputStream(from.toInt(), maxOf(0, 30_000 - from.toInt())) }
            assertThrows(FileChanged::class.java) { runBlocking { uploader(s).send(shorter, "a".repeat(40)) } }
            assertThrows(FileChanged::class.java) { runBlocking { sha1(shorter) } }
            assertNull(s.stored)
        }
    }

    @Test fun `only https, but for this machine`() {
        assertThrows(IllegalArgumentException::class.java) { Api("http://example.com", quick) { null } }
        Api("http://127.0.0.1:1", quick) { null }
    }
}
