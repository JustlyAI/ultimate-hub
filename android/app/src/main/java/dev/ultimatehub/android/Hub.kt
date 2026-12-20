package dev.ultimatehub.android

import android.app.NotificationManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import dev.ultimatehub.android.host.ErrorCode
import dev.ultimatehub.android.host.HostClient
import dev.ultimatehub.android.host.HostError
import dev.ultimatehub.android.host.HostRecord
import dev.ultimatehub.android.host.HostView
import dev.ultimatehub.android.host.Link
import dev.ultimatehub.android.host.NeedsUnlock
import dev.ultimatehub.android.host.PageRequest
import dev.ultimatehub.android.host.PageSession
import dev.ultimatehub.android.host.PageTarget
import dev.ultimatehub.android.host.Project
import dev.ultimatehub.android.host.Purpose
import dev.ultimatehub.android.host.Sessions
import dev.ultimatehub.android.host.follow
import dev.ultimatehub.android.hub.ProjectKey
import dev.ultimatehub.android.nav.originOf
import dev.ultimatehub.android.pair.Keys
import java.net.URI
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient

class PageUnavailable(reason: String) : Exception(reason)

/**
 * The enrolled Hosts and one inventory connection to each. Each Host connects and fails on its own.
 * All methods run on the main thread.
 */
class Hub(private val context: Context, private val scope: CoroutineScope, private val onNeedsUnlock: () -> Unit) {
    val http: OkHttpClient = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).build()

    private class Connection(val record: HostRecord, val client: HostClient, val sessions: Sessions) {
        var job: Job? = null
    }

    private val connections = mutableMapOf<String, Connection>()
    private var active = false

    private val _hosts = MutableStateFlow<Map<String, HostView>>(emptyMap())
    val hosts: StateFlow<Map<String, HostView>> = _hosts.asStateFlow()

    val seen: StateFlow<Map<ProjectKey, Long>> = context.saved.data
        .map { saved -> saved.seen.mapNotNull { (k, v) -> ProjectKey.parse(k)?.let { it to v } }.toMap() }
        .stateIn(scope, SharingStarted.Eagerly, emptyMap())

    /** The page origins this device has opened, so that a link to one opens its project's tab. */
    val origins = MutableStateFlow<Map<String, ProjectKey>>(emptyMap())

    /** Goes up when the default network changes, so that every stream reconnects at once. */
    val networkChanges = MutableStateFlow(0)

    init {
        scope.launch { context.saved.data.map { it.hosts }.distinctUntilChanged().collect(::sync) }
        context.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                private var current: Network? = null

                override fun onAvailable(network: Network) {
                    val changed = current != null && current != network
                    current = network
                    if (changed) scope.launch { onNetworkChange() }
                }
            },
        )
    }

    fun connectAll() {
        active = true
        connections.values.filter { it.job?.isActive != true }.forEach(::start)
    }

    fun disconnectAll() {
        active = false
        connections.values.forEach {
            it.job?.cancel()
            it.job = null
            it.sessions.clear()
        }
    }

    fun reconnect(hostId: String) {
        val connection = connections[hostId] ?: return
        if (!active) return
        connection.job?.cancel()
        start(connection)
    }

    suspend fun addHost(record: HostRecord) {
        context.saved.updateData { saved -> saved.copy(hosts = saved.hosts.filter { it.hostId != record.hostId } + record) }
    }

    suspend fun removeHost(hostId: String) {
        origins.update { map -> map.filterValues { it.hostId != hostId } }
        val notifications = context.getSystemService(NotificationManager::class.java)
        notifications.activeNotifications.filter { it.tag?.startsWith("$hostId/") == true }.forEach { notifications.cancel(it.tag, it.id) }
        context.saved.updateData { saved ->
            saved.copy(
                hosts = saved.hosts.filter { it.hostId != hostId },
                seen = saved.seen.filterKeys { !it.startsWith("$hostId/") },
            )
        }
    }

    fun project(key: ProjectKey): Project? =
        _hosts.value[key.hostId]?.snapshot?.projects?.find { it.projectId == key.projectId }

    /** A page session for the project's current generation. Reads the snapshot again once if the generation is stale. */
    suspend fun openPage(key: ProjectKey, target: PageTarget): PageSession {
        val connection = connections[key.hostId] ?: throw PageUnavailable("This Host is no longer enrolled.")
        suspend fun request(project: Project?): PageSession {
            if (project == null) throw PageUnavailable("This project is no longer listed.")
            if (!project.page) throw PageUnavailable("This Host does not let this device open the page.")
            val generation = project.generation ?: throw PageUnavailable("The project is stopped.")
            return connection.sessions.authorized {
                connection.client.pageSession(it, key.projectId, PageRequest(generation, target))
            }
        }
        // Right after an unlock or a cold start from an alert, the first snapshot may not be in yet.
        val known = project(key) ?: withTimeoutOrNull(10_000) { hosts.map { project(key) }.first { it != null } }
        val session = try {
            request(known)
        } catch (e: HostError) {
            if (e.code != ErrorCode.Stale) throw e
            val snapshot = connection.sessions.authorized { connection.client.snapshot(it) }
            update(key.hostId) { it.copy(snapshot = snapshot) }
            request(project(key))
        }
        val origin = originOf(session.origin)
        if (origin == null || URI(origin).host != connection.record.dns) {
            throw PageUnavailable("The Host offered a page on another machine.")
        }
        origins.update { map -> map.filterValues { it != key } + (origin to key) }
        return session
    }

    /** The project and target of an alert. Throws [HostError] with `not_found` when the alert is resolved. */
    suspend fun resolveAlert(hostId: String, alertId: String): Pair<ProjectKey, PageTarget> {
        val connection = connections[hostId] ?: throw PageUnavailable("This Host is no longer enrolled.")
        val alert = connection.sessions.authorized { connection.client.alertTarget(it, alertId) }
        return ProjectKey(hostId, alert.projectId) to alert.target
    }

    /** Acknowledges what the shown projects finished or failed, so that their rows stop saying so. */
    fun markSeen(keys: Collection<ProjectKey>) {
        val due = keys.mapNotNull { key ->
            val status = project(key)?.status ?: return@mapNotNull null
            // A Host's clock can run ahead of this device's, so the mark is never earlier than the event.
            val latest = maxOf(status.lastFailureAt ?: 0, status.lastFinishedAt ?: 0)
            if (latest > (seen.value[key] ?: 0)) key to maxOf(latest, System.currentTimeMillis()) else null
        }
        if (due.isEmpty()) return
        scope.launch {
            context.saved.updateData { saved -> saved.copy(seen = saved.seen + due.associate { (k, v) -> k.toString() to v }) }
        }
    }

    private fun sync(records: List<HostRecord>) {
        val ids = records.map { it.hostId }.toSet()
        connections.keys.filter { it !in ids }.forEach { connections.remove(it)?.job?.cancel() }
        records.filter { it.hostId !in connections }.forEach { record ->
            val client = HostClient(http, record.base)
            val connection = Connection(record, client, Sessions(client, record, Purpose.Session, Keys.sign))
            connections[record.hostId] = connection
            if (active) start(connection)
        }
        _hosts.update { old -> records.associate { it.hostId to (old[it.hostId]?.copy(record = it) ?: HostView(it)) } }
    }

    private fun start(connection: Connection) {
        val hostId = connection.record.hostId
        update(hostId) { if (it.link == Link.Online) it else it.copy(link = Link.Connecting) }
        connection.job = scope.launch {
            try {
                follow(connection.client, connection.sessions, hostId, { change -> update(hostId, change) })
            } catch (_: NeedsUnlock) {
                update(hostId) { it.copy(link = Link.NeedsUnlock) }
                onNeedsUnlock()
            }
        }
    }

    private fun onNetworkChange() {
        scope.launch(Dispatchers.IO) { http.connectionPool.evictAll() }
        networkChanges.value++
        if (active) connections.keys.toList().forEach(::reconnect)
    }

    private fun update(hostId: String, change: (HostView) -> HostView) =
        _hosts.update { map -> map[hostId]?.let { map + (hostId to change(it)) } ?: map }
}
