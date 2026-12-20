package dev.ultimatehub.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.window.core.layout.WindowSizeClass
import dev.ultimatehub.android.PageUnavailable
import dev.ultimatehub.android.UhApp
import dev.ultimatehub.android.host.ErrorCode
import dev.ultimatehub.android.host.HostError
import dev.ultimatehub.android.host.HostView
import dev.ultimatehub.android.hub.ProjectKey
import dev.ultimatehub.android.hub.inbox
import dev.ultimatehub.android.hub.rows
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val SPLIT_MIN = 0.25f
private const val SPLIT_MAX = 0.75f

/** An alert notification that was tapped: the Host and the opaque alert ID. */
data class PendingAlert(val hostId: String, val alertId: String)

@Composable
fun App(app: UhApp, shell: Shell, pendingAlert: MutableState<PendingAlert?>, canUnlock: Boolean, onUnlock: () -> Unit) {
    val scope = rememberCoroutineScope()
    val locked by app.locked.collectAsStateWithLifecycle()
    val keyExpired by app.keyExpired.collectAsStateWithLifecycle()
    val hosts by app.hub.hosts.collectAsStateWithLifecycle()
    val seen by app.hub.seen.collectAsStateWithLifecycle()
    // Status ages out after 60 seconds even when no snapshot arrives, so the rows need a clock.
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(5_000)
            value = System.currentTimeMillis()
        }
    }
    val rows = remember(hosts, seen, now) { rows(hosts.values, seen, now) }
    val questionCount = inbox(rows).size
    val wide = currentWindowAdaptiveInfoV2().windowSizeClass
        .isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_MEDIUM_LOWER_BOUND)
    val visible = if (wide) shell.panes.toList() else listOfNotNull(shell.focusedPane)

    var query by rememberSaveable { mutableStateOf("") }
    var tab by rememberSaveable { mutableStateOf(HubTab.Projects) }
    var sidebar by rememberSaveable { mutableStateOf(true) }
    var adding by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<HostView?>(null) }
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val snackbar = remember { SnackbarHostState() }

    LaunchedEffect(visible) { shell.panes.filter { it !in visible }.forEach { it.destroy() } }
    LaunchedEffect(visible.map { it.key }, hosts, locked) { if (!locked) app.hub.markSeen(visible.map { it.key }) }
    LaunchedEffect(locked, pendingAlert.value) {
        val alert = pendingAlert.value ?: return@LaunchedEffect
        if (locked) return@LaunchedEffect
        pendingAlert.value = null
        val message = openAlert(app, shell, alert)
        if (message != null) snackbar.showSnackbar(message)
    }

    val actions = HubActions(
        open = { key, target ->
            shell.open(key, target)
            scope.launch { drawer.close() }
        },
        openBeside = if (wide) shell::openBeside else null,
        addHost = { adding = true },
        retry = app.hub::reconnect,
        remove = { removing = it },
        hide = if (wide) ({ sidebar = false }) else null,
    )
    val hub: @Composable (Modifier) -> Unit = { modifier ->
        HubPanel(rows, hosts.values.toList(), now, query, { query = it }, tab, { tab = it }, actions, modifier)
    }

    BackHandler(enabled = drawer.isOpen || shell.focusedPane?.canGoBack == true || (!wide && shell.panes.isNotEmpty())) {
        val pane = shell.focusedPane
        when {
            drawer.isOpen -> scope.launch { drawer.close() }
            pane?.canGoBack == true -> pane.goBack()
            pane != null -> shell.close(pane)
        }
    }

    Surface(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().safeDrawingPadding()) {
            Column(Modifier.fillMaxSize().then(if (locked) Modifier.clearAndSetSemantics {} else Modifier)) {
                if (keyExpired) RefreshBar(onUnlock)
                if (wide) {
                    Row(Modifier.weight(1f)) {
                        if (sidebar) {
                            hub(Modifier.width(320.dp).fillMaxHeight())
                        } else {
                            HubButton(questionCount, Modifier.padding(4.dp)) { sidebar = true }
                        }
                        VerticalDivider()
                        Panes(app, shell, hosts, locked, Modifier.weight(1f))
                    }
                } else {
                    ModalNavigationDrawer(
                        modifier = Modifier.weight(1f),
                        drawerState = drawer,
                        gesturesEnabled = drawer.isOpen,
                        drawerContent = { ModalDrawerSheet { hub(Modifier.fillMaxSize()) } },
                    ) {
                        val pane = shell.focusedPane
                        if (pane == null) {
                            hub(Modifier.fillMaxSize())
                        } else {
                            Column(Modifier.fillMaxSize()) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    HubButton(questionCount) { scope.launch { drawer.open() } }
                                    PaneTitle(app, pane.key, Modifier.weight(1f))
                                }
                                key(pane) { PaneView(pane, hosts.generation(pane.key), hosts[pane.key.hostId]?.snapshot?.boot, locked, Modifier.weight(1f)) }
                            }
                        }
                    }
                }
            }
            if (locked) LockCover(canUnlock, onUnlock)
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter))
        }
    }

    if (adding) PairDialog(onDone = { adding = false })
    removing?.let { host ->
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text("Remove ${host.record.name}?") },
            text = { Text("This device forgets the Host and its pages. Revoke it on the Host too.") },
            confirmButton = {
                TextButton(onClick = {
                    removing = null
                    shell.closeHost(host.record.hostId)
                    scope.launch { app.hub.removeHost(host.record.hostId) }
                }) { Text("Remove") }
            },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("Cancel") } },
        )
    }
}

/** Opens the target of a tapped alert. Returns a message when it cannot. */
private suspend fun openAlert(app: UhApp, shell: Shell, alert: PendingAlert): String? {
    // On a cold start the saved Hosts load a moment after the first frame.
    withTimeoutOrNull(5_000) { app.hub.hosts.first { alert.hostId in it } } ?: return "This Host is no longer enrolled."
    return try {
        val (key, target) = app.withUnlock { app.hub.resolveAlert(alert.hostId, alert.alertId) }
        shell.open(key, target)
        null
    } catch (e: HostError) {
        if (e.code == ErrorCode.NotFound) "That alert is already resolved." else describe(e)
    } catch (e: IOException) {
        describe(e)
    } catch (e: PageUnavailable) {
        e.message
    }
}

private fun Map<String, HostView>.generation(key: ProjectKey): String? =
    get(key.hostId)?.snapshot?.projects?.find { it.projectId == key.projectId }?.generation

@Composable
private fun HubButton(questions: Int, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val label = when (questions) {
        0 -> "Hub"
        1 -> "Hub, 1 question needs you"
        else -> "Hub, $questions questions need you"
    }
    IconButton(onClick = onClick, modifier = modifier.semantics { contentDescription = label }) {
        BadgedBox(badge = { if (questions > 0) Badge { Text("$questions") } }) {
            Icon(Icons.Default.Menu, contentDescription = null)
        }
    }
}

@Composable
private fun PaneTitle(app: UhApp, key: ProjectKey, modifier: Modifier = Modifier) {
    val hosts by app.hub.hosts.collectAsStateWithLifecycle()
    val host = hosts[key.hostId]
    val name = host?.snapshot?.projects?.find { it.projectId == key.projectId }?.name ?: "Project"
    Text(
        "$name · ${host?.record?.name.orEmpty()}",
        style = MaterialTheme.typography.titleMedium,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier.padding(horizontal = 8.dp).semantics { heading() },
    )
}

@Composable
private fun Panes(app: UhApp, shell: Shell, hosts: Map<String, HostView>, locked: Boolean, modifier: Modifier) {
    if (shell.panes.isEmpty()) {
        Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("Select a project") }
        return
    }
    BoxWithConstraints(modifier.fillMaxSize()) {
        val width = with(LocalDensity.current) { maxWidth.toPx() }
        Row(Modifier.fillMaxSize()) {
            val two = shell.panes.size == 2
            shell.panes.forEachIndexed { index, pane ->
                if (index == 1) Divider(shell, width)
                val weight = if (!two) 1f else if (index == 0) shell.split else 1 - shell.split
                key(pane) {
                    Column(
                        Modifier.weight(weight).fillMaxHeight().pointerInput(pane) {
                            // Watches touches before the page gets them, so a tap in a pane focuses it.
                            awaitPointerEventScope {
                                while (true) {
                                    awaitPointerEvent(PointerEventPass.Initial)
                                    shell.focused = shell.panes.indexOf(pane)
                                }
                            }
                        },
                    ) {
                        PaneHeader(app, shell, pane, two)
                        PaneView(pane, hosts.generation(pane.key), hosts[pane.key.hostId]?.snapshot?.boot, locked, Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun PaneHeader(app: UhApp, shell: Shell, pane: Pane, two: Boolean) {
    val focused = shell.focusedPane == pane
    val background = if (focused && two) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface
    Row(
        Modifier.fillMaxWidth().background(background).semantics {
            if (two) stateDescription = if (focused) "Focused" else "Not focused"
        },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.End,
    ) {
        PaneTitle(app, pane.key, Modifier.weight(1f))
        if (two) TextButton(onClick = shell::swap) { Text("Swap") }
        TextButton(onClick = { shell.close(pane) }) { Text("Close") }
    }
}

/** Drag to resize the panes. TalkBack users set the split as a value. */
@Composable
private fun Divider(shell: Shell, width: Float) {
    val state = rememberDraggableState { delta ->
        shell.split = (shell.split + delta / width).coerceIn(SPLIT_MIN, SPLIT_MAX)
    }
    Box(
        Modifier
            .width(48.dp)
            .fillMaxHeight()
            .draggable(state, Orientation.Horizontal)
            .semantics {
                contentDescription = "Pane divider"
                progressBarRangeInfo = ProgressBarRangeInfo(shell.split, SPLIT_MIN..SPLIT_MAX)
                setProgress { value ->
                    shell.split = value.coerceIn(SPLIT_MIN, SPLIT_MAX)
                    true
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        VerticalDivider(thickness = 4.dp)
    }
}

/** The session key needs a fresh unlock before the Hub can refresh. Pages stay in view. */
@Composable
private fun RefreshBar(onUnlock: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Unlock to refresh the Hub", modifier = Modifier.weight(1f))
            TextButton(onClick = onUnlock) { Text("Unlock") }
        }
    }
}

@Composable
private fun LockCover(canUnlock: Boolean, onUnlock: () -> Unit) {
    Surface(
        Modifier.fillMaxSize().pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) awaitPointerEvent().changes.forEach { it.consume() }
            }
        },
    ) {
        Column(
            Modifier.padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("Ultimate Hub is locked", style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            if (canUnlock) {
                Button(onClick = onUnlock) { Text("Unlock") }
            } else {
                Text("Set a screen lock on this device to use Ultimate Hub.")
            }
        }
    }
}
