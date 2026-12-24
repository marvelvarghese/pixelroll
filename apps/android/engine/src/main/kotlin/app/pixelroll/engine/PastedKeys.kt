package app.pixelroll.engine

/**
 * Sorts what a person copied from Cloudflare's page for a new R2 key: all of it at
 * once, or a value at a time. The endpoint holds the account's id, so nobody has
 * to look for that. Nothing here is kept or logged.
 */
data class R2Keys(val accountId: String? = null, val accessKeyId: String? = null, val secret: String? = null, val jurisdiction: String? = null) {
    val complete: Boolean get() = accountId != null && accessKeyId != null && secret != null
    val endpoint: String? get() = accountId?.let { "https://$it.${jurisdiction?.let { j -> "$j." } ?: ""}r2.cloudflarestorage.com" }

    operator fun plus(text: String): R2Keys {
        val where = ENDPOINT.find(text)
        val rest = text.replace(ENDPOINT, " ")
        val secret = SECRET.find(rest)?.value?.lowercase()
        val key = KEY.find(rest)?.value?.lowercase()
        return R2Keys(
            accountId = where?.groupValues?.get(1)?.lowercase() ?: accountId,
            // The account's id looks the same as a key's: 32 hex digits.
            accessKeyId = key?.takeIf { it != (where?.groupValues?.get(1)?.lowercase() ?: accountId) } ?: accessKeyId,
            secret = secret ?: this.secret,
            jurisdiction = if (where != null) where.groupValues[2].lowercase().ifEmpty { null } else jurisdiction,
        )
    }

    fun credentials(bucket: String): Map<String, String> {
        check(complete)
        return mapOf("endpoint" to endpoint!!, "bucket" to bucket, "region" to "auto", "accessKeyId" to accessKeyId!!, "secretAccessKey" to secret!!)
    }

    override fun toString() = "R2Keys(account=${accountId != null}, key=${accessKeyId != null}, secret=${secret != null})"

    companion object {
        private val I = RegexOption.IGNORE_CASE
        private val ENDPOINT = Regex("(?:https?://)?([0-9a-f]{32})\\.(?:(eu|fedramp)\\.)?r2\\.cloudflarestorage\\.com\\S*", I)
        private val SECRET = Regex("(?<![0-9a-z])[0-9a-f]{64}(?![0-9a-z])", I)
        private val KEY = Regex("(?<![0-9a-z])[0-9a-f]{32}(?![0-9a-z])", I)
        /** What Cloudflare allows as a bucket's name. */
        fun bucketName(s: String) = Regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$").matches(s)
    }
}
