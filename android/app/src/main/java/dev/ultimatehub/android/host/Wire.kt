@file:OptIn(ExperimentalSerializationApi::class)

package dev.ultimatehub.android.host

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator

// The wire types of docs/host-v1.md. The fixtures in test/fixtures/host-v1 are examples of them.

const val PROTOCOL = 1

val wire = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

@Serializable
enum class ErrorCode {
    @SerialName("invalid") Invalid,
    @SerialName("unauthenticated") Unauthenticated,
    @SerialName("denied") Denied,
    @SerialName("not_found") NotFound,
    @SerialName("stale") Stale,
    @SerialName("conflict") Conflict,
    @SerialName("expired") Expired,
    @SerialName("unsupported") Unsupported,
    @SerialName("unreachable") Unreachable,
    @SerialName("uncertain") Uncertain,
}

@Serializable
data class ErrorBody(val error: Detail) {
    @Serializable
    data class Detail(val code: ErrorCode, val message: String)
}

@Serializable
data class PairRequest(val code: String, val deviceName: String, val sessionKey: String, val alertsKey: String)

@Serializable
data class PairAccepted(val pairingId: String, val hostId: String, val hostName: String, val expiresAt: Long)

@Serializable
@JsonClassDiscriminator("state")
sealed interface PairState {
    @Serializable @SerialName("pending")
    data object Pending : PairState

    @Serializable @SerialName("approved")
    data class Approved(val deviceId: String, val capabilities: List<String>) : PairState

    @Serializable @SerialName("denied")
    data object Denied : PairState

    @Serializable @SerialName("expired")
    data object Expired : PairState
}

@Serializable
enum class Purpose {
    @SerialName("session") Session,
    @SerialName("alerts") Alerts,
}

@Serializable
data class ChallengeRequest(val deviceId: String)

@Serializable
data class Challenge(val nonce: String, val expiresAt: Long)

@Serializable
data class SessionRequest(val deviceId: String, val purpose: Purpose, val nonce: String, val signature: String)

@Serializable
data class Session(val token: String, val purpose: Purpose, val expiresAt: Long)

/** The bytes that a device signs to open a session. */
fun signedText(purpose: Purpose, hostId: String, deviceId: String, nonce: String): ByteArray {
    val name = if (purpose == Purpose.Session) "session" else "alerts"
    return listOf("uh-host-v1", name, hostId, deviceId, nonce).joinToString("\n").toByteArray()
}

@Serializable
data class RemoteStatus(
    val questions: Int,
    val busy: Int,
    val failures: Int,
    val lastFailureAt: Long?,
    val lastFinishedAt: Long?,
    val observedAt: Long,
)

@Serializable
data class QuestionRef(val questionId: Long, val conversationId: Long, val at: Long)

@Serializable
enum class Runtime {
    @SerialName("running") Running,
    @SerialName("stopped") Stopped,
}

@Serializable
data class Project(
    val projectId: String,
    val name: String,
    val folder: String,
    val group: String?,
    val generation: String?,
    val runtime: Runtime,
    val page: Boolean,
    val status: RemoteStatus?,
    val questions: List<QuestionRef>,
)

@Serializable
data class Snapshot(
    val protocol: Int,
    val hostId: String,
    val hostName: String,
    val boot: String,
    val revision: Long,
    val fresh: Boolean,
    val observedAt: Long,
    val projects: List<Project>,
)

@Serializable
data class Questions(val hostId: String, val revision: Long, val projects: List<Entry>) {
    @Serializable
    data class Entry(val projectId: String, val available: Boolean, val questions: List<QuestionRef>)
}

@Serializable
@JsonClassDiscriminator("kind")
sealed interface PageTarget {
    @Serializable @SerialName("project")
    data object Project : PageTarget

    @Serializable @SerialName("conversation")
    data class Conversation(val conversationId: Long) : PageTarget

    @Serializable @SerialName("question")
    data class Question(val conversationId: Long, val questionId: Long) : PageTarget
}

@Serializable
data class PageRequest(val generation: String, val target: PageTarget)

@Serializable
data class PageSession(val origin: String, val path: String, val generation: String, val cookie: Cookie) {
    @Serializable
    data class Cookie(val name: String, val value: String, val expiresAt: Long)
}

@Serializable
enum class AlertType {
    @SerialName("question") Question,
    @SerialName("failure") Failure,
}

@Serializable
data class Alert(val id: String, val type: AlertType, val at: Long)

@Serializable
data class AlertTarget(
    val id: String,
    val type: AlertType,
    val projectId: String,
    val generation: String,
    val target: PageTarget,
)
