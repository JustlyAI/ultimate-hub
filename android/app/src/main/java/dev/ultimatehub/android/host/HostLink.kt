package dev.ultimatehub.android.host

import java.io.IOException
import java.util.Base64
import kotlin.math.min
import kotlin.random.Random
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl

/** An approved Host, as this device stores it. */
@Serializable
data class HostRecord(val hostId: String, val dns: String, val controlPort: Int, val deviceId: String, val name: String) {
    val base: HttpUrl get() = HttpUrl.Builder().scheme("https").host(dns).port(controlPort).build()
}

/** [NeedsUnlock]: the stream needs a new session, and the session key needs a fresh unlock to sign it. */
enum class Link { Connecting, Online, Offline, NeedsUnlock, Denied }

/** What this device knows of one Host. [snapshot] stays after the Host goes offline, and is null until the first one. */
data class HostView(
    val record: HostRecord,
    val link: Link = Link.Connecting,
    val snapshot: Snapshot? = null,
    val lastContactAt: Long? = null,
)

/** The session key needs a fresh user authentication before it can sign. */
class NeedsUnlock : Exception("Unlock to sign")

/** Signs bytes with this device's key for a purpose. Throws [NeedsUnlock]. */
typealias Signer = (Purpose, ByteArray) -> ByteArray

/** The bearer token of one purpose on one Host. It lives only in memory. */
class Sessions(
    private val client: HostClient,
    private val record: HostRecord,
    private val purpose: Purpose,
    private val sign: Signer,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val mutex = Mutex()

    @Volatile
    private var session: Session? = null

    suspend fun token(): String = mutex.withLock {
        session?.takeIf { it.expiresAt - now() > 60_000 }?.token ?: open().also { session = it }.token
    }

    fun clear() {
        session = null
    }

    /** Runs [call] with a token, and once more with a new token when the Host says the first one is no longer good. */
    suspend fun <T> authorized(call: suspend (String) -> T): T = try {
        call(token())
    } catch (e: HostError) {
        if (e.code != ErrorCode.Unauthenticated) throw e
        clear()
        call(token())
    }

    private suspend fun open(): Session {
        val challenge = client.challenge(record.deviceId)
        val signature = sign(purpose, signedText(purpose, record.hostId, record.deviceId, challenge.nonce))
        return client.session(
            SessionRequest(record.deviceId, purpose, challenge.nonce, Base64.getEncoder().encodeToString(signature)),
        )
    }
}

/** Full jitter between half and all of an exponential step, capped at 30 seconds. */
fun backoff(attempt: Int, random: Double = Random.nextDouble()): Long {
    val ceiling = min(30_000L, 1_000L shl min(attempt, 5))
    return (ceiling * (0.5 + random / 2)).toLong()
}

/**
 * Runs [stream] again after each end or failure, with backoff, until cancelled or the Host denies this device.
 * [stream] gets a token and calls `connected` once data arrives, which resets the backoff.
 * [NeedsUnlock] goes to the caller.
 */
suspend fun streamWithRetry(
    sessions: Sessions,
    onDown: () -> Unit,
    wait: (Int) -> Long = { backoff(it) },
    stream: suspend (token: String, connected: () -> Unit) -> Unit,
) {
    var attempt = 0
    while (true) {
        try {
            var delivered = false
            stream(sessions.token()) {
                delivered = true
                attempt = 0
            }
            if (delivered) {
                // A Host ends a working stream when its token expires. Reconnect without showing the Host offline.
                delay(wait(0))
                continue
            }
        } catch (e: HostError) {
            if (e.code == ErrorCode.Denied) return
            if (e.code == ErrorCode.Unauthenticated) sessions.clear()
        } catch (_: IOException) {
        }
        onDown()
        delay(wait(attempt++))
    }
}

/**
 * Keeps one Host's view in step with its `/v1/events` stream. Each snapshot replaces the inventory.
 * A failure keeps the last inventory and marks the Host offline with its last contact time.
 */
suspend fun follow(
    client: HostClient,
    sessions: Sessions,
    hostId: String,
    update: ((HostView) -> HostView) -> Unit,
    now: () -> Long = System::currentTimeMillis,
    wait: (Int) -> Long = { backoff(it) },
) {
    val onDown = {
        update { it.copy(link = Link.Offline, lastContactAt = if (it.link == Link.Online) now() else it.lastContactAt) }
    }
    streamWithRetry(sessions, onDown, wait) { token, connected ->
        client.events(token).collect { event ->
            if (event.type != "snapshot") return@collect
            val snapshot = parseSnapshot(event.data, hostId)
            connected()
            update { it.copy(link = Link.Online, snapshot = snapshot, lastContactAt = now()) }
        }
    }
    update { it.copy(link = Link.Denied) }
}

fun parseSnapshot(data: String, hostId: String): Snapshot {
    val snapshot = try {
        wire.decodeFromString(Snapshot.serializer(), data)
    } catch (e: IllegalArgumentException) {
        throw IOException("Snapshot has the wrong shape", e)
    }
    if (snapshot.protocol != PROTOCOL) throw IOException("Host speaks protocol ${snapshot.protocol}")
    if (snapshot.hostId != hostId) throw IOException("A different Host answered")
    return snapshot
}
