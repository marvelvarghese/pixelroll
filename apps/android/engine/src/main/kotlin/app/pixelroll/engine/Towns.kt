package app.pixelroll.engine

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.text.Normalizer
import java.util.Locale
import java.util.zip.InflaterInputStream
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot

/** @param state the province or region; null where none is known @param country its code of two letters */
data class Town(val city: String, val state: String?, val country: String)

/**
 * The nearest town to where a photo was taken. The list comes with the app, so nobody is
 * asked and a photo's place stays on the phone. It is the server's own (packages/places,
 * from GeoNames, CC BY 4.0) with the same rules, so both say the same of a photo.
 */
class Towns private constructor(private val lat: ShortArray, private val lon: ShortArray, private val region: ShortArray, private val reach: ByteArray, private val regions: List<String>, private val names: List<String>) {
    fun nearest(at: Pair<Double, Double>): Town? {
        val (y, x) = at.first * 100 to at.second * 100
        if (!(abs(at.first) <= 90 && abs(at.second) <= 180)) return null
        val band = MAX_KM / KM_PER_DEGREE * 100
        val squeeze = cos(Math.toRadians(at.first))
        // Sorted by latitude: only the towns in the band around the point are looked at.
        var (from, to) = 0 to lat.size
        while (from < to) { val mid = (from + to) ushr 1; if (lat[mid] < y - band) from = mid + 1 else to = mid }
        class Near(val i: Int, val km: Double, val reach: Double)
        val near = ArrayList<Near>()
        while (from < lat.size && lat[from] <= y + band) {
            var dx = abs(lon[from] - x)
            if (dx > 18_000) dx = 36_000 - dx // across the date line
            val km = hypot(lat[from] - y, dx * squeeze) / 100 * KM_PER_DEGREE
            if (km <= MAX_KM) near += Near(from, km, (reach[from].toInt() and 0xff) / 10.0)
            from++
        }
        val first = near.minByOrNull { it.km } ?: return null
        // The nearest, unless the photo is as good as inside a far larger one: a harbour is the city's, not the village's across the water.
        var best = first
        for (n in near) if (n.reach >= 3 * first.reach && n.km - n.reach < best.km - best.reach && land(n.i) == land(first.i)) best = n
        val (country, state) = of(best.i).split("\t")
        return Town(names[best.i], state.ifEmpty { null }, country)
    }
    /** About where a town is: a photo of which only that is known lies within it. Of two that are called the same, the larger. */
    fun where(t: Town): Point? {
        val region = "${t.country}\t${t.state.orEmpty()}"
        return names.indices.filter { names[it] == t.city && of(it) == region }.maxByOrNull { reach[it].toInt() and 0xff }?.let { Point(lat[it] / 100.0, lon[it] / 100.0) }
    }
    private fun of(i: Int) = regions[region[i].toInt() and 0xffff]
    private fun land(i: Int) = of(i).take(2)

    companion object {
        /** Farther than this from any town a photo has no place: the sea, a desert, a flight. */
        private const val MAX_KM = 50.0
        private const val KM_PER_DEGREE = 111.2
        /** Read on first use; about 5 MB while it is held. */
        val here: Towns by lazy(::read)
        private fun read(): Towns {
            val raw = InflaterInputStream(Towns::class.java.getResourceAsStream("/places.bin")!!.buffered()).use { it.readBytes() }
            // Behind the columns the regions, a zero and the names. Of these there are as many as there are towns.
            val n = COUNT
            val b = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
            fun shorts(at: Int) = ShortArray(n).also { b.position(at); b.asShortBuffer().get(it) }
            val text = n * 7
            var cut = text
            while (raw[cut] != 0.toByte()) cut++
            fun lines(from: Int, to: Int) = String(raw, from, to - from, Charsets.UTF_8).split("\n")
            return Towns(shorts(0), shorts(n * 2), shorts(n * 4), raw.copyOfRange(n * 6, text), lines(text, cut), lines(cut + 1, raw.size))
        }
        private val COUNT: Int get() = Towns::class.java.getResourceAsStream("/places.count")!!.use { String(it.readBytes()).trim().toInt() }
    }
}

/** What a country is called, from its code. */
fun countryName(code: String, language: Locale = Locale.getDefault()): String = runCatching { Locale.Builder().setRegion(code).build().getDisplayCountry(language) }.getOrNull()?.ifEmpty { null } ?: code

/** As it is compared when somebody looks for it: "Zürich" is found by "zurich". */
fun plain(s: String): String = if (s.all { it.code < 128 }) s.lowercase() else MARKS.replace(Normalizer.normalize(s.lowercase(), Normalizer.Form.NFD), "")
private val MARKS = Regex("[\\u0300-\\u036f]")
