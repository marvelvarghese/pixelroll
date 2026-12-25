package app.pixelroll.engine

import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What somebody says of a photo, over what its file says. The file is not changed. */
object Edits {
    /** The clock where it was taken. Where nobody knows which that was, it is this phone's. */
    data class Taken(val local: LocalDateTime, val offset: ZoneOffset)

    fun taken(details: Details, takenAt: Instant, here: ZoneId): Taken {
        val local = details.localTime?.let { try { LocalDateTime.parse(it) } catch (_: DateTimeException) { null } }
        val offset = details.timeZone?.let { try { ZoneOffset.of(it) } catch (_: DateTimeException) { null } }
        return when {
            local != null -> Taken(local, offset ?: here.rules.getOffset(local))
            offset != null -> Taken(LocalDateTime.ofInstant(takenAt, offset), offset)
            else -> here.rules.getOffset(takenAt).let { Taken(LocalDateTime.ofInstant(takenAt, it), it) }
        }
    }

    fun date(t: Taken): JsonObject = JsonObject(mapOf("takenAt" to JsonPrimitive(t.local.format(DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss")) + if (t.offset == ZoneOffset.UTC) "+00:00" else t.offset.id)))
    fun place(p: Spot?): JsonObject = JsonObject(mapOf("place" to if (p == null) JsonNull else buildJsonObject { put("lat", p.lat); put("lon", p.lon) }))
    fun description(words: String?): JsonObject = JsonObject(mapOf("description" to (words?.trim()?.take(5000)?.ifEmpty { null }?.let(::JsonPrimitive) ?: JsonNull)))

    data class Spot(val lat: Double, val lon: Double)
    private val NUMBERS = Regex("""^\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([NS])?\s*[,;\s]\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?\s*$""", RegexOption.IGNORE_CASE)
    /** "27.7172, 85.3240" and "27.7172° N, 85.3240° E", as maps give them. Null for anything else. */
    fun spot(text: String): Spot? {
        val (lat, south, lon, west) = NUMBERS.find(text)?.destructured ?: return null
        val a = lat.toDouble() * if (south.equals("S", true)) -1 else 1
        val b = lon.toDouble() * if (west.equals("W", true)) -1 else 1
        return if (a in -90.0..90.0 && b in -180.0..180.0) Spot(a, b) else null
    }
}
