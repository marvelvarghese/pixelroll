package app.pixelroll.engine

/** How it stands with everything, for one line and one colour. */
enum class Tone { GOOD, WAITING, BAD, UNKNOWN }

data class Standing(val tone: Tone, val what: What, val count: Int = 0) {
    enum class What { NOT_CHECKED, LOST, LAST_COPY, MISSING, NO_STORAGE, STORAGE_NEEDS_YOU, ON_ITS_WAY, NO_PHOTOS, ONE_COPY, ALL_SAFE }
}

object Safety {
    /**
     * Safe is a photo that PixelRoll lists with as many proven copies as its
     * library wants. Sent is not safe, and neither is what could not be counted.
     */
    fun isSafe(a: Asset?): Boolean = a != null && a.replicaState == "ok" && a.copies.verified >= maxOf(1, a.copies.wanted) && a.trashedAt == null

    /** What leads, most pressing first; the order of the console's home (redesign design §5.3). */
    fun standing(health: Health?, connections: List<Connection>?, photos: Int, onlyHere: Int): Standing {
        val live = connections?.filter { it.state == "active" || it.state == "paused" }
        if (live != null && live.isEmpty()) return Standing(Tone.WAITING, Standing.What.NO_STORAGE, onlyHere)
        val r = health?.replicas ?: return Standing(Tone.UNKNOWN, Standing.What.NOT_CHECKED)
        if (r.lost > 0) return Standing(Tone.BAD, Standing.What.LOST, r.lost)
        if (r.lastCopy > 0) return Standing(Tone.BAD, Standing.What.LAST_COPY, r.lastCopy)
        if (live == null) return Standing(Tone.UNKNOWN, Standing.What.NOT_CHECKED)
        if (live.any { it.breakerReason == "auth" }) return Standing(Tone.WAITING, Standing.What.STORAGE_NEEDS_YOU)
        if (r.underReplicated > 0) return Standing(Tone.WAITING, Standing.What.MISSING, r.underReplicated)
        if (onlyHere > 0) return Standing(Tone.WAITING, Standing.What.ON_ITS_WAY, onlyHere)
        if (photos == 0) return Standing(Tone.WAITING, Standing.What.NO_PHOTOS)
        if (live.none { it.role == "backup" }) return Standing(Tone.WAITING, Standing.What.ONE_COPY, photos)
        return Standing(Tone.GOOD, Standing.What.ALL_SAFE, photos)
    }
}
