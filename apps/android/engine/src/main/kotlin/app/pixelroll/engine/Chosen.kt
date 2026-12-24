package app.pixelroll.engine

/**
 * Photos somebody picks, by their place in the wall. A finger that is held and
 * then drawn over the wall takes everything between where it began and where it
 * is, and gives back what it leaves again; what was picked before stays.
 */
class Chosen private constructor(val keys: Set<String>, private val before: Set<String>, private val from: Int, private val takes: Boolean) {
    constructor(keys: Set<String> = emptySet()) : this(keys, keys, -1, true)

    val size get() = keys.size
    operator fun contains(key: String) = key in keys

    fun toggle(key: String) = Chosen(if (key in keys) keys - key else keys + key)

    /** Held on a photo that is picked already, the finger puts back. */
    fun hold(at: Int, key: (Int) -> String): Chosen {
        val takes = key(at) !in keys
        return Chosen(if (takes) keys + key(at) else keys - key(at), keys, at, takes)
    }
    fun drag(to: Int, key: (Int) -> String): Chosen {
        if (from < 0) return this
        val over = (minOf(from, to)..maxOf(from, to)).mapTo(HashSet()) { key(it) }
        return Chosen(if (takes) before + over else before - over, before, from, takes)
    }

    /** After the list changed: what is gone from it is not picked any more, and what goes by another name now still is. */
    fun within(all: Set<String>, now: (String) -> String? = { null }): Chosen {
        if (all.containsAll(keys)) return this
        fun Set<String>.here() = mapNotNullTo(HashSet()) { k -> if (k in all) k else now(k)?.takeIf { it in all } }
        return Chosen(keys.here(), before.here(), from, takes)
    }
}
