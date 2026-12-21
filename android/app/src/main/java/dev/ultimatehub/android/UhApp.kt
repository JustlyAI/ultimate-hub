package dev.ultimatehub.android

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import dev.ultimatehub.android.host.NeedsUnlock
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first

/** How long the app may stay in the background before it locks. */
private const val BACKGROUND_LOCK_MS = 60_000L

/**
 * Owns the lock and the Hub. The app starts locked, and locks again when the screen turns off or after
 * [BACKGROUND_LOCK_MS] in the background. Inventory connections run only while the app is unlocked and in
 * the foreground.
 *
 * Apart from the lock, the session key can sign only for a few minutes after an unlock. When a stream
 * renewal needs it later, [keyExpired] is set and the panes stay in view. An action the user starts asks
 * for a prompt through [prompts].
 */
class UhApp : Application() {
    private val scope = MainScope()
    lateinit var hub: Hub
        private set

    private val _locked = MutableStateFlow(true)
    val locked: StateFlow<Boolean> = _locked.asStateFlow()

    private val _keyExpired = MutableStateFlow(false)
    val keyExpired: StateFlow<Boolean> = _keyExpired.asStateFlow()

    private val _prompts = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val prompts: SharedFlow<Unit> = _prompts.asSharedFlow()

    private var foreground = false
    private var stoppedAt: Long? = null

    override fun onCreate() {
        super.onCreate()
        hub = Hub(this, scope, onNeedsUnlock = { _keyExpired.value = true })
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_START -> onForeground()
                    Lifecycle.Event.ON_STOP -> onBackground()
                    else -> Unit
                }
            },
        )
        ContextCompat.registerReceiver(
            this,
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) = lock()
            },
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    fun lock() {
        _locked.value = true
        hub.disconnectAll()
    }

    fun unlocked() {
        _locked.value = false
        _keyExpired.value = false
        if (foreground) hub.connectAll()
    }

    /** Runs [block]. When the session key needs a fresh unlock, asks for one and runs [block] again after it. */
    suspend fun <T> withUnlock(block: suspend () -> T): T {
        while (true) {
            try {
                return block()
            } catch (_: NeedsUnlock) {
                _keyExpired.value = true
                _prompts.tryEmit(Unit)
                keyExpired.first { !it }
            }
        }
    }

    private fun onForeground() {
        foreground = true
        if (stoppedAt?.let { System.currentTimeMillis() - it > BACKGROUND_LOCK_MS } == true) lock()
        stoppedAt = null
        if (!_locked.value) hub.connectAll()
    }

    private fun onBackground() {
        foreground = false
        stoppedAt = System.currentTimeMillis()
        hub.disconnectAll()
    }
}

val Context.app: UhApp get() = applicationContext as UhApp
