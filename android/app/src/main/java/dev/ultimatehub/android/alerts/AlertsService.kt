package dev.ultimatehub.android.alerts

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import dev.ultimatehub.android.MainActivity
import dev.ultimatehub.android.R
import dev.ultimatehub.android.app
import dev.ultimatehub.android.host.Alert
import dev.ultimatehub.android.host.AlertType
import dev.ultimatehub.android.host.HostClient
import dev.ultimatehub.android.host.HostRecord
import dev.ultimatehub.android.host.Purpose
import dev.ultimatehub.android.host.Sessions
import dev.ultimatehub.android.host.streamWithRetry
import dev.ultimatehub.android.host.wire
import dev.ultimatehub.android.pair.Keys
import dev.ultimatehub.android.saved
import java.io.IOException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

private const val LIVE_CHANNEL = "live"
private const val ALERTS_CHANNEL = "alerts"
private const val ONGOING_ID = 1
private const val ALERT_ID = 2
private const val ACTION_STOP = "dev.ultimatehub.android.STOP_ALERTS"

const val EXTRA_HOST = "dev.ultimatehub.android.HOST"
const val EXTRA_ALERT = "dev.ultimatehub.android.ALERT"

/**
 * Live alerts: a user-started foreground service that holds one `/v1/alerts` stream to each Host with the
 * alerts key, which works while the phone is locked. Notifications are generic. The service type is
 * `specialUse`: `dataSync` has a daily time limit from Android 15, and no other type fits a user-started
 * watch for alert signals.
 */
class AlertsService : Service() {
    private val scope = MainScope()

    /** The alerts already posted. A Host repeats open alerts on each connection. */
    private val delivered = mutableSetOf<String>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        // Each startForegroundService call needs its own startForeground, even when the service already runs.
        channels(this)
        startForeground(ONGOING_ID, ongoing(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        if (running.value) return START_NOT_STICKY
        _running.value = true
        scope.launch {
            val hosts = saved.data.map { it.hosts }.distinctUntilChanged()
            // A network change or an enrollment restarts every stream at once.
            combine(hosts, app.hub.networkChanges) { list, _ -> list }.collectLatest { list ->
                coroutineScope { list.forEach { launch { watch(it) } } }
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        _running.value = false
        // Without the streams nothing clears a resolved alert, so none stay.
        getSystemService(NotificationManager::class.java).cancelAll()
        super.onDestroy()
    }

    private suspend fun watch(record: HostRecord) {
        val client = HostClient(app.hub.http, record.base)
        val sessions = Sessions(client, record, Purpose.Alerts, Keys.sign)
        val notifications = getSystemService(NotificationManager::class.java)
        streamWithRetry(sessions, onDown = {}) { token, connected ->
            client.alerts(token).collect { event ->
                val alert = try {
                    wire.decodeFromString(Alert.serializer(), event.data)
                } catch (e: IllegalArgumentException) {
                    throw IOException("Alert has the wrong shape", e)
                }
                connected()
                val tag = "${record.hostId}/${alert.id}"
                when (event.type) {
                    "alert" -> if (delivered.add(tag)) notifications.notify(tag, ALERT_ID, alertNotification(record.hostId, alert))
                    "resolved" -> {
                        delivered.remove(tag)
                        notifications.cancel(tag, ALERT_ID)
                    }
                }
            }
        }
    }

    private fun alertNotification(hostId: String, alert: Alert): Notification {
        val open = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_HOST, hostId)
            .putExtra(EXTRA_ALERT, alert.id)
        val tap = PendingIntent.getActivity(
            this,
            "$hostId/${alert.id}".hashCode(),
            open,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = if (alert.type == AlertType.Question) "A project needs you" else "A project failed"
        return NotificationCompat.Builder(this, ALERTS_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(text)
            .setWhen(alert.at)
            .setShowWhen(true)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(tap)
            .build()
    }

    private fun ongoing(): Notification {
        val stop = PendingIntent.getService(
            this,
            0,
            Intent(this, AlertsService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, LIVE_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Live alerts are on")
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .build()
    }

    companion object {
        private val _running = MutableStateFlow(false)
        val running: StateFlow<Boolean> = _running.asStateFlow()

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, AlertsService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, AlertsService::class.java))
        }

        private fun channels(context: Context) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannels(
                listOf(
                    NotificationChannel(LIVE_CHANNEL, "Live alerts", NotificationManager.IMPORTANCE_LOW),
                    NotificationChannel(ALERTS_CHANNEL, "Alerts", NotificationManager.IMPORTANCE_HIGH),
                ),
            )
        }
    }
}
