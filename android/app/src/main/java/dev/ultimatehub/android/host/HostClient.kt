package dev.ultimatehub.android.host

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources

/** An error answer from a Host. [code] is null when the body is not the contract's error shape. */
class HostError(val code: ErrorCode?, val http: Int) : IOException("Host answered $http ${code ?: ""}".trim())

data class SseEvent(val type: String, val data: String)

private val JSON = "application/json".toMediaType()

/** The control API of one Host. Each call is one request. It knows nothing of sessions or retries. */
class HostClient(shared: OkHttpClient, private val base: HttpUrl) {
    private val http = shared.newBuilder().callTimeout(20, TimeUnit.SECONDS).build()

    // A Host sends a heartbeat every 15 seconds, so a silent stream is a dead one.
    private val streams = EventSources.createFactory(
        shared.newBuilder().readTimeout(45, TimeUnit.SECONDS).callTimeout(0, TimeUnit.SECONDS).build(),
    )

    suspend fun pair(request: PairRequest): PairAccepted =
        post("v1/pair", null, request, PairRequest.serializer(), PairAccepted.serializer())

    suspend fun pairState(pairingId: String): PairState = get("v1/pair/$pairingId", null, PairState.serializer())

    suspend fun challenge(deviceId: String): Challenge =
        post("v1/auth/challenge", null, ChallengeRequest(deviceId), ChallengeRequest.serializer(), Challenge.serializer())

    suspend fun session(request: SessionRequest): Session =
        post("v1/auth/session", null, request, SessionRequest.serializer(), Session.serializer())

    suspend fun snapshot(token: String): Snapshot = get("v1/snapshot", token, Snapshot.serializer())

    suspend fun pageSession(token: String, projectId: String, request: PageRequest): PageSession =
        post("v1/projects/$projectId/session", token, request, PageRequest.serializer(), PageSession.serializer())

    suspend fun alertTarget(token: String, alertId: String): AlertTarget =
        get("v1/alerts/$alertId", token, AlertTarget.serializer())

    /** The `/v1/events` stream. It ends when the Host closes it and fails with [HostError] on an error answer. */
    fun events(token: String): Flow<SseEvent> = stream("v1/events", token)

    fun alerts(token: String): Flow<SseEvent> = stream("v1/alerts", token)

    private fun url(path: String) = base.newBuilder().encodedPath("/$path").build()

    private fun request(path: String, token: String?) = Request.Builder().url(url(path)).apply {
        if (token != null) header("Authorization", "Bearer $token")
    }

    private suspend fun <T> get(path: String, token: String?, answer: KSerializer<T>): T =
        call(request(path, token).get().build(), answer)

    private suspend fun <B, T> post(path: String, token: String?, body: B, bodyType: KSerializer<B>, answer: KSerializer<T>): T =
        call(request(path, token).post(wire.encodeToString(bodyType, body).toRequestBody(JSON)).build(), answer)

    private suspend fun <T> call(request: Request, answer: KSerializer<T>): T = withContext(Dispatchers.IO) {
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw errorOf(response)
            try {
                wire.decodeFromString(answer, response.body.string())
            } catch (e: SerializationException) {
                throw IOException("Host answer has the wrong shape", e)
            }
        }
    }

    private fun stream(path: String, token: String): Flow<SseEvent> = callbackFlow {
        val listener = object : EventSourceListener() {
            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                channel.trySendBlocking(SseEvent(type ?: "message", data))
            }

            override fun onClosed(eventSource: EventSource) {
                channel.close()
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                val error = when {
                    response != null && !response.isSuccessful -> errorOf(response)
                    t != null -> t
                    else -> IOException("The stream failed")
                }
                channel.close(error)
            }
        }
        val source = streams.newEventSource(request(path, token).build(), listener)
        awaitClose { source.cancel() }
    }
}

private fun errorOf(response: Response): HostError {
    val code = try {
        wire.decodeFromString(ErrorBody.serializer(), response.body.string()).error.code
    } catch (_: Exception) {
        null
    }
    return HostError(code, response.code)
}
