package app.pixelroll.engine

/** Why a photo stays on the phone. */
enum class Stays {
    /** Its library or a storage did not answer, or could not say. */
    UNKNOWN,
    /** Fewer good copies than its rules ask for. */
    COPIES,
    /** The file on the phone is not the one that was sent. */
    CHANGED,
    /** It is not in the library this phone is signed in to, or in the trash there. */
    NOT_THERE,
    /** Android hides the place in it from this app, so nobody can say whether it was sent whole. */
    PLACE,
}

/**
 * Whether the file on the phone may go: null, or why it stays. Every "I do not
 * know" is a reason to stay, a word nobody has heard of included.
 *
 * @param sum its checksum, worked out from the file a moment ago
 * @param proof what the server found out about the photo that was made from it
 */
fun stays(sum: String, size: Long, library: String, proof: Proof?): Stays? = when {
    proof == null -> Stays.NOT_THERE
    !proof.proven -> when (proof.why) { "copies_missing" -> Stays.COPIES; "trashed" -> Stays.NOT_THERE; else -> Stays.UNKNOWN }
    proof.libraryId != library -> Stays.NOT_THERE
    proof.checksum == null || proof.sizeBytes == null -> Stays.UNKNOWN
    !proof.checksum.equals(sum, ignoreCase = true) || proof.sizeBytes != size -> Stays.CHANGED
    else -> null
}
