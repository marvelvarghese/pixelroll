package app.pixelroll.engine

/** How a run of the backup ended. */
enum class End {
    /** Everything was tried that could be. */
    DONE,
    /** The network, the server or the storage is not there, or another run is under way. */
    WAIT,
    SIGNED_OUT,
    NO_ACCESS,
    /** The backup is off. */
    OFF,
}

/** What makes the app go on without anybody opening it. */
sealed interface Wake {
    /** The same run again in a while, once there is a network. */
    data object Retry : Wake
    /** At a time, once there is a network. */
    data class At(val time: Long) : Wake
    /** When the phone is charged and has a network. */
    data object Charger : Wake
    /** Only somebody can help. They are told, and what they do starts a run. */
    data object Person : Wake
}

/** A file that is not in the library yet. */
data class Unsent(val size: Long, val nextTry: Long)

/**
 * What has to be arranged when a run ends. As long as a file waits, this is not
 * empty: a file that nothing will ever come back to is a photo somebody believes
 * is safe (WakesTest goes through every way to wait).
 *
 * @param waitsForCharger files larger than this wait for the charger; null when none do, or it is there.
 */
fun wakes(end: End, unsent: List<Unsent>, waitsForCharger: Long?, now: Long): Set<Wake> = when (end) {
    End.OFF -> emptySet()
    End.SIGNED_OUT, End.NO_ACCESS -> setOf(Wake.Person)
    // The next run looks at all of them again.
    End.WAIT -> setOf(Wake.Retry)
    End.DONE -> buildSet {
        val (due, later) = unsent.partition { it.nextTry <= now }
        val (charger, left) = due.partition { waitsForCharger != null && it.size > waitsForCharger }
        if (charger.isNotEmpty()) add(Wake.Charger)
        // Taken or due while the run was ending.
        (later.map { it.nextTry } + left.map { now + SOON }).minOrNull()?.let { add(Wake.At(it)) }
    }
}

private const val SOON = 30_000L
