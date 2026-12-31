package app.pixelroll.engine

import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add

@Serializable data class Suggestion(val value: String, val count: Int = 0, val label: String? = null)
@Serializable
data class Place(val country: String, val countryName: String, val state: String? = null, val city: String? = null, val count: Int = 0, val coverAssetId: String? = null) {
    val name: String get() = city ?: state ?: countryName
}

/** What somebody looks for. Everything given must hold. */
@Serializable
data class Search(val words: String = "", val year: Int? = null, val month: Int? = null, val place: Place? = null, val camera: String? = null, val kind: Kind? = null, val favourites: Boolean = false, val tag: String? = null, val loose: Boolean = false) {
    enum class Kind { PHOTOS, VIDEOS }

    val empty: Boolean get() = filter(ZoneId.of("UTC")).isEmpty()

    /** As the server wants it. A month is one of the clock on the wall where this phone is, as on the wall of photos. */
    fun filter(zone: ZoneId): JsonObject = buildJsonObject {
        words.trim().take(200).ifEmpty { null }?.let { put("query", it) }
        year?.let { y ->
            val from = LocalDate.of(y, month ?: 1, 1)
            put("takenAfter", from.atStartOfDay(zone).toInstant().toString())
            put("takenBefore", (if (month == null) from.plusYears(1) else from.plusMonths(1)).atStartOfDay(zone).toInstant().toString())
        }
        place?.let { p ->
            put("country", p.country)
            // Two towns of one name are told apart by it.
            p.state?.let { put("state", it) }
            p.city?.let { put("city", it) }
        }
        camera?.let { put("model", it) }
        if (favourites) put("favourite", true)
        tag?.let { put("tag", it) }
        if (loose) put("notInAlbum", true)
        kind?.let { k -> putJsonArray("kinds") { for (x in if (k == Kind.VIDEOS) listOf("video") else listOf("image", "raw", "live")) add(x) } }
    }
}
