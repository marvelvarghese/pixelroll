package app.pixelroll.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PastedKeysTest {
    private val account = "0123456789abcdef0123456789abcdef"
    private val key = "aaaaaaaabbbbbbbbccccccccdddddddd"
    private val secret = "5".repeat(60) + "beef"

    @Test fun `the whole page at once`() {
        val k = R2Keys() + "Token value\nabcDEF_123-not-this\nAccess Key ID\n$key\nSecret Access Key\n$secret\nUse jurisdiction-specific endpoints for S3 clients:\nhttps://$account.r2.cloudflarestorage.com\n"
        assertTrue(k.complete)
        assertEquals(mapOf("endpoint" to "https://$account.r2.cloudflarestorage.com", "bucket" to "my-photos", "region" to "auto", "accessKeyId" to key, "secretAccessKey" to secret), k.credentials("my-photos"))
    }

    @Test fun `one by one, in any order`() {
        var k = R2Keys() + secret
        assertNull(k.accessKeyId)
        k += " $key\n"
        assertFalse(k.complete)
        k += "https://$account.eu.r2.cloudflarestorage.com/my-photos"
        assertEquals("https://$account.eu.r2.cloudflarestorage.com", k.endpoint)
        assertTrue(k.complete)
    }

    @Test fun `the account's id is not taken for the key`() {
        val k = R2Keys() + "https://$account.r2.cloudflarestorage.com" + account
        assertNull(k.accessKeyId)
    }

    @Test fun `other words change nothing, and it does not print itself`() {
        val k = R2Keys() + key + "hello"
        assertEquals(key, k.accessKeyId)
        assertFalse((k + secret).toString().contains(secret))
    }

    @Test fun `bucket names`() {
        assertTrue(R2Keys.bucketName("my-photos-7k2m"))
        for (bad in listOf("a", "My", "-a-", "a_b", "")) assertFalse(bad, R2Keys.bucketName(bad))
    }
}
