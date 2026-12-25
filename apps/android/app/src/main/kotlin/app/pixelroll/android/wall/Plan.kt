package app.pixelroll.android.wall

import androidx.compose.runtime.Immutable
import androidx.compose.ui.geometry.Rect
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.BitSet

/**
 * A photo as a wall knows it.
 * @param day the day it was taken on, where the phone is now
 * @param ratio how wide it is for its height, 1 when nobody knows
 * @param of what it stands for, for whoever shows it
 */
@Immutable
class Shot(val key: String, val takenAt: Long, val day: Int, val video: Boolean = false, val ms: Long = 0, val fav: Boolean = false, val ratio: Float = 1f, val of: Any? = null) {
    companion object {
        /** Days of many photos in a row: the time zone is asked once a day, not once a photo. */
        fun days(zone: ZoneId = ZoneId.systemDefault()): (Long) -> Int {
            var from = 1L
            var to = 0L
            var day = 0
            return { at ->
                if (at !in from until to) {
                    val d = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
                    from = d.atStartOfDay(zone).toInstant().toEpochMilli()
                    to = d.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
                    day = d.toEpochDay().toInt()
                }
                day
            }
        }
    }
}

/** What one name stands above. */
enum class Span { DAY, MONTH, YEAR }

/** Days at the large sizes, months at five across, years at nine. */
fun spanOf(columns: Int) = if (columns > 6) Span.YEAR else if (columns > 4) Span.MONTH else Span.DAY

private fun Shot.part(s: Span) = LocalDate.ofEpochDay(day.toLong()).let { when (s) { Span.DAY -> day; Span.MONTH -> it.year * 12 + it.monthValue; Span.YEAR -> it.year } }

/** A name between the photos, and the photos below it: `from` until `to` in the order of the wall. */
class Section(val y: Float, val from: Int, val to: Int, val day: Int, val span: Span)

/** How somebody likes the wall. */
@Immutable
data class Taste(val newestLast: Boolean = true, val sections: Boolean = false, val largeFavourites: Boolean = false)

/** How large things are, in pixels. `tall` is the window, where it matters whether the photos fill it. */
@Immutable
data class Room(val width: Float, val gap: Float, val head: Float, val top: Float, val underHead: Float, val foot: Float, val bottom: Float, val wide: Int = 1, val tall: Float = 0f)

/**
 * Where every photo is, at one size of the wall. The order is the same at every size, so that a photo keeps its number.
 * @param gap from one photo to the next
 * @param start where the first row or name begins
 * @param flows every row goes on in the next, as words do in a line: beside the window are the rows above and below
 */
class Plan(val columns: Int, val shots: List<Shot>, private val x: FloatArray, private val y: FloatArray, private val w: FloatArray, private val h: FloatArray, val sections: List<Section>, val end: Float, val height: Float, val cell: Float, val gap: Float, val flows: Boolean, private val numbers: Map<String, Int>, val start: Float = 0f) {
    val size get() = shots.size
    fun numberOf(key: String): Int? = numbers[key]

    fun rect(i: Int) = Rect(x[i], y[i], x[i] + w[i], y[i] + h[i])
    fun top(i: Int) = y[i]
    fun bottom(i: Int) = y[i] + h[i]
    fun left(i: Int) = x[i]
    fun wide(i: Int) = w[i]
    fun tall(i: Int) = h[i]

    /** Numbers of the photos that may be between two lines: a large favourite puts its neighbours at most two rows out of order. */
    fun between(from: Float, to: Float): IntRange {
        if (shots.isEmpty()) return IntRange.EMPTY
        val slack = if (columns > 1) cell * 2.2f else 0f
        var a = 0
        var b = shots.size
        while (a < b) { val m = (a + b) ushr 1; if (y[m] + h[m] < from - slack) a = m + 1 else b = m }
        val first = a
        b = shots.size
        while (a < b) { val m = (a + b) ushr 1; if (y[m] <= to + slack) a = m + 1 else b = m }
        return first until a
    }
    inline fun each(from: Float, to: Float, what: (Int) -> Unit) { for (i in between(from, to)) if (bottom(i) > from && top(i) < to) what(i) }

    /** The photo at a place, or null between them and beside them. */
    fun at(px: Float, py: Float): Int? { each(py - 1, py + 1) { i -> if (px >= left(i) - 2 && px <= left(i) + wide(i) + 2) return i }; return null }

    /** The photo nearest to a place. */
    fun near(px: Float, py: Float): Int? {
        var best: Int? = null
        var least = Float.MAX_VALUE
        val reach = maxOf(cell * 2, 400f)
        var r = between(py - reach, py + reach)
        if (r.isEmpty()) r = if (shots.isEmpty()) return null else if (py <= y[0]) 0..0 else shots.lastIndex..shots.lastIndex
        for (i in r) {
            val dx = maxOf(x[i] - px, 0f, px - x[i] - w[i])
            val dy = maxOf(y[i] - py, 0f, py - y[i] - h[i])
            val d = dx * dx + dy * dy
            if (d < least) { least = d; best = i }
        }
        return best
    }

    /** The name that stands above a line, by number in `sections`. */
    fun sectionAt(line: Float): Section? {
        if (sections.isEmpty()) return null
        var a = 0
        var b = sections.size
        while (a < b) { val m = (a + b) ushr 1; if (sections[m].y <= line) a = m + 1 else b = m }
        return sections[(a - 1).coerceAtLeast(0)]
    }
    fun sectionOf(i: Int): Section? = sections.getOrNull(sections.binarySearch { if (it.to <= i) -1 else if (it.from > i) 1 else 0 })
}

/** The photos in the order of the wall. @param shots the newest first. */
fun ordered(shots: List<Shot>, taste: Taste): List<Shot> = if (taste.newestLast) shots.reversed() else shots
fun numbered(all: List<Shot>): Map<String, Int> = HashMap<String, Int>(all.size * 2).also { m -> all.forEachIndexed { i, s -> m[s.key] = i } }

/** @param all in the order of the wall. The smallest photos go on under the bar, to the very edge: seen from that far there is no last row to press. */
fun plan(all: List<Shot>, columns: Int, taste: Taste, room: Room, numbers: Map<String, Int> = numbered(all)): Plan {
    val n = all.size
    val x = FloatArray(n)
    val y = FloatArray(n)
    val w = FloatArray(n)
    val h = FloatArray(n)
    val across = if (columns == 1) 1 else columns * room.wide
    // Only large photos have a line between them; from five across on they touch.
    val gap = if (columns > 3) 0f else room.gap
    val cell = (room.width - gap * (across - 1)) / across
    val span = spanOf(columns)
    val sections = ArrayList<Section>()
    var line = room.top + if (taste.sections) room.underHead else 0f

    val parts = ArrayList<IntRange>()
    if (!taste.sections) { if (n > 0) parts += 0 until n } else {
        var from = 0
        var was = 0
        for (i in 0 until n) { val p = all[i].part(span); if (i > 0 && p != was) { parts += from until i; from = i }; was = p }
        if (n > 0) parts += from until n
    }
    for (part in parts) {
        if (taste.sections) { sections += Section(line, part.first, part.last + 1, all[part.first].day, span); line += room.head }
        if (columns == 1) {
            for (i in part) {
                w[i] = room.width
                h[i] = (room.width / all[i].ratio.coerceIn(0.2f, 5f)).coerceAtMost(room.width * 1.34f)
                y[i] = line
                line += h[i] + gap
            }
            continue
        }
        val large = taste.largeFavourites && columns in 3..6 && part.any { !all[it].fav }
        val count = part.last - part.first + 1
        var rows: Int
        if (!large) {
            // With the newest last, the empty places are at the old end, so that the newest row is full.
            val skip = if (taste.newestLast && !taste.sections) (across - count % across) % across else 0
            for (i in part) { val k = i - part.first + skip; x[i] = (k % across) * (cell + gap); y[i] = line + (k / across) * (cell + gap); w[i] = cell; h[i] = cell }
            rows = (count + skip + across - 1) / across
        } else {
            rows = 0
            val tries = if (taste.newestLast && !taste.sections) 0 until across else 0..0
            for (skip in tries) {
                val used = BitSet()
                used.set(0, skip)
                var from = skip
                rows = 0
                for (i in part) {
                    var size = if (all[i].fav) 2 else 1
                    fun free(at: Int, s: Int): Boolean { val c = at % across; if (c + s > across) return false; for (a in 0 until s) for (b in 0 until s) if (used[at + a * across + b]) return false; return true }
                    fun find(s: Int): Int { var q = from; while (!free(q, s)) q++; return q }
                    var at = find(size)
                    if (size == 2) {
                        // Only where the photos after it can close the holes beside it.
                        val until = (at / across + 2) * across
                        if (until - from - used.get(from, until).cardinality() - 4 > part.last - i) { size = 1; at = find(1) }
                    }
                    for (a in 0 until size) used.set(at + a * across, at + a * across + size)
                    from = used.nextClearBit(from)
                    x[i] = (at % across) * (cell + gap)
                    y[i] = line + (at / across) * (cell + gap)
                    w[i] = size * cell + (size - 1) * gap
                    h[i] = w[i]
                    rows = maxOf(rows, at / across + size)
                }
                if (from >= rows * across) break
            }
        }
        line += rows * (cell + gap) + if (taste.sections) room.head * 0.13f else 0f
    }
    // With the newest last the oldest go on to the very top, under what floats there. Too few to fill the window begin below it: there is nothing to scroll them out with.
    val up = if (taste.newestLast && !taste.sections && room.tall > 0f && line - room.top > room.tall) room.top else 0f
    if (up > 0f) { for (i in 0 until n) y[i] -= up; line -= up }
    return Plan(columns, all, x, y, w, h, sections, line, if (columns > 6) line else line + room.foot + room.bottom, cell, gap, columns > 1 && !taste.sections, numbers, room.top - up)
}

/** The sizes of the wall, the largest photos first. */
val SIZES = listOf(1, 3, 5, 9, 15)

/** The same photos at every size, made at once and away from the screen: a pinch needs the next one immediately. */
class Plans(val shots: List<Shot>, val taste: Taste, val room: Room, sizes: List<Int> = SIZES) {
    private val all = ordered(shots, taste).let { o -> numbered(o).let { n -> sizes.map { plan(o, it, taste, room, n) } } }
    operator fun get(i: Int) = all[i]
    val count get() = all.size
    /** The smallest size in which the photos still fill the window: there is no going past it. Three across one can always go to. */
    fun furthest(window: Float): Int {
        var n = all.indexOfLast { it.columns <= 3 }.coerceAtLeast(0)
        while (n < all.lastIndex && all[n + 1].end - all[n + 1].start > window) n++
        return n
    }
}
