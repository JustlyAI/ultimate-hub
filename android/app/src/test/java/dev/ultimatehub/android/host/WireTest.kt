package dev.ultimatehub.android.host

import dev.ultimatehub.android.Fixtures
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WireTest {
    private val parsers: Map<String, KSerializer<*>> = mapOf(
        "alert-target.json" to AlertTarget.serializer(),
        "alert.json" to Alert.serializer(),
        "error.json" to ErrorBody.serializer(),
        "page-request.json" to PageRequest.serializer(),
        "page-session.json" to PageSession.serializer(),
        "pair-accepted.json" to PairAccepted.serializer(),
        "pair-approved.json" to PairState.serializer(),
        "pair-pending.json" to PairState.serializer(),
        "pair-request.json" to PairRequest.serializer(),
        "questions.json" to Questions.serializer(),
        "session-request.json" to SessionRequest.serializer(),
        "session.json" to Session.serializer(),
        "snapshot.json" to Snapshot.serializer(),
        // The status rule's cases, which StatusTest runs.
        "status-kind.json" to JsonObject.serializer(),
    )

    private inline fun <reified T> parse(name: String, serializer: KSerializer<T>): T =
        wire.decodeFromString(serializer, Fixtures.read(name))

    @Test
    fun everyFixtureHasAParserAndParses() {
        val files = Fixtures.dir.list()!!.filter { it.endsWith(".json") }.toSet()
        assertEquals("a new fixture needs a parser here", files, parsers.keys)
        parsers.forEach { (name, serializer) -> assertNotNull(name, wire.decodeFromString(serializer, Fixtures.read(name))) }
    }

    @Test
    fun requestsThisClientSendsEncodeToTheFixtures() {
        listOf<Pair<String, KSerializer<*>>>(
            "pair-request.json" to PairRequest.serializer(),
            "session-request.json" to SessionRequest.serializer(),
            "page-request.json" to PageRequest.serializer(),
        ).forEach { (name, serializer) ->
            @Suppress("UNCHECKED_CAST")
            val typed = serializer as KSerializer<Any>
            val value = wire.decodeFromString(typed, Fixtures.read(name))
            assertEquals(name, wire.parseToJsonElement(Fixtures.read(name)), wire.encodeToJsonElement(typed, value))
        }
    }

    @Test
    fun snapshotKeepsStoppedProjectsAndNullStatus() {
        val snapshot = parse("snapshot.json", Snapshot.serializer())
        assertEquals(PROTOCOL, snapshot.protocol)
        assertEquals(3, snapshot.projects.size)
        val stopped = snapshot.projects.single { it.runtime == Runtime.Stopped }
        assertNull(stopped.status)
        assertNull(stopped.generation)
        assertEquals(listOf(QuestionRef(340, 12, 1766245990000)), snapshot.projects[0].questions)
    }

    @Test
    fun targetsAndStatesUseTheirDiscriminators() {
        assertEquals(PageTarget.Question(12, 340), parse("page-request.json", PageRequest.serializer()).target)
        assertEquals(PageTarget.Question(12, 340), parse("alert-target.json", AlertTarget.serializer()).target)
        assertEquals(PairState.Pending, parse("pair-pending.json", PairState.serializer()))
        val approved = parse("pair-approved.json", PairState.serializer())
        assertTrue(approved is PairState.Approved && approved.deviceId == "R2D6NQX8ZKMW4TBV3CYPJ9HKFG")
        assertEquals(ErrorCode.Stale, parse("error.json", ErrorBody.serializer()).error.code)
        assertEquals(
            """{"kind":"project"}""",
            wire.encodeToString(PageTarget.serializer(), PageTarget.Project),
        )
    }

    @Test
    fun signedTextIsFiveLines() {
        assertEquals(
            "uh-host-v1\nalerts\nH\nD\nN",
            signedText(Purpose.Alerts, "H", "D", "N").decodeToString(),
        )
    }
}
