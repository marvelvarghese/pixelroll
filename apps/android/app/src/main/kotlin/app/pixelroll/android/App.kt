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
import app.pixelroll.engine.Api
import app.pixelroll.engine.httpClient
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import okio.Path.Companion.toOkioPath

/** What every part of the app shares. There is one of each, made when first asked for. */
class App : Application(), SingletonImageLoader.Factory, Configuration.Provider {
    /** Its jobs keep clear of the number of ours (BackUpNow). */
    override val workManagerConfiguration get() = Configuration.Builder().setJobSchedulerJobIdRange(1000, 100_000).build()

    val prefs by lazy { Prefs(this) }
    val db by lazy { Db(this) }
    val http by lazy { httpClient() }

    /** Another server means another client: a session is never sent to a server it is not from. */
    @Volatile private var made: Api? = null
    val api: Api
        get() = made?.takeIf { it.base.toString().trimEnd('/') == prefs.server.trimEnd('/') } ?: Api(prefs.server, http) { prefs.session }.also { made = it }

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(BACKUP_CHANNEL, getString(R.string.backup), NotificationManager.IMPORTANCE_LOW),
        )
    }

    /** Pictures come from PixelRoll with the session, and from the phone. The session goes to PixelRoll's address only. */
    override fun newImageLoader(context: PlatformContext): ImageLoader {
        val pictures = http.newBuilder().addInterceptor { chain ->
            val r = chain.request()
            val ours = r.url.host == api.base.host && r.url.port == api.base.port && r.url.scheme == api.base.scheme
            chain.proceed(prefs.session?.takeIf { ours }?.let { r.newBuilder().header("authorization", "Bearer $it").build() } ?: r)
        }.build()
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
        fun of(c: Context) = c.applicationContext as App
        fun deviceName(c: Context): String = Settings.Global.getString(c.contentResolver, Settings.Global.DEVICE_NAME) ?: android.os.Build.MODEL
    }
}
