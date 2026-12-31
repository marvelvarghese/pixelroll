package app.pixelroll.engine

import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.Serializable

@Serializable
data class Place(val country: String, val countryName: String, val state: String? = null, val city: String? = null, val count: Int = 0, val coverAssetId: String? = null) {
    val name: String get() = city ?: state ?: countryName
}

/** What somebody looks for. Everything given must hold. */
@Serializable
data class Search(val words: String = "", val year: Int? = null, val month: Int? = null, val place: Place? = null, val camera: String? = null, val kind: Kind? = null, val favourites: Boolean = false, val tag: String? = null, val loose: Boolean = false) {
    enum class Kind { PHOTOS, VIDEOS }

    val empty: Boolean get() = copy(words = words.trim()) == Search()

    /** The time it was taken in, in milliseconds. A month is one of the clock on the wall where this phone is, as on the wall of photos. */
    fun time(zone: ZoneId): LongRange? = year?.let { y ->
        val from = LocalDate.of(y, month ?: 1, 1)
        fun at(d: LocalDate) = d.atStartOfDay(zone).toInstant().toEpochMilli()
        at(from) until at(if (month == null) from.plusYears(1) else from.plusMonths(1))
    }
    /** Each has to be found somewhere. */
    val parts: List<String> get() = plain(words).split(Regex("\\s+")).filter(String::isNotEmpty).distinct().take(8)
}
