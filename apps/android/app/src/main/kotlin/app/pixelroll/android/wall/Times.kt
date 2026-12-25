package app.pixelroll.android.wall

import java.time.LocalDate

/** How much of the time one sees at once. */
enum class Reach { YEARS, MONTHS, ALL }

/** A year or a month: which it is, a day of it, how many photos, and a few that stand for them. */
class Stretch(val key: Int, val day: Int, val count: Int, val covers: List<Shot>)

/** @param all in the order of the wall, which goes by their time. */
fun stretches(all: List<Shot>, reach: Reach, covers: Int): List<Stretch> {
    if (reach == Reach.ALL) return emptyList()
    val out = ArrayList<Stretch>()
    var from = 0
    var was = 0
    var day = Int.MIN_VALUE
    fun end(to: Int) { if (to > from) { val c = standFor(all.subList(from, to), covers); out += Stretch(was, c.first().day, to - from, c) } }
    for ((i, s) in all.withIndex()) {
        // Photos of one day are of one month.
        if (s.day == day) continue
        day = s.day
        val k = keyOf(s.day, reach)
        if (i > 0 && k != was) { end(i); from = i }
        was = k
    }
    end(all.size)
    return out
}
fun keyOf(day: Int, reach: Reach): Int = LocalDate.ofEpochDay(day.toLong()).let { if (reach == Reach.YEARS) it.year * 100 else it.year * 100 + it.monthValue }

/** What somebody loves comes first. The rest is spread over the time, and a video stands for it only where there is nothing else. */
private fun standFor(some: List<Shot>, most: Int): List<Shot> {
    fun spread(a: List<Shot>, n: Int) = if (a.size <= n) a else List(n) { a[(it * 2 + 1) * a.size / (n * 2)] }
    val out = ArrayList(spread(some.filter { it.fav && !it.video }, most))
    if (out.size < most) out += spread(some.filter { !it.fav && !it.video }, most - out.size)
    if (out.size < most) out += spread(some.filter { it.video }, most - out.size)
    return out
}
