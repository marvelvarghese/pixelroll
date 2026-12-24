package app.pixelroll.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DetailsTest {
    @Test fun `a camera is named once`() {
        assertEquals("FUJIFILM X-T5", Details(make = "FUJIFILM", model = "X-T5").camera)
        assertEquals("Canon EOS R5", Details(make = "Canon Inc.", model = "Canon EOS R5").camera)
        assertEquals("Google", Details(make = "Google").camera)
        assertNull(Details().camera)
    }
    @Test fun `only what is known of the exposure is said`() {
        assertEquals("f/2, 1/250 s, ISO 200, 35.5 mm", Details(fNumber = 2.0, exposureTime = "1/250", iso = 200.0, focalLength = 35.5).exposure)
        assertEquals("ISO 80", Details(iso = 80.0).exposure)
        assertNull(Details().exposure)
    }
}
