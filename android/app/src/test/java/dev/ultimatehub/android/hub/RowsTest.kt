package dev.ultimatehub.android.hub

import dev.ultimatehub.android.Fixtures
import dev.ultimatehub.android.host.HostRecord
import dev.ultimatehub.android.host.HostView
import dev.ultimatehub.android.host.Link
import dev.ultimatehub.android.host.RemoteStatus
import dev.ultimatehub.android.host.Snapshot
import dev.ultimatehub.android.host.wire
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RowsTest {
    @Serializable
    private data class Case(val name: String, val status: RemoteStatus?, val seenAt: Long, val kind: String)

    @Serializable
    private data class Cases(val now: Long, val cases: List<Case>)

    private val contractNames = mapOf(
        "needs-you" to StatusKind.NeedsYou,
        "failed" to StatusKind.Failed,
        "working" to StatusKind.Working,
        "done" to StatusKind.Done,
        "idle" to StatusKind.Idle,
        "unknown" to StatusKind.Unknown,
    )

    private val snapshot = wire.decodeFromString(Snapshot.serializer(), Fixtures.read("snapshot.json"))
    private val record = HostRecord(snapshot.hostId, "mac-a.tail1234.ts.net", 4780, "D", "mac-a")
    private val observed = 1766246100000

    @Test
    fun statusKindPassesEveryContractCase() {
        val fixture = wire.decodeFromString(Cases.serializer(), Fixtures.read("status-kind.json"))
        assertTrue(fixture.cases.isNotEmpty())
        fixture.cases.forEach { case ->
            assertEquals(case.name, contractNames.getValue(case.kind), statusKind(case.status, case.seenAt, fixture.now))
        }
    }

    @Test
    fun sectionsFollowHubOrder() {
        val rows = rows(listOf(HostView(record, Link.Online, snapshot)), emptyMap(), observed)
        val kinds = sections(rows, "").map { it.first }
        assertEquals(listOf(StatusKind.NeedsYou, StatusKind.Failed, StatusKind.Unknown), kinds)
    }

    @Test
    fun aSeenFailureNoLongerShowsAsFailed() {
        val failing = ProjectKey(snapshot.hostId, "Q9WX4N2MBK7RZT3CVYPJD6HKFG")
        val rows = rows(listOf(HostView(record, Link.Online, snapshot)), mapOf(failing to observed), observed)
        assertEquals(StatusKind.Working, rows.single { it.key == failing }.kind)
    }

    @Test
    fun presenceIsApartFromStatus() {
        val online = rows(listOf(HostView(record, Link.Online, snapshot)), emptyMap(), observed)
        assertEquals(Presence.Stopped, online.single { it.project.name == "notes" }.presence)
        assertEquals(Presence.Live, online.single { it.project.name == "billing" }.presence)

        val offline = rows(listOf(HostView(record, Link.Offline, snapshot, lastContactAt = observed)), emptyMap(), observed)
        assertEquals(3, offline.size)
        assertTrue(offline.all { it.presence == Presence.HostOffline })
        assertEquals(StatusKind.NeedsYou, offline.single { it.project.name == "billing" }.kind)

        val later = rows(listOf(HostView(record, Link.Offline, snapshot)), emptyMap(), observed + 61_000)
        assertTrue("an old status is unknown", later.all { it.kind == StatusKind.Unknown })
    }

    @Test
    fun aHostWithNoInventoryHasNoRows() {
        assertTrue(rows(listOf(HostView(record, Link.Offline)), emptyMap(), observed).isEmpty())
    }

    @Test
    fun searchMatchesNameFolderGroupAndHost() {
        val rows = rows(listOf(HostView(record, Link.Online, snapshot)), emptyMap(), observed)
        fun names(query: String) = sections(rows, query).flatMap { it.second }.map { it.project.name }.toSet()
        assertEquals(setOf("billing"), names("bill"))
        assertEquals(setOf("billing"), names("client-billing"))
        assertEquals(setOf("billing"), names("acme"))
        assertEquals(setOf("billing", "ultimate-hub", "notes"), names("MAC-A"))
        assertEquals(emptySet<String>(), names("nothing"))
    }

    @Test
    fun inboxListsQuestionRefsOfRunningProjects() {
        val items = inbox(rows(listOf(HostView(record, Link.Online, snapshot)), emptyMap(), observed))
        assertEquals(1, items.size)
        assertEquals(340L, items[0].question.questionId)
        assertEquals("mac-a", items[0].hostName)
    }

    @Test
    fun projectKeyRoundTrips() {
        val key = ProjectKey("H", "P")
        assertEquals(key, ProjectKey.parse(key.toString()))
        assertEquals(null, ProjectKey.parse("no-slash"))
    }
}
