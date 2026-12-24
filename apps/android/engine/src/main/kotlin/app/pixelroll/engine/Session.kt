package app.pixelroll.engine

import java.io.IOException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient

/** The token for a request. `refused` is one the server has just turned down: then another, if there is one. */
fun interface Tokens {
    suspend fun token(refused: String?): String?
}

/** What a phone holds. Without `renewal` it is a session of 30 days, from a server that knows no phones yet. */
@Serializable
data class Held(val token: String, val renewal: String? = null, val device: String? = null, val renewAt: Long = 0)

/** Where it is kept. `swap` does nothing, and says so, when `old` is not there any more: someone signed out meanwhile. */
interface Keep {
    fun read(): Held?
    fun swap(old: Held, new: Held): Boolean
}

/**
 * Keeps a phone signed in. One renewal at a time: the server takes a second one
 * with a token that is over for a copy, and ends the phone. What comes back is
 * kept before it is used, so that a phone that dies in between has either the
 * old token, still good, or the new one.
 */
class Session(server: String, http: OkHttpClient, private val keep: Keep, private val now: () -> Long = System::currentTimeMillis) : Tokens {
    private val api = Api(server, http) { null }
    private val one = Mutex()

    private fun fine(h: Held, refused: String?) = h.renewal == null || (h.token != refused && now() < h.renewAt)

    override suspend fun token(refused: String?): String? {
        keep.read().let { if (it == null || fine(it, refused)) return it?.token }
        return one.withLock {
            // Whoever waited here finds the work done.
            val held = keep.read() ?: return null
            if (fine(held, refused)) return held.token
            val new = try {
                val t = api.renew(held.renewal!!)
                Held(t.token, t.renewalToken, t.deviceId, now() + RENEW_AFTER)
            } catch (e: IOException) {
                // The phone was ended, or was silent for too long. Its requests are refused from now on, and it does not ask again.
                if (e is ApiError && e.signedOut) keep.swap(held, held.copy(renewal = null))
                // Renewed ahead of time: the one it has is good for some minutes yet.
                else if (held.token == refused) throw e
                return held.token
            }
            if (keep.swap(held, new)) new.token else keep.read()?.token
        }
    }

    companion object {
        /** Of an hour. Counted on the phone's own clock, which may be wrong about the time of day. */
        const val RENEW_AFTER = 50 * 60_000L
        fun held(s: SignedIn, now: Long) = Held(s.token, s.renewalToken, s.deviceId, now + RENEW_AFTER)
    }
}
