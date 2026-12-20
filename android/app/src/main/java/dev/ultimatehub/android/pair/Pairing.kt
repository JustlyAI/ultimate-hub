package dev.ultimatehub.android.pair

import dev.ultimatehub.android.host.HostClient
import dev.ultimatehub.android.host.HostRecord
import dev.ultimatehub.android.host.PairAccepted
import dev.ultimatehub.android.host.PairRequest
import dev.ultimatehub.android.host.PairState
import kotlinx.coroutines.delay

class PairingFailed(message: String) : Exception(message)

/**
 * Sends the device keys with the pairing code, then waits for the owner to approve this device on the Host.
 * [client] must point at the code's Host. [keys] are the session and alerts public keys.
 */
suspend fun pair(
    client: HostClient,
    code: PairingCode,
    deviceName: String,
    keys: Pair<String, String>,
    onAccepted: (PairAccepted) -> Unit,
    pollMs: Long = 2_000,
): HostRecord {
    val accepted = client.pair(PairRequest(code.code, deviceName, keys.first, keys.second))
    if (accepted.hostId != code.hostId) throw PairingFailed("A different Host answered.")
    onAccepted(accepted)
    while (true) {
        when (val state = client.pairState(accepted.pairingId)) {
            PairState.Pending -> delay(pollMs)
            is PairState.Approved ->
                return HostRecord(accepted.hostId, code.dns, code.port, state.deviceId, accepted.hostName)
            PairState.Denied -> throw PairingFailed("The owner denied this device.")
            PairState.Expired -> throw PairingFailed("The pairing code expired.")
        }
    }
}
