package app.pixelroll.android.data

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.compose.runtime.mutableIntStateOf
import androidx.core.content.edit
import app.pixelroll.android.BuildConfig
import app.pixelroll.engine.Held
import app.pixelroll.engine.Keep
import app.pixelroll.engine.json
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

/** Who is signed in, and what they chose. The session is sealed with a key that never leaves the phone's Keystore. */
class Prefs(context: Context) : Keep {
    private val file = context.getSharedPreferences("app", Context.MODE_PRIVATE)
    /** Every reading goes through here, so that a page is drawn again when what it read has changed. */
    private val p: SharedPreferences get() { seen.intValue; return file }
    private val seen = mutableIntStateOf(0)
    private val changed = MutableStateFlow(0)
    val changes: StateFlow<Int> = changed
    private fun tell() { changed.update { it + 1 }; seen.intValue = changed.value }
    private fun put(k: String, v: Any?) {
        file.edit(commit = true) {
            when (v) {
                null -> remove(k)
                is Boolean -> putBoolean(k, v)
                is Long -> putLong(k, v)
                else -> putString(k, v.toString())
            }
        }
        tell()
    }

    var server: String
        get() = p.getString("server", null) ?: BuildConfig.SERVER
        set(v) = put("server", v)
    @Volatile private var open: Held? = null
    /** Before there were phones it was the token alone. */
    var held: Held?
        @Synchronized get() = open ?: p.getString("session", null)?.let(::unseal)?.let { if (it.startsWith("{")) json.decodeFromString(Held.serializer(), it) else Held(it) }?.also { open = it }
        @Synchronized set(v) { open = v; put("session", v?.let { seal(json.encodeToString(Held.serializer(), it)) }) }
    val session: String? get() = held?.token
    override fun read() = held
    /** The session it was is over, or about to be, and there is a next one. */
    fun over(token: String): Boolean = held.let { it != null && (it.token != token || (it.renewal != null && System.currentTimeMillis() >= it.renewAt)) }
    @Synchronized override fun swap(old: Held, new: Held) = (held == old).also { if (it) held = new }
    var name: String?
        get() = p.getString("name", null)
        set(v) = put("name", v)
    var email: String?
        get() = p.getString("email", null)
        set(v) = put("email", v)
    var org: String?
        get() = p.getString("org", null)
        set(v) = put("org", v)
    /** The workspace's name in the website's addresses. */
    var slug: String?
        get() = p.getString("slug", null)
        set(v) = put("slug", v)
    var library: String?
        get() = p.getString("library", null)
        set(v) = put("library", v)
    var hasStorage: Boolean
        get() = p.getBoolean("storage", false)
        set(v) = put("storage", v)

    /** The first questions were answered or put off. */
    var started: Boolean
        get() = p.getBoolean("started", false)
        set(v) = put("started", v)
    var backup: Boolean
        get() = p.getBoolean("backup", false)
        set(v) = put("backup", v)
    var wifiOnly: Boolean
        get() = p.getBoolean("wifi", true)
        set(v) = put("wifi", v)
    var largeCharging: Boolean
        get() = p.getBoolean("large", true)
        set(v) = put("large", v)
    /** A word once a week at most, when there is much to clean up; and when the last one was. */
    var nudges: Boolean
        get() = p.getBoolean("nudges", true)
        set(v) = put("nudges", v)
    var nudged: Long
        get() = p.getLong("nudged", 0)
        set(v) = put("nudged", v)
    /** The last 30 days are left on the phone when space is freed. */
    var keepNew: Boolean
        get() = p.getBoolean("keepNew", true)
        set(v) = put("keepNew", v)
    // How the app looks

    /** As the phone, light or dark. */
    var look: String
        get() = p.getString("look", null) ?: PHONE
        set(v) = put("look", v)

    // How the wall is

    /** The card at the left has looked out once. */
    var looked: Boolean
        get() = p.getBoolean("looked", false)
        set(v) = put("looked", v)

    /** What is locked leaves the phone's gallery too, where it can. */
    var lockTakes: Boolean
        get() = p.getBoolean("lockTakes", true)
        set(v) = put("lockTakes", v)

    /** The photos were asked for once, on the first page. */
    var welcomed: Boolean
        get() = p.getBoolean("welcomed", false) || started || session != null
        set(v) = put("welcomed", v)
    /** Sort by. At first the newest are at the top, as on most Android phones; whoever chose keeps what they chose. */
    var newestLast: Boolean
        get() = p.getBoolean("newestLast", false)
        set(v) = put("newestLast", v)
    var sections: Boolean
        get() = p.getBoolean("sections", false)
        set(v) = put("sections", v)
    var largeFavourites: Boolean
        get() = p.getBoolean("largeFavourites", false)
        set(v) = put("largeFavourites", v)
    var haptics: Boolean
        get() = p.getBoolean("haptics", true)
        set(v) = put("haptics", v)
    /** What was looked through on "Tidy up", the last few thousand. */
    var tidied: Set<String>
        get() = p.getStringSet("tidied", null)?.toSet() ?: emptySet()
        set(v) { file.edit(commit = true) { putStringSet("tidied", if (v.size > 5_000) v.drop(v.size - 5_000).toSet() else v) }; tell() }
    /** Also when they chose none. */
    val foldersChosen: Boolean get() = p.contains("folders")
    /** MediaStore's ids of the folders to back up. */
    var folders: Set<String>
        get() = p.getStringSet("folders", null)?.toSet() ?: emptySet()
        set(v) { file.edit(commit = true) { putStringSet("folders", v) }; tell() }
    /** A phone's sign-in was copied: the event to tell of, and the last one that was told. */
    var copied: String?
        get() = p.getString("copied", null)
        set(v) { if (v != copied) put("copied", v) }
    var told: String?
        get() = p.getString("told", null)
        set(v) = put("told", v)
    var lastRun: Long
        get() = p.getLong("lastRun", 0)
        set(v) = put("lastRun", v)
    /** How the last run ended when something is in the way: a word that Backup's page knows. */
    var trouble: String?
        get() = p.getString("trouble", null)
        set(v) { if (v != trouble) put("trouble", v) }
    val device: String get() = p.getString("device", null) ?: UUID.randomUUID().toString().also { put("device", it) }

    @Synchronized fun signOut() {
        val keep = mapOf("server" to server, "told" to told, "look" to look)
        // How the wall looks is the phone's and not the account's.
        val likes = listOf("newestLast", "sections", "largeFavourites", "haptics", "welcomed", "looked", "nudges").filter(file::contains).associateWith { file.getBoolean(it, true) } + ("welcomed" to true)
        open = null
        file.edit(commit = true) { clear(); keep.forEach { (k, v) -> putString(k, v) }; likes.forEach { (k, v) -> putBoolean(k, v) } }
        tell()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
            )
            generateKey()
        }
    }
    private fun seal(s: String): String {
        val c = Cipher.getInstance(AES).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(c.iv + c.doFinal(s.toByteArray()), Base64.NO_WRAP)
    }
    /** Null when the key is gone, as after the phone was restored: then one signs in again. */
    private fun unseal(s: String): String? = runCatching {
        val b = Base64.decode(s, Base64.NO_WRAP)
        val c = Cipher.getInstance(AES).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)) }
        String(c.doFinal(b, 12, b.size - 12))
    }.getOrNull()

    companion object {
        const val PHONE = "phone"
        const val LIGHT = "light"
        const val DARK = "dark"
        private const val ALIAS = "session"
        private const val AES = "AES/GCM/NoPadding"
    }
}
