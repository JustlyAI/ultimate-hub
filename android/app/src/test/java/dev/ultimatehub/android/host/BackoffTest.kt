package dev.ultimatehub.android.host

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackoffTest {
    private val randoms = listOf(0.0, 0.25, 0.5, 0.999999)

    @Test
    fun staysBetweenHalfASecondAndThirtySeconds() {
        for (attempt in 0..100) for (random in randoms) {
            val wait = backoff(attempt, random)
            assertTrue("attempt $attempt waits $wait", wait in 500..30_000)
        }
    }

    @Test
    fun doublesUntilTheCap() {
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L), (0..6).map { backoff(it, 1.0) })
        assertEquals(15_000L, backoff(50, 0.0))
    }

    @Test
    fun jitterSpreadsRetries() {
        assertTrue(backoff(3, 0.0) < backoff(3, 0.999999))
    }
}
