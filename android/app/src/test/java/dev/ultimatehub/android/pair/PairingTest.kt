package dev.ultimatehub.android.pair

import dev.ultimatehub.android.Fixtures
import dev.ultimatehub.android.host.HostClient
import dev.ultimatehub.android.host.HostRecord
import dev.ultimatehub.android.host.PairRequest
import dev.ultimatehub.android.host.wire
import java.net.Proxy
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class PairingTest {
    private val server = MockWebServer()
    private lateinit var client: HostClient
    private val code = PairingCode("mac-a.tail1234.ts.net", 4780, "7KQ2M4XN9B3VZRT6YCPWD8HJKF", "K7M2QX9TBR")
    private val keys = "SESSIONKEY" to "ALERTSKEY"

    @Before
    fun start() {
        server.start()
        client = HostClient(OkHttpClient.Builder().proxy(Proxy.NO_PROXY).build(), server.url("/"))
    }

    @After
    fun stop() {
        server.close()
    }

    private fun json(body: String) = MockResponse.Builder().addHeader("Content-Type", "application/json").body(body).build()

    private fun run(code: PairingCode = this.code) = runBlocking { pair(client, code, "Pixel Fold", keys, onAccepted = {}, pollMs = 1) }

    @Test
    fun pollsUntilTheOwnerApprovesAndStoresTheHost() {
        server.enqueue(json(Fixtures.read("pair-accepted.json")))
        server.enqueue(json(Fixtures.read("pair-pending.json")))
        server.enqueue(json(Fixtures.read("pair-pending.json")))
        server.enqueue(json(Fixtures.read("pair-approved.json")))

        assertEquals(
            HostRecord("7KQ2M4XN9B3VZRT6YCPWD8HJKF", "mac-a.tail1234.ts.net", 4780, "R2D6NQX8ZKMW4TBV3CYPJ9HKFG", "mac-a"),
            run(),
        )
        val request = server.takeRequest()
        assertEquals("/v1/pair", request.url.encodedPath)
        assertEquals(
            PairRequest("K7M2QX9TBR", "Pixel Fold", "SESSIONKEY", "ALERTSKEY"),
            wire.decodeFromString(PairRequest.serializer(), request.body!!.utf8()),
        )
        assertEquals("/v1/pair/V8CQ3MN2ZKXW7RTB4YPJD6HKFG", server.takeRequest().url.encodedPath)
        assertEquals(4, server.requestCount)
    }

    @Test
    fun aDifferentHostIdStopsPairing() {
        server.enqueue(json(Fixtures.read("pair-accepted.json")))
        assertThrows(PairingFailed::class.java) { run(code.copy(hostId = "AAAAAAAAAAAAAAAAAAAAAAAAAA")) }
        assertEquals("no poll after a mismatch", 1, server.requestCount)
    }

    @Test
    fun aDenialStopsPairing() {
        server.enqueue(json(Fixtures.read("pair-accepted.json")))
        server.enqueue(json("""{"state":"denied"}"""))
        assertThrows(PairingFailed::class.java) { run() }
    }

    @Test
    fun anExpiredPairingStopsPairing() {
        server.enqueue(json(Fixtures.read("pair-accepted.json")))
        server.enqueue(json("""{"state":"expired"}"""))
        assertThrows(PairingFailed::class.java) { run() }
    }
}
