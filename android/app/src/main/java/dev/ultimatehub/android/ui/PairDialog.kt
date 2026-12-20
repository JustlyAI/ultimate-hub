package dev.ultimatehub.android.ui

import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import dev.ultimatehub.android.app
import dev.ultimatehub.android.host.HostClient
import dev.ultimatehub.android.pair.Keys
import dev.ultimatehub.android.pair.PairingCode
import dev.ultimatehub.android.pair.PairingFailed
import dev.ultimatehub.android.pair.pair
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.ProviderException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl

private sealed interface PairUi {
    data class Entry(val error: String? = null) : PairUi
    data class Waiting(val text: String) : PairUi
}

@Composable
fun PairDialog(onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var ui by remember { mutableStateOf<PairUi>(PairUi.Entry()) }
    var job by remember { mutableStateOf<Job?>(null) }

    fun start(input: String) {
        val code = PairingCode.parse(input) ?: run {
            ui = PairUi.Entry("This is not a UH pairing code.")
            return
        }
        job = scope.launch {
            ui = PairUi.Waiting("Contacting ${code.dns}")
            ui = try {
                val keys = withContext(Dispatchers.IO) { Keys.publicKeys() }
                val base = HttpUrl.Builder().scheme("https").host(code.dns).port(code.port).build()
                val deviceName = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
                val record = pair(HostClient(context.app.hub.http, base), code, deviceName, keys, onAccepted = {
                    ui = PairUi.Waiting("Approve this device on ${it.hostName}.")
                })
                context.app.hub.addHost(record)
                onDone()
                return@launch
            } catch (e: CancellationException) {
                throw e
            } catch (e: PairingFailed) {
                PairUi.Entry(e.message)
            } catch (e: IOException) {
                PairUi.Entry(describe(e))
            } catch (_: GeneralSecurityException) {
                PairUi.Entry("Cannot make the device key. Set a screen lock, then try again.")
            } catch (_: ProviderException) {
                PairUi.Entry("Cannot make the device key. Set a screen lock, then try again.")
            }
        }
    }

    fun scan() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(context, options).startScan()
            .addOnSuccessListener { barcode ->
                text = barcode.rawValue.orEmpty()
                start(text)
            }
            .addOnFailureListener { ui = PairUi.Entry("The code scanner is not available. Paste the code instead.") }
    }

    AlertDialog(
        onDismissRequest = {
            job?.cancel()
            onDone()
        },
        title = { Text("Add host") },
        text = {
            when (val state = ui) {
                is PairUi.Entry -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedButton(onClick = ::scan, modifier = Modifier.fillMaxWidth()) { Text("Scan code") }
                    OutlinedTextField(
                        value = text,
                        onValueChange = { text = it },
                        label = { Text("Pairing code") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, capitalization = KeyboardCapitalization.None),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
                is PairUi.Waiting -> Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator()
                    Text(state.text)
                }
            }
        },
        confirmButton = {
            if (ui is PairUi.Entry) TextButton(onClick = { start(text) }, enabled = text.isNotBlank()) { Text("Pair") }
        },
        dismissButton = {
            TextButton(onClick = {
                job?.cancel()
                onDone()
            }) { Text("Cancel") }
        },
    )
}
