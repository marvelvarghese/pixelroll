package app.pixelroll.android.ui

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import app.pixelroll.android.data.Tile

/** The wall laid out in rows, each found at once by its number: a day's name, or up to `columns` photos. */
class Rows(val tiles: List<Tile>, val columns: Int, zone: ZoneId = ZoneId.systemDefault()) {
    /** For each row, its first tile; for a day's name, the same number less one, below zero. */
    private val first: IntArray
    val size: Int
    /** The rows where a month begins, and which: for the scrubber. */
    val months: List<Pair<Int, Long>>

    init {
        var a = IntArray(tiles.size / columns + 64)
        var n = 0
        fun add(v: Int) { if (n == a.size) a = a.copyOf(n * 2); a[n++] = v }
        val starts = ArrayList<Pair<Int, Long>>()
        // A day's borders are worked out once for each day, not for each photo.
        var from = Long.MAX_VALUE
        var until = Long.MIN_VALUE
        var month = -1
        var i = 0
        while (i < tiles.size) {
            val t = tiles[i].takenAt
            if (t !in from..<until) {
                val day = Instant.ofEpochMilli(t).atZone(zone).toLocalDate()
                from = day.atStartOfDay(zone).toInstant().toEpochMilli()
                until = day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
                val m = day.year * 12 + day.monthValue
                if (m != month) { month = m; starts += n to t }
                add(-i - 1)
            }
            var k = i
            while (k < tiles.size && k - i < columns && tiles[k].takenAt in from..<until) k++
            add(i)
            i = k
        }
        first = a.copyOf(n)
        size = n
        months = starts
    }

    fun isDay(row: Int) = first[row] < 0
    fun start(row: Int) = if (first[row] < 0) -first[row] - 1 else first[row]
    fun end(row: Int) = if (row + 1 < size) start(row + 1) else tiles.size
    fun day(row: Int, zone: ZoneId = ZoneId.systemDefault()): LocalDate = Instant.ofEpochMilli(tiles[start(row)].takenAt).atZone(zone).toLocalDate()
    /** The places of a day's photos, from the row with its name. */
    fun ofDay(row: Int): IntRange {
        var next = row + 1
        while (next < size && !isDay(next)) next++
        return start(row) until (if (next < size) start(next) else tiles.size)
    }
    fun rowOf(tile: Int): Int {
        var lo = 0
        var hi = size - 1
        while (lo < hi) { val mid = (lo + hi + 1) / 2; if (start(mid) <= tile) lo = mid else hi = mid - 1 }
        return lo
    }
}
