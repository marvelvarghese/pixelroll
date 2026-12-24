package app.pixelroll.engine

import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source

/** A file on the phone that can be read from any place, as often as needed. */
interface FileSource {
    val name: String
    val type: String
    val size: Long
    /** ISO time it was taken. */
    val takenAt: String
    val folder: String?
    val deviceAssetId: String
    fun open(from: Long): InputStream
}

/** The file is no longer what it was when its upload began. */
class FileChanged : IOException("The file changed")
/** The upload ended without a photo. */
class UploadEnded(val code: String, message: String) : IOException(message)
/** The person's storage answered this, to a request that carried nothing of theirs. */
class StorageRefused(val status: Int) : IOException("The storage answered $status")

data class Sent(val asset: Asset, val duplicate: Boolean)

/**
 * Brings a file into a library (large-uploads design §2). A small one goes in one
 * request. A larger one goes in parts, to the person's storage itself where that
 * takes them, and through PixelRoll where not.
 *
 * What has arrived is asked, never remembered. So a file that was cut off, by the
 * network, by Android or by a restart, goes on when this is called again.
 */
class Uploader(
    private val api: Api,
    private val org: String,
    private val library: String,
    private val deviceId: String,
    /** For the person's storage: knows no session and sends none. */
    private val storage: OkHttpClient = api.http,
    private val small: Long = 16L shl 20,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    suspend fun send(file: FileSource, sha1: String, onProgress: (Long) -> Unit = {}): Sent {
        if (file.size <= small) return whole(file, onProgress)
        return try {
            inParts(file, sha1, onProgress)
        } catch (e: UploadEnded) {
            // Some storage keeps half an upload for a day only. It is sent anew, once.
            if (e.code != "upload_lost") throw e
            inParts(file, sha1, onProgress)
        }
    }

    private suspend fun whole(file: FileSource, onProgress: (Long) -> Unit): Sent {
        val headers = buildMap {
            put("x-pixelroll-filename", Api.enc(file.name))
            put("x-pixelroll-taken-at", file.takenAt)
            put("x-pixelroll-device-id", deviceId)
            put("x-pixelroll-device-asset-id", Api.enc(file.deviceAssetId))
            file.folder?.let { put("x-pixelroll-folder", Api.enc(it)) }
        }
        // The same bytes twice are one photo, so this may be asked again.
        val up = again { api.uploadWhole(org, library, Part(file, 0, file.size, file.type), headers) }
        onProgress(file.size)
        // The server's answer has the size and no checksum. Another size is another file, and is not taken for this one.
        if (up.asset.sizeBytes != file.size) throw UploadEnded("other_size", "It arrived with another size")
        return Sent(up.asset, up.duplicate)
    }

    private suspend fun inParts(file: FileSource, sha1: String, onProgress: (Long) -> Unit): Sent {
        val started = again { api.uploadStart(org, library, NewUpload(file.name, file.type, file.size, sha1, file.takenAt, file.folder, deviceId, file.deviceAssetId)) }
        started.asset?.let { if (started.duplicate) return Sent(it, true) }
        var up = started.upload ?: throw IOException("The server started nothing")
        var direct = up.direct
        var proven = false
        var refusals = 0
        var tries = 0
        if (up.known) onProgress(up.held)
        while (up.state == "open" && up.held < up.sizeBytes) {
            if (!up.known) {
                if (++tries >= TRIES) throw IOException("The storage does not answer")
                pause(wait(tries))
                up = again { api.upload(org, up.id) }
                continue
            }
            val before = up.held
            var failed: IOException? = null
            try {
                if (direct) sendDirect(file, up) { proven = true; onProgress(it) } else sendThrough(file, up)
            } catch (e: FileChanged) {
                throw e
            } catch (e: IOException) {
                if (e is ApiError && !e.passing && e.code !in OVER) {
                    if (e.code == "direct_unsupported") direct = false else throw e
                }
                failed = e
                // PixelRoll answers and the storage does not: the way there is closed.
                if (direct && !proven && e !is ApiError && ++refusals >= 2) direct = false
            }
            up = again { api.upload(org, up.id) }
            if (up.known) onProgress(up.held)
            tries = if (up.held > before) 0 else tries + 1
            if (tries >= TRIES) throw failed ?: IOException("The upload got no further")
            if (failed != null) pause(wait(tries))
        }
        var asked = 0
        while (up.state == "open" || up.state == "checking") {
            up = if (up.state == "open") again { api.uploadComplete(org, up.id, sha1) } else again { api.upload(org, up.id) }
            if (up.state == "checking") pause(minOf(15_000L, 1000L shl minOf(asked++, 4)))
        }
        up.asset?.let { if (up.state == "done") return Sent(it, up.duplicate) }
        throw UploadEnded(up.error?.code ?: "upload_${up.state}", up.error?.message ?: "The upload ended")
    }

    private suspend fun sendThrough(file: FileSource, up: Upload) {
        val end = minOf(up.sizeBytes, up.receivedBytes + maxOf(up.sendBytes, 1))
        api.uploadSend(org, up.id, up.receivedBytes, Part(file, up.receivedBytes, end, OCTETS))
    }

    /** One part at a time: a phone's line gains little from more, and a stop then loses one part at most. */
    private suspend fun sendDirect(file: FileSource, up: Upload, sent: (Long) -> Unit) {
        val have = up.parts?.toHashSet() ?: hashSetOf()
        val missing = (1..up.partCount).filter { it !in have && up.partEnd(it) > (if (up.parts != null) 0 else up.receivedBytes) }
        var bytes = up.held
        for (some in missing.chunked(LINKS)) {
            // Addresses are asked for as they are needed: on a slow line the last would be too old.
            val links = api.uploadLinks(org, up.id, some)
            if (links.kind == "session") {
                var from = up.receivedBytes
                val url = links.url ?: throw IOException("No address")
                while (from < up.sizeBytes) {
                    val to = minOf(up.sizeBytes, from + links.sendBytes)
                    from = put(url, file, from, to, "bytes $from-${to - 1}/${up.sizeBytes}")
                    sent(from)
                }
                return
            }
            for (l in links.parts) {
                val from = (l.n - 1) * up.partBytes
                put(l.url, file, from, up.partEnd(l.n), null)
                bytes += up.partEnd(l.n) - from
                sent(bytes)
            }
        }
    }

    /** @return how far the storage is, by its own word where it gives one. */
    private suspend fun put(url: String, file: FileSource, from: Long, to: Long, range: String?): Long {
        val request = Request.Builder().url(url).put(Part(file, from, to, null))
        range?.let { request.header("content-range", it) }
        storage.newCall(request.build()).await().use { res ->
            if (!res.isSuccessful && res.code != 308) throw StorageRefused(res.code)
            val took = res.header("range")?.let { Regex("^bytes=0-(\\d+)$").find(it)?.groupValues?.get(1)?.toLong() }
            return if (res.code == 308 && took != null) took + 1 else to
        }
    }

    private suspend fun <T> again(ask: suspend () -> T): T {
        var tries = 1
        while (true) {
            currentCoroutineContext().ensureActive()
            try {
                return ask()
            } catch (e: CancellationException) {
                throw e
            } catch (e: FileChanged) {
                throw e
            } catch (e: IOException) {
                if ((e is ApiError && !e.passing) || tries >= TRIES) throw e
                pause(wait(tries++))
            }
        }
    }

    private fun wait(tries: Int) = minOf(30_000L, 1000L shl minOf(maxOf(tries - 1, 0), 5))

    private companion object {
        /** In a row, without getting further. Then the run ends, and Android starts another when there is a network. */
        const val TRIES = 5
        const val LINKS = 4
        const val OCTETS = "application/octet-stream"
        val OVER = setOf("upload_complete", "upload_not_found", "upload_lost")
    }
}

/** A piece of a file, read as it is sent: never in memory whole. */
internal class Part(private val file: FileSource, private val from: Long, private val to: Long, private val type: String?) : RequestBody() {
    override fun contentType() = type?.toMediaTypeOrNull()
    override fun contentLength() = to - from
    override fun writeTo(sink: BufferedSink) {
        file.open(from).source().use { source ->
            var left = to - from
            while (left > 0) {
                val n = source.read(sink.buffer, minOf(left, 64L * 1024))
                if (n < 0) throw FileChanged()
                left -= n
                sink.emitCompleteSegments()
            }
        }
    }
}

/** SHA-1 of a file, in hex: how PixelRoll knows a photo it has. */
suspend fun sha1(file: FileSource): String {
    val digest = MessageDigest.getInstance("SHA-1")
    val buffer = ByteArray(256 * 1024)
    var read = 0L
    file.open(0).use { s ->
        while (true) {
            currentCoroutineContext().ensureActive()
            val n = s.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
            read += n
        }
    }
    if (read != file.size) throw FileChanged()
    return digest.digest().joinToString("") { "%02x".format(it) }
}
