package app.pixelroll.engine

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// What can be tidied away among somebody's photos, and which of them are a journey. The
// rules are those of packages/contracts/src/photo-tidy.ts, and its samples are what this is
// tested with, so that the iPhone app and the website answer the same.

private const val DAY = 86_400_000L

/** 16 × 16 lightnesses from 0 to 255, row by row, and the colour of all of it. */
class SmallPicture(val light: IntArray, val colour: IntArray) {
    /** How alike two are, 1 for the same; a darker one of the same is as alike. 0 where one is all of one colour: then nobody can tell. */
    fun likeness(b: SmallPicture): Double {
        if (light.size != N || b.light.size != N) return 0.0
        val ma = light.sum().toDouble() / N
        val mb = b.light.sum().toDouble() / N
        var xy = 0.0
        var xx = 0.0
        var yy = 0.0
        for (i in 0 until N) { val x = light[i] - ma; val y = b.light[i] - mb; xy += x * y; xx += x * x; yy += y * y }
        if (xx / N < 25 || yy / N < 25) return 0.0
        val p = lean()
        val q = b.lean()
        if ((0..2).any { abs(p[it] - q[it]) > 0.2 }) return 0.0
        return xy / sqrt(xx * yy)
    }
    /** What it has more or less of besides the light. */
    private fun lean(): DoubleArray { val m = max(1.0, colour.sum() / 3.0); return DoubleArray(3) { colour[it] / m } }
    companion object { const val SIDE = 16; private const val N = SIDE * SIDE }
}

/**
 * @param checksum null where nobody reckoned it @param sharp see Tidying.sharpness; null where nobody can tell
 * @param received it came from somebody, as in a message @param kept a favourite, edited, shared, locked or in an album: it is never offered
 */
data class Loose(
    val key: String, val takenAt: Long, val width: Int, val height: Int, val bytes: Long, val checksum: String? = null, val small: SmallPicture? = null, val sharp: Double? = null,
    val video: Boolean = false, val screenshot: Boolean = false, val received: Boolean = false, val kept: Boolean = false,
)
/** The same photo several times. The best one stays. */
data class Several(val best: String, val others: List<String>)
data class Untidy(val copies: List<Several> = emptyList(), val alike: List<Several> = emptyList(), val screenshots: List<String> = emptyList(), val blurry: List<String> = emptyList()) {
    val offered get() = (copies + alike).flatMap { it.others } + screenshots + blurry
    /** How many there are to look through: those that stay are not counted. */
    val count get() = (copies + alike).sumOf { it.others.size } + screenshots.size + blurry.size
}

object Tidying {
    const val ALIKE = 0.95
    const val BLURRY = 0.35
    private const val TILE = 64
    private const val REACH = 4

    /** @param keep what somebody said to keep, by key; it is not asked about again */
    fun find(photos: List<Loose>, now: Long, keep: Set<String> = emptySet()): Untidy {
        val all = photos.map { if (it.key in keep) it.copy(kept = true) else it }.sortedWith(compareByDescending<Loose> { it.takenAt }.thenBy { it.key })
        val taken = HashSet<String>()
        fun take(g: Several) = g.also { taken += it.best; taken += it.others }

        val copies = all.filter { it.checksum != null }.groupBy { it.bytes to it.checksum }.values.mapNotNull { if (it.size > 1) several(it)?.let(::take) else null }

        val runs = ArrayList<ArrayList<Loose>>()
        for (p in all) {
            if (p.key in taken || p.video || p.screenshot || p.small == null) continue
            val run = runs.lastOrNull()
            // Alike to the first of them, so that a slow turn does not end somewhere else.
            if (run != null && run.last().takenAt - p.takenAt <= 60_000 && run[0].small!!.likeness(p.small) >= ALIKE) run += p else runs += arrayListOf(p)
        }
        val alike = runs.filter { it.size > 1 }.mapNotNull { some ->
            // What is blurry among them is not the best one.
            val clear = some.filter { it.kept || it.sharp == null || it.sharp >= BLURRY }
            val rest = if (clear.isEmpty()) emptyList() else some.filter { it !in clear }.map { it.key }
            val g = several(clear.ifEmpty { some })
            if (g != null) take(Several(g.best, g.others + rest)) else if (rest.isNotEmpty()) take(Several(clear.sortedWith(BETTER)[0].key, rest)) else null
        }

        val left = all.filter { it.key !in taken && !it.kept && !it.video }
        return Untidy(copies, alike, left.filter { it.screenshot && now - it.takenAt >= 30 * DAY }.map { it.key }, left.filter { !it.screenshot && it.sharp != null && it.sharp < BLURRY }.map { it.key })
    }

    /** The one that stays comes first: one that is kept, the original before one that somebody sent, the larger, the older. */
    private val BETTER = compareByDescending<Loose> { it.kept }.thenBy { it.received }.thenByDescending { it.width.toLong() * it.height }.thenByDescending { it.bytes }.thenBy { it.takenAt }.thenBy { it.key }
    private fun several(all: List<Loose>): Several? {
        val sorted = all.sortedWith(BETTER)
        return sorted.drop(1).filter { !it.kept }.map { it.key }.takeIf { it.isNotEmpty() }?.let { Several(sorted[0].key, it) }
    }

    /** Once a week at most, and only where it is worth a minute of somebody's time. */
    fun worthANudge(count: Int, now: Long, last: Long?) = count >= 20 && (last == null || now - last >= 7 * DAY)

    /**
     * How sharp the sharpest part of a photo is, from 0 to 1, or null where nothing in it has
     * an edge. Each part is made softer, and how much that takes from it says how sharp it was:
     * what was soft already loses little.
     * @param light its lightnesses from 0 to 255, row by row, the longer side 512 points
     */
    fun sharpness(light: IntArray, width: Int, height: Int): Double? {
        var best: Double? = null
        for (top in 0..height - TILE / 2 step TILE) for (left in 0..width - TILE / 2 step TILE) {
            val w = min(TILE, width - left)
            val h = min(TILE, height - top)
            var sum = 0L
            var squares = 0L
            for (y in 0 until h) for (x in 0 until w) { val v = light[(top + y) * width + left + x]; sum += v; squares += v * v }
            val n = (w * h).toDouble()
            if (squares / n - (sum / n) * (sum / n) < 100) continue
            val corner = top * width + left
            // A way in which nothing changes, as along stripes, says nothing. A hand that moved makes it soft in one way only.
            val sharp = listOf(lost(light, corner, 1, width, w, h), lost(light, corner, width, 1, h, w)).filter { it.first >= 1 }.minOfOrNull { it.second / it.first } ?: continue
            if (best == null || sharp > best) best = sharp
        }
        return best
    }
    /** How much one point differs from the next, and how much of that is lost when it is made softer. `along` leads to the next point, `across` to the next row. */
    private fun lost(p: IntArray, corner: Int, along: Int, across: Int, long: Int, rows: Int): Pair<Double, Double> {
        var had = 0L
        // In ninths, so that nothing is rounded.
        var gone = 0L
        for (row in 0 until rows) {
            val from = corner + row * across
            fun at(i: Int) = p[from + min(long - 1, max(0, i)) * along]
            var soft = 0
            for (k in -REACH..REACH) soft += at(k)
            for (i in 1 until long) {
                val next = soft + at(i + REACH) - at(i - 1 - REACH)
                val d = abs(at(i) - at(i - 1))
                had += d
                gone += max(0, d * WIDE - abs(next - soft))
                soft = next
            }
        }
        val n = rows.toDouble() * (long - 1)
        return had / n to gone / n / WIDE
    }
    private const val WIDE = 2 * REACH + 1
}

data class Point(val lat: Double, val lon: Double) {
    fun kilometres(b: Point): Double {
        val r = PI / 180
        val h = sin((b.lat - lat) * r / 2).let { it * it } + cos(lat * r) * cos(b.lat * r) * sin((b.lon - lon) * r / 2).let { it * it }
        return 2 * 6371 * asin(min(1.0, sqrt(h)))
    }
}
/** @param day days since 1970 by the clock where it was taken */
class Taken(val key: String, val takenAt: Long, val day: Int, val place: Point? = null, val town: String? = null, val country: String? = null, val screenshot: Boolean = false)
/**
 * @param photos newest first @param maybe taken meanwhile, and nobody knows where
 * @param town that at least half of them are of; else `countries` says where: one, or the two with most
 */
data class Trip(val firstDay: Int, val lastDay: Int, val photos: List<String>, val maybe: List<String>, val town: String?, val countries: List<String>)

object Trips {
    private const val AWAY = 50.0
    private const val FEWEST = 15
    private const val HALF_A_YEAR = 182
    private const val CELL = 0.25

    /** Journeys somebody is back from, the newest first. @param answered the first and the last day of those that were said yes or no to */
    fun find(photos: List<Taken>, today: Int, answered: List<Pair<Int, Int>> = emptyList()): List<Trip> {
        val all = photos.filter { !it.screenshot }.sortedWith(compareBy<Taken> { it.takenAt }.thenBy { it.key })
        val placed = all.filter { it.place != null }
        val home = Homes(placed)
        val out = ArrayList<Trip>()
        var now = ArrayList<Taken>()
        fun close() {
            val some = now
            now = ArrayList()
            if (some.size < FEWEST) return
            val firstDay = some.minOf { it.day }
            val lastDay = some.maxOf { it.day }
            // Not a night away, or somewhere somebody lived for a while.
            if (lastDay <= firstDay || lastDay - firstDay > 60 || answered.any { (a, b) -> a <= lastDay && b >= firstDay }) return
            val town = most(some.map { it.town }).firstOrNull()?.takeIf { it.second * 2 >= some.size }?.first
            out += Trip(firstDay, lastDay, some.map { it.key }.reversed(), all.filter { it.place == null && it.takenAt in some.first().takenAt..some.last().takenAt }.map { it.key }.reversed(), town, most(some.map { it.country }).take(2).map { it.first })
        }
        for (p in placed) {
            val at = home.at(p.day)
            if (at == null || at.kilometres(p.place!!) <= AWAY) { close(); continue }
            // Nothing for days, and then somewhere far again: that is another journey.
            if (now.isNotEmpty() && p.day - now.last().day > 4) close()
            now += p
        }
        // Still there, as far as anybody knows.
        if (now.isEmpty() || today - now.last().day >= 3) close()
        return out.reversed()
    }
    private fun most(names: List<String?>) = names.filter { !it.isNullOrEmpty() }.groupingBy { it!! }.eachCount().toList().sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first })

    /** Where somebody lives, as most days say it: people move, so it is asked for a time. It is worked out where it is needed and kept nowhere. */
    private class Homes(photos: List<Taken>) {
        private class Cell(val row: Int, val column: Int, val days: LinkedHashMap<Int, Point> = LinkedHashMap())
        /** One place a day in each cell of about 25 km, the first there. */
        private val cells = LinkedHashMap<Pair<Int, Int>, Cell>()
        private val known = HashMap<Int, Point?>()
        init {
            for (p in photos) {
                val at = p.place ?: continue
                val row = floor(at.lat / CELL).toInt()
                // Towards the poles there is less between two of longitude.
                val column = floor(at.lon * max(0.1, cos(row * CELL * PI / 180)) / CELL).toInt()
                cells.getOrPut(row to column) { Cell(row, column) }.days.putIfAbsent(p.day, at)
            }
        }
        /** Asked for each thirty days, not for each photo. Null where too few days are known. */
        fun at(day: Int): Point? {
            val time = Math.floorDiv(day, 30)
            if (time in known) return known[time]
            val span = time * 30 + 15 - HALF_A_YEAR..time * 30 + 15 + HALF_A_YEAR
            fun near(c: Cell) = c.days.keys.filter { it in span }
            var days = 0
            var own = 0
            var id = ""
            var best: Cell? = null
            for (c in cells.values) {
                val here = near(c)
                if (here.isEmpty()) continue
                // A home at the edge of its cell is in the next one on some days.
                val round = HashSet(here)
                for (r in -1..1) for (k in -1..1) if (r != 0 || k != 0) cells[c.row + r to c.column + k]?.let { round += near(it) }
                val name = "${c.row}:${c.column}"
                if (best != null && (round.size < days || (round.size == days && (here.size < own || (here.size == own && name > id))))) continue
                best = c; days = round.size; own = here.size; id = name
            }
            return best?.takeIf { days >= 5 }?.let { c -> near(c).map(c.days::getValue).let { all -> Point(all.sumOf { it.lat } / all.size, all.sumOf { it.lon } / all.size) } }.also { known[time] = it }
        }
    }
}
