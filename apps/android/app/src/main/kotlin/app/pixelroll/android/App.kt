package app.pixelroll.android

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.provider.Settings
import androidx.work.Configuration
import app.pixelroll.android.data.Db
import app.pixelroll.android.data.LocalThumb
import app.pixelroll.android.data.Prefs
import app.pixelroll.android.ui.Listed
import app.pixelroll.android.ui.Say
import app.pixelroll.android.ui.Step
import app.pixelroll.android.ui.Wanted
import app.pixelroll.engine.Api
import app.pixelroll.engine.PhotoEdit
import app.pixelroll.engine.Session
import app.pixelroll.engine.httpClient
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import okio.Path.Companion.toOkioPath

/** What every part of the app shares. There is one of each, made when first asked for. */
class App : Application(), SingletonImageLoader.Factory, Configuration.Provider {
    /** Its jobs keep clear of the number of ours (BackUpNow). */
    override val workManagerConfiguration get() = Configuration.Builder().setJobSchedulerJobIdRange(1000, 100_000).build()

    val prefs by lazy { Prefs(this) }
    val db by lazy { Db(this) { prefs.library } }
    val http by lazy { httpClient() }
    /** For what somebody started and does not wait for. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    /** Lists of photos that only the server has, by the page they are on (Albums.kt). */
    val lists = HashMap<String, Listed>()
    val said = MutableStateFlow<Say?>(null)
    /** What was done to a photo, to be done to others, until the app ends. */
    val copied = MutableStateFlow<PhotoEdit?>(null)
    fun say(s: Say) { said.value = s }
    /** A page that a notification leads to. */
    val opens = MutableStateFlow<String?>(null)

    /** Locked is open: only while its page is there and the app is on the screen. */
    val unlocked = MutableStateFlow(false)
    /** What a page last worked out, and from what: whoever comes back to it finds it as it was, and nothing moves under a finger. */
    val worked = java.util.concurrent.ConcurrentHashMap<String, Pair<Any, Any>>()
    /** How far it is with taking locked photos off the phone's gallery (ui/Locked.kt); null when nothing is being taken. */
    internal val taking = MutableStateFlow<Step?>(null)

    /** What somebody chose in Android's share drawer, or under More: the page that it needs lies over whatever is open. */
    val wanted = MutableStateFlow<Wanted?>(null)
    /** What was put into the drawer, under a number that nobody else can guess: no other app can ask for a link to somebody's photos. */
    private val offered = LinkedHashMap<String, Wanted>()
    @Synchronized fun offer(w: Wanted): String = UUID.randomUUID().toString().also { offered[it] = w; if (offered.size > 20) offered.remove(offered.keys.first()) }
    @Synchronized fun taken(number: String?) { offered[number ?: return]?.let { wanted.value = it } }

    /** Another server means another client: a session is never sent to a server it is not from. */
    @Volatile private var made: Api? = null
    val api: Api
        @Synchronized get() = made?.takeIf { it.base.toString().trimEnd('/') == prefs.server.trimEnd('/') } ?: Api(prefs.server, http, Session(prefs.server, http, prefs)).also { made = it }

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(BACKUP_CHANNEL, getString(R.string.backup), NotificationManager.IMPORTANCE_LOW),
        )
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CLEANUP_CHANNEL, getString(R.string.cleanup), NotificationManager.IMPORTANCE_LOW),
        )
    }

    /** Pictures come from PixelRoll with the session, and from the phone. The session goes to PixelRoll's address only. */
    override fun newImageLoader(context: PlatformContext): ImageLoader {
        val pictures = http.newBuilder().addInterceptor { api.signing().intercept(it) }.build()
        return ImageLoader.Builder(context)
            .components {
                add(OkHttpNetworkFetcherFactory(callFactory = { pictures }))
                add(LocalThumb.Factory())
                add(LocalThumb.Key())
            }
            .diskCache { DiskCache.Builder().directory(cacheDir.resolve("pictures").toOkioPath()).maxSizeBytes(300L shl 20).build() }
            .crossfade(80)
            .build()
    }

    companion object {
        const val BACKUP_CHANNEL = "backup"
        const val CLEANUP_CHANNEL = "cleanup"
        fun of(c: Context) = c.applicationContext as App
        fun deviceName(c: Context): String = Settings.Global.getString(c.contentResolver, Settings.Global.DEVICE_NAME) ?: android.os.Build.MODEL
    }
}
