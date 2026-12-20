package dev.ultimatehub.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.setValue
import dev.ultimatehub.android.UhApp
import dev.ultimatehub.android.host.ErrorCode
import dev.ultimatehub.android.host.HostError
import dev.ultimatehub.android.host.PageTarget
import dev.ultimatehub.android.hub.ProjectKey
import dev.ultimatehub.android.nav.Navigation
import java.io.IOException
import javax.net.ssl.SSLException
import kotlinx.coroutines.CoroutineScope

/**
 * The open page panes: none, one, or two side by side. A compact window shows only the focused pane, and
 * keeps the other to show again when the window is wide.
 */
class Shell(private val app: UhApp, private val scope: CoroutineScope, private val openBrowser: (String) -> Unit) {
    val panes = mutableStateListOf<Pane>()
    var focused by mutableIntStateOf(0)
    var split by mutableFloatStateOf(0.5f)

    val focusedPane: Pane? get() = panes.getOrNull(focused)

    /** Shows the project in the focused pane, or focuses the pane that already shows it. */
    fun open(key: ProjectKey, target: PageTarget = PageTarget.Project) {
        val shown = panes.indexOfFirst { it.key == key }
        if (shown >= 0) {
            focused = shown
            if (target != PageTarget.Project) panes[shown].load(target)
            return
        }
        if (panes.isEmpty()) {
            panes.add(pane(key, target))
            focused = 0
        } else {
            replace(focused, key, target)
        }
    }

    /** Shows the project in the second pane, and focuses it. */
    fun openBeside(key: ProjectKey) {
        if (panes.isEmpty() || panes.any { it.key == key }) return open(key)
        if (panes.size == 1) panes.add(pane(key, PageTarget.Project)) else replace(1 - focused, key, PageTarget.Project)
        focused = panes.indexOfFirst { it.key == key }
    }

    fun swap() {
        if (panes.size != 2) return
        val first = panes[0]
        panes[0] = panes[1]
        panes[1] = first
        focused = 1 - focused
    }

    fun close(pane: Pane) {
        pane.destroy()
        panes.remove(pane)
        focused = 0
    }

    fun closeHost(hostId: String) {
        panes.filter { it.key.hostId == hostId }.forEach(::close)
        deleteProfiles(hostId)
    }

    private fun replace(index: Int, key: ProjectKey, target: PageTarget) {
        panes[index].destroy()
        panes[index] = pane(key, target)
    }

    private fun pane(key: ProjectKey, target: PageTarget) = Pane(key, target, app, scope) { decision ->
        when (decision) {
            is Navigation.Open -> open(decision.key, decision.target)
            is Navigation.Browser -> openBrowser(decision.url)
            Navigation.Stay, Navigation.Block -> Unit
        }
    }
}

/** A short message for an error, with no token, path or page content in it. */
fun describe(e: Throwable): String = when (e) {
    is HostError -> when (e.code) {
        null -> "The Host answered with HTTP ${e.http}."
        ErrorCode.Invalid -> "The Host did not accept the request."
        ErrorCode.Unauthenticated -> "The session ended. Try again."
        ErrorCode.Denied -> "This Host denied this device. It may have revoked it."
        ErrorCode.NotFound -> "The Host has no such item."
        ErrorCode.Stale -> "The project restarted. Try again."
        ErrorCode.Conflict -> "Another operation on this project is in progress."
        ErrorCode.Expired -> "The code is used or expired. Show a new one on the Host."
        ErrorCode.Unsupported -> "This Host does not offer that."
        ErrorCode.Unreachable -> "The project's Ultimate did not answer."
        ErrorCode.Uncertain -> "The Host cannot say whether it worked."
    }
    is SSLException -> "The Host's certificate is not valid."
    is IOException -> "Cannot reach the Host."
    else -> e.message ?: "Something went wrong."
}
