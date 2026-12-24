package app.pixelroll.engine

import app.pixelroll.engine.Standing.What
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SafetyTest {
    private fun asset(state: String, verified: Int, wanted: Int, trashed: String? = null) =
        Asset("a", "l", "u", "image", "image/jpeg", 1, takenAt = "x", trashedAt = trashed, replicaState = state, copies = Copies(verified, wanted))
    private fun con(role: String, reason: String? = null, state: String = "active") = Connection("c", "s3", "R2", role = role, state = state, breakerReason = reason)
    private val both = listOf(con("primary"), con("backup"))
    private fun health(under: Int = 0, last: Int = 0, lost: Int = 0) = Health("ok", Replicas(under, last, lost))

    @Test fun `only proven copies make a photo safe`() {
        assertTrue(Safety.isSafe(asset("ok", 2, 2)))
        assertFalse(Safety.isSafe(null))
        assertFalse(Safety.isSafe(asset("under", 1, 2)))
        assertFalse(Safety.isSafe(asset("ok", 1, 2)))
        assertFalse(Safety.isSafe(asset("ok", 0, 0)))
        assertFalse(Safety.isSafe(asset("ok", 2, 2, "2026-01-01")))
    }

    @Test fun `what leads`() {
        fun lead(h: Health?, c: List<Connection>?, photos: Int = 5, here: Int = 0) = Safety.standing(h, c, photos, here).what
        assertEquals(What.NO_STORAGE, lead(null, emptyList()))
        assertEquals(What.NOT_CHECKED, lead(null, both))
        assertEquals(What.NOT_CHECKED, lead(Health("degraded"), both))
        assertEquals(What.NOT_CHECKED, lead(health(), null))
        assertEquals(What.LOST, lead(health(9, 8, 1), both, here = 3))
        assertEquals(What.LAST_COPY, lead(health(9, 1), null))
        assertEquals(What.STORAGE_NEEDS_YOU, lead(health(), listOf(con("primary", "auth"))))
        assertEquals(What.MISSING, lead(health(2), both, here = 3))
        assertEquals(What.ON_ITS_WAY, lead(health(), both, here = 3))
        assertEquals(What.NO_PHOTOS, lead(health(), both, photos = 0))
        assertEquals(What.ONE_COPY, lead(health(), listOf(con("primary"), con("backup", state = "removed"))))
        assertEquals(What.ALL_SAFE, lead(health(), both))
    }
}
