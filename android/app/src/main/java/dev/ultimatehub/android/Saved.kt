package dev.ultimatehub.android

import android.content.Context
import androidx.datastore.core.CorruptionException
import androidx.datastore.core.Serializer
import androidx.datastore.dataStore
import dev.ultimatehub.android.host.HostRecord
import dev.ultimatehub.android.host.wire
import java.io.InputStream
import java.io.OutputStream
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable

/** What this device keeps between runs. No tokens: those stay in memory. */
@Serializable
data class Saved(
    val hosts: List<HostRecord> = emptyList(),
    /** `hostId/projectId` to when this device last showed the project in a pane. */
    val seen: Map<String, Long> = emptyMap(),
)

private object SavedSerializer : Serializer<Saved> {
    override val defaultValue = Saved()

    override suspend fun readFrom(input: InputStream): Saved = try {
        wire.decodeFromString(Saved.serializer(), input.readBytes().decodeToString())
    } catch (e: SerializationException) {
        throw CorruptionException("Saved state has the wrong shape", e)
    }

    override suspend fun writeTo(t: Saved, output: OutputStream) {
        output.write(wire.encodeToString(Saved.serializer(), t).encodeToByteArray())
    }
}

val Context.saved by dataStore("uh.json", SavedSerializer)
