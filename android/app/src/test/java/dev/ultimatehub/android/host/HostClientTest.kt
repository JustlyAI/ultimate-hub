package dev.ultimatehub.android.host

import dev.ultimatehub.android.Fixtures
import java.io.IOException
import java.net.Proxy
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

private const val HOST_ID = "7KQ2M4XN9B3VZRT6YCPWD8HJKF"
private const val DEVICE_ID = "R2D6NQX8ZKMW4TBV3CYPJ9HKFG"
private const val NONCE = "q3vZ1x8kM2nB7cR4tY6wP0sL9dF5gH3jK1aQ8eU2iO4="

class HostClientTest {
    private val server = MockWebServer()
    private val http = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).build()
    private lateinit var client: HostClient

    private val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    private val signer: Signer = { _, bytes ->
        Signature.getInstance("SHA256withECDSA").run {
            initSign(keys.private)
            update(bytes)
            sign()
        }
    }
    private val record = HostRecord(HOST_ID, "mac-a.tail1234.ts.net", 4780, DEVICE_ID, "mac-a")

    // The fixture token's expiry is in the past, so the tests run on a clock that starts at zero.
    private fun sessions(purpose: Purpose = Purpose.Session) = Sessions(client, record, purpose, signer, now = { 0 })

    @Before
    fun start() {
        server.start()
        client = HostClient(http, server.url("/"))
    }

    @After
    fun stop() {
        server.close()
    }

    private fun json(body: String, code: Int = 200) =
        MockResponse.Builder().code(code).addHeader("Content-Type", "application/json").body(body).build()

    private fun error(code: ErrorCode, http: Int) =
        json("""{"error":{"code":${wire.encodeToString(ErrorCode.serializer(), code)},"message":"m"}}""", http)

    private fun events(vararg events: Pair<String, String>) = MockResponse.Builder()
        .addHeader("Content-Type", "text/event-stream")
        .body(
            events.joinToString("") { (type, data) ->
                ": heartbeat\n\nevent: $type\n" + data.lines().joinToString("") { "data: $it\n" } + "\n"
            },
        )
        .build()

    private fun enqueueSession() {
        server.enqueue(json("""{"nonce":"$NONCE","expiresAt":60000}"""))
        server.enqueue(json(Fixtures.read("session.json")))
    }

    private fun RecordedRequest.text() = body?.utf8().orEmpty()

    private val snapshotA = Fixtures.read("snapshot.json")
    private val snapshotB = wire.decodeFromString(Snapshot.serializer(), snapshotA).let {
        wire.encodeToString(Snapshot.serializer(), it.copy(revision = 43, projects = it.projects.take(1)))
    }

    @Test
    fun sessionFlowSignsTheChallengeAndSendsTheBearerToken() = runBlocking {
        enqueueSession()
        server.enqueue(json(snapshotA))
        val sessions = sessions()

        val snapshot = sessions.authorized { client.snapshot(it) }
        assertEquals(HOST_ID, snapshot.hostId)

        val challenge = server.takeRequest()
        assertEquals("/v1/auth/challenge", challenge.url.encodedPath)
        assertEquals(ChallengeRequest(DEVICE_ID), wire.decodeFromString(ChallengeRequest.serializer(), challenge.text()))

        val sessionRequest = server.takeRequest()
        assertEquals("/v1/auth/session", sessionRequest.url.encodedPath)
        val sent = wire.decodeFromString(SessionRequest.serializer(), sessionRequest.text())
        assertEquals(Purpose.Session, sent.purpose)
        assertEquals(NONCE, sent.nonce)
        val verifier = Signature.getInstance("SHA256withECDSA").apply {
            initVerify(keys.public)
            update(signedText(Purpose.Session, HOST_ID, DEVICE_ID, NONCE))
        }
        assertTrue("signature verifies over the contract text", verifier.verify(Base64.getDecoder().decode(sent.signature)))

        val get = server.takeRequest()
        assertEquals("/v1/snapshot", get.url.encodedPath)
        assertEquals("Bearer uhs_3Xk9mQ2vZ7bR4tY8wP1sL6dF0gH5jK2a", get.headers["Authorization"])

        server.enqueue(json(snapshotA))
        sessions.authorized { client.snapshot(it) }
        assertEquals("a live token is reused", 4, server.requestCount)
    }

    @Test
    fun anUnauthenticatedAnswerGetsANewSessionOnce() = runBlocking {
        enqueueSession()
        server.enqueue(error(ErrorCode.Unauthenticated, 401))
        enqueueSession()
        server.enqueue(json(snapshotA))

        val snapshot = sessions().authorized { client.snapshot(it) }
        assertEquals(42L, snapshot.revision)
        assertEquals(6, server.requestCount)
    }

    @Test
    fun everyErrorCodeMapsToATypedError() {
        val statuses = mapOf(
            ErrorCode.Invalid to 400,
            ErrorCode.Unauthenticated to 401,
            ErrorCode.Denied to 403,
            ErrorCode.NotFound to 404,
            ErrorCode.Stale to 409,
            ErrorCode.Conflict to 409,
            ErrorCode.Expired to 410,
            ErrorCode.Unsupported to 501,
            ErrorCode.Unreachable to 502,
            ErrorCode.Uncertain to 504,
        )
        assertEquals(ErrorCode.entries.toSet(), statuses.keys)
        statuses.forEach { (code, status) ->
            server.enqueue(error(code, status))
            val e = assertThrows(HostError::class.java) { runBlocking { client.snapshot("t") } }
            assertEquals(code, e.code)
            assertEquals(status, e.http)
        }
    }

    @Test
    fun anErrorWithoutTheContractBodyHasNoCode() {
        server.enqueue(MockResponse.Builder().code(502).body("Bad gateway").build())
        val e = assertThrows(HostError::class.java) { runBlocking { client.snapshot("t") } }
        assertNull(e.code)
        assertEquals(502, e.http)
    }

    @Test
    fun aWrongAnswerShapeIsAnIoErrorNotAHostError() {
        server.enqueue(json("""{"protocol":1}"""))
        val e = assertThrows(IOException::class.java) { runBlocking { client.snapshot("t") } }
        assertTrue(e !is HostError)
    }

    @Test
    fun pageSessionPostsTheGenerationAndTarget() = runBlocking {
        server.enqueue(json(Fixtures.read("page-session.json")))
        val target = PageTarget.Question(12, 340)
        val session = client.pageSession("t", "M3ZQ8RTW2XKN6BVC4JYPD9HKFG", PageRequest("g-41-1766240000", target))
        assertEquals("https://mac-a.tail1234.ts.net:4781", session.origin)
        val request = server.takeRequest()
        assertEquals("/v1/projects/M3ZQ8RTW2XKN6BVC4JYPD9HKFG/session", request.url.encodedPath)
        assertEquals(
            wire.parseToJsonElement(Fixtures.read("page-request.json")),
            wire.parseToJsonElement(request.text()),
        )
    }

    /** Runs [follow] in the background and sends each state it reaches to [states]. */
    private fun CoroutineScope.following(states: Channel<HostView>, wait: Long = 10): Job {
        var view = HostView(record)
        return launch(Dispatchers.IO) {
            follow(client, sessions(), HOST_ID, { change -> view = change(view).also { states.trySend(it) } }, now = { 1_000 }, wait = { wait })
        }
    }

    @Test
    fun followReplacesTheInventoryOnEachSnapshotAndRenewsAnEndedStreamWithoutGoingOffline() = runBlocking {
        enqueueSession()
        server.enqueue(events("snapshot" to snapshotA))
        server.enqueue(events("snapshot" to snapshotB))
        val states = Channel<HostView>(Channel.UNLIMITED)
        val job = following(states)
        withTimeout(10_000) {
            val first = states.receive()
            assertEquals(Link.Online, first.link)
            assertEquals(3, first.snapshot!!.projects.size)

            val second = states.receive()
            assertEquals("the Host ended the stream, it did not fail", Link.Online, second.link)
            assertEquals(43L, second.snapshot!!.revision)
            assertEquals("a snapshot replaces, never merges", 1, second.snapshot.projects.size)
        }
        job.cancel()
        val streams = (1..server.requestCount).map { server.takeRequest() }.filter { it.url.encodedPath == "/v1/events" }
        assertTrue(streams.size >= 2)
        assertTrue(streams.all { it.headers["Authorization"] == "Bearer uhs_3Xk9mQ2vZ7bR4tY8wP1sL6dF0gH5jK2a" })
    }

    @Test
    fun aFailedReconnectMarksTheHostOfflineAndKeepsItsLastInventory() = runBlocking {
        enqueueSession()
        server.enqueue(events("snapshot" to snapshotA))
        server.enqueue(MockResponse.Builder().code(502).body("Bad gateway").build())
        server.enqueue(events("snapshot" to snapshotB))
        val states = Channel<HostView>(Channel.UNLIMITED)
        val job = following(states)
        withTimeout(10_000) {
            assertEquals(Link.Online, states.receive().link)

            val down = states.receive()
            assertEquals(Link.Offline, down.link)
            assertEquals("last contact is kept", 1_000L, down.lastContactAt)
            assertEquals("the last inventory stays", 3, down.snapshot!!.projects.size)

            val back = states.receive()
            assertEquals(Link.Online, back.link)
            assertEquals(43L, back.snapshot!!.revision)
        }
        job.cancel()
    }

    @Test
    fun followPassesNeedsUnlockToTheCaller() {
        server.enqueue(json("""{"nonce":"$NONCE","expiresAt":60000}"""))
        assertThrows(NeedsUnlock::class.java) {
            runBlocking {
                var view = HostView(record)
                val sessions = Sessions(client, record, Purpose.Session, { _, _ -> throw NeedsUnlock() }, now = { 0 })
                withTimeout(10_000) { follow(client, sessions, HOST_ID, { change -> view = change(view) }, wait = { 10 }) }
            }
        }
    }

    @Test
    fun followGetsANewSessionWhenTheStreamSaysUnauthenticated() = runBlocking {
        enqueueSession()
        server.enqueue(error(ErrorCode.Unauthenticated, 401))
        enqueueSession()
        server.enqueue(events("snapshot" to snapshotA))
        val states = Channel<HostView>(Channel.UNLIMITED)
        val job = following(states)
        withTimeout(10_000) {
            while (states.receive().link != Link.Online) continue
        }
        job.cancel()
        assertEquals(
            listOf("/v1/auth/challenge", "/v1/auth/session", "/v1/events", "/v1/auth/challenge", "/v1/auth/session", "/v1/events"),
            (1..6).map { server.takeRequest().url.encodedPath },
        )
    }

    @Test
    fun followStopsWhenTheHostDeniesTheDevice() = runBlocking {
        enqueueSession()
        server.enqueue(error(ErrorCode.Denied, 403))
        var view = HostView(record, link = Link.Online)
        withTimeout(10_000) {
            follow(client, sessions(), HOST_ID, { change -> view = change(view) }, wait = { 10 })
        }
        assertEquals(Link.Denied, view.link)
    }

    @Test
    fun followRejectsASnapshotFromAnotherHost() = runBlocking {
        enqueueSession()
        server.enqueue(events("snapshot" to snapshotA.replace(HOST_ID, "OTHERHOST0000000000000000A")))
        val states = Channel<HostView>(Channel.UNLIMITED)
        val job = following(states, wait = 10_000)
        val state = withTimeout(10_000) { states.receive() }
        job.cancel()
        assertEquals(Link.Offline, state.link)
        assertNull(state.snapshot)
    }

    @Test
    fun alertsStreamCarriesAlertAndResolvedEvents() = runBlocking {
        val alert = Fixtures.read("alert.json")
        server.enqueue(events("alert" to alert, "resolved" to alert))
        val received = withTimeout(10_000) { client.alerts("t").toList() }
        assertEquals(listOf("alert", "resolved"), received.map { it.type })
        assertEquals("a_5QZ8M2XK7RWT3CVYPJD6HKFGN4", wire.decodeFromString(Alert.serializer(), received[0].data).id)
        assertEquals("/v1/alerts", server.takeRequest().url.encodedPath)
    }

    @Test
    fun aStreamErrorAnswerFailsWithItsCode() {
        server.enqueue(error(ErrorCode.Unauthenticated, 401))
        val e = assertThrows(HostError::class.java) { runBlocking { client.events("t").toList() } }
        assertEquals(ErrorCode.Unauthenticated, e.code)
    }
}
