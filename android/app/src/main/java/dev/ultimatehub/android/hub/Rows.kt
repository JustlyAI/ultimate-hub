package dev.ultimatehub.android.hub

import dev.ultimatehub.android.host.HostView
import dev.ultimatehub.android.host.Link
import dev.ultimatehub.android.host.Project
import dev.ultimatehub.android.host.QuestionRef
import dev.ultimatehub.android.host.RemoteStatus
import dev.ultimatehub.android.host.Runtime

const val STATUS_MAX_AGE_MS = 60_000L

/** The sections of the Hub, in the order they show. */
enum class StatusKind(val label: String) {
    NeedsYou("Needs you"),
    Failed("Failed"),
    Working("Working"),
    Done("Done"),
    Idle("Idle"),
    Unknown("Unknown"),
}

/** The contract's rule for a row. `seenAt` is when this device last showed the project in a pane. */
fun statusKind(status: RemoteStatus?, seenAt: Long, now: Long): StatusKind = when {
    status == null || now - status.observedAt > STATUS_MAX_AGE_MS -> StatusKind.Unknown
    status.questions > 0 -> StatusKind.NeedsYou
    status.lastFailureAt != null && status.lastFailureAt > seenAt -> StatusKind.Failed
    status.busy > 0 -> StatusKind.Working
    status.lastFinishedAt != null && status.lastFinishedAt > seenAt -> StatusKind.Done
    else -> StatusKind.Idle
}

/** `(hostId, projectId)` names a tab. */
data class ProjectKey(val hostId: String, val projectId: String) {
    override fun toString() = "$hostId/$projectId"

    companion object {
        fun parse(text: String): ProjectKey? =
            text.split('/').takeIf { it.size == 2 }?.let { ProjectKey(it[0], it[1]) }
    }
}

/** Whether a row can open now. This is apart from the agent's status. */
enum class Presence(val label: String?) {
    Live(null),
    Stopped("Stopped"),
    HostOffline("Offline"),
    NeedsUnlock("Needs unlock"),
}

data class Row(val key: ProjectKey, val hostName: String, val project: Project, val kind: StatusKind, val presence: Presence)

data class InboxItem(val key: ProjectKey, val hostName: String, val projectName: String, val question: QuestionRef)

fun rows(hosts: Collection<HostView>, seen: Map<ProjectKey, Long>, now: Long): List<Row> =
    hosts.flatMap { host ->
        val snapshot = host.snapshot ?: return@flatMap emptyList()
        snapshot.projects.map { project ->
            val key = ProjectKey(snapshot.hostId, project.projectId)
            val presence = when {
                host.link == Link.NeedsUnlock -> Presence.NeedsUnlock
                host.link != Link.Online -> Presence.HostOffline
                project.runtime == Runtime.Stopped -> Presence.Stopped
                else -> Presence.Live
            }
            Row(key, host.record.name, project, statusKind(project.status, seen[key] ?: 0, now), presence)
        }
    }

fun matches(row: Row, query: String): Boolean {
    val q = query.trim()
    if (q.isEmpty()) return true
    return listOfNotNull(row.project.name, row.project.folder, row.project.group, row.hostName)
        .any { it.contains(q, ignoreCase = true) }
}

/** The non-empty sections in Hub order. Rows sort by name, then host. */
fun sections(rows: List<Row>, query: String): List<Pair<StatusKind, List<Row>>> {
    val byKind = rows.filter { matches(it, query) }
        .sortedWith(compareBy({ it.project.name.lowercase() }, { it.hostName.lowercase() }))
        .groupBy { it.kind }
    return StatusKind.entries.mapNotNull { kind -> byKind[kind]?.let { kind to it } }
}

/** The open questions of every Host, newest first. A stopped project has none. */
fun inbox(rows: List<Row>): List<InboxItem> =
    rows.filter { it.project.runtime == Runtime.Running }
        .flatMap { row -> row.project.questions.map { InboxItem(row.key, row.hostName, row.project.name, it) } }
        .sortedByDescending { it.question.at }
