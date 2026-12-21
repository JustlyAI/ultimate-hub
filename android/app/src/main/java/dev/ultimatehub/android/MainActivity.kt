package dev.ultimatehub.android

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.core.net.toUri
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import dev.ultimatehub.android.alerts.EXTRA_ALERT
import dev.ultimatehub.android.alerts.EXTRA_HOST
import dev.ultimatehub.android.ui.App
import dev.ultimatehub.android.ui.PendingAlert
import dev.ultimatehub.android.ui.Shell
import kotlinx.coroutines.launch

private const val AUTHENTICATORS = BIOMETRIC_STRONG or DEVICE_CREDENTIAL

class MainActivity : FragmentActivity() {
    private val pendingAlert = mutableStateOf<PendingAlert?>(null)
    private var prompting = false

    /** The user closed the prompt. The cover's Unlock button stays, and the prompt waits for the next return. */
    private var dismissed = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Keeps pages out of screenshots, screen recording and the Recents preview.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        readAlert(intent)
        setContent {
            val context = LocalContext.current
            val colors = if (isSystemInDarkTheme()) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
            MaterialTheme(colorScheme = colors) {
                val scope = rememberCoroutineScope()
                val shell = remember { Shell(app, scope, ::openBrowser) }
                App(app, shell, pendingAlert, canUnlock(), ::unlock)
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                launch { app.locked.collect { locked -> if (locked && !dismissed) unlock() } }
                app.prompts.collect { unlock() }
            }
        }
    }

    override fun onStop() {
        super.onStop()
        dismissed = false
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readAlert(intent)
    }

    private fun readAlert(intent: Intent) {
        val hostId = intent.getStringExtra(EXTRA_HOST) ?: return
        val alertId = intent.getStringExtra(EXTRA_ALERT) ?: return
        pendingAlert.value = PendingAlert(hostId, alertId)
    }

    private fun canUnlock() = BiometricManager.from(this).canAuthenticate(AUTHENTICATORS) == BiometricManager.BIOMETRIC_SUCCESS

    private fun unlock() {
        if (prompting || !canUnlock()) return
        prompting = true
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompting = false
                dismissed = false
                app.unlocked()
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                prompting = false
                dismissed = true
            }
        }
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock Ultimate Hub")
            .setAllowedAuthenticators(AUTHENTICATORS)
            .build()
        BiometricPrompt(this, mainExecutor, callback).authenticate(info)
    }

    private fun openBrowser(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
        }
    }
}
