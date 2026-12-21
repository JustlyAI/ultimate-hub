package dev.ultimatehub.android.ui

import android.Manifest
import android.content.pm.PackageManager
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import dev.ultimatehub.android.alerts.AlertsService
import dev.ultimatehub.android.host.HostView
import dev.ultimatehub.android.host.Link
import dev.ultimatehub.android.host.PageTarget
import dev.ultimatehub.android.hub.InboxItem
import dev.ultimatehub.android.hub.ProjectKey
import dev.ultimatehub.android.hub.Row
import dev.ultimatehub.android.hub.StatusKind
import dev.ultimatehub.android.hub.inbox
import dev.ultimatehub.android.hub.sections

enum class HubTab { Projects, NeedsYou }

class HubActions(
    val open: (ProjectKey, PageTarget) -> Unit,
    val openBeside: ((ProjectKey) -> Unit)?,
    val addHost: () -> Unit,
    val retry: (String) -> Unit,
    val remove: (HostView) -> Unit,
    val hide: (() -> Unit)?,
)

@Composable
fun HubPanel(
    rows: List<Row>,
    hosts: List<HostView>,
    now: Long,
    query: String,
    onQuery: (String) -> Unit,
    tab: HubTab,
    onTab: (HubTab) -> Unit,
    actions: HubActions,
    modifier: Modifier = Modifier,
) {
    val questions = inbox(rows)
    Column(modifier) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Ultimate Hub",
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            actions.hide?.let { TextButton(onClick = it) { Text("Hide") } }
        }
        OutlinedTextField(
            value = query,
            onValueChange = onQuery,
            label = { Text("Search") },
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        )
        PrimaryTabRow(selectedTabIndex = tab.ordinal) {
            Tab(selected = tab == HubTab.Projects, onClick = { onTab(HubTab.Projects) }, text = { Text("Projects") })
            Tab(
                selected = tab == HubTab.NeedsYou,
                onClick = { onTab(HubTab.NeedsYou) },
                text = { Text(if (questions.isEmpty()) "Needs you" else "Needs you (${questions.size})") },
            )
        }
        LazyColumn(Modifier.weight(1f)) {
            when (tab) {
                HubTab.Projects -> projects(rows, hosts, now, query, actions)
                HubTab.NeedsYou -> questions(questions, now, actions)
            }
        }
    }
}

private fun LazyListScope.projects(rows: List<Row>, hosts: List<HostView>, now: Long, query: String, actions: HubActions) {
    sections(rows, query).forEach { (kind, sectionRows) ->
        item(key = "section-$kind") { SectionHeader("${kind.label} (${sectionRows.size})") }
        items(sectionRows, key = { it.key.toString() }) { row -> ProjectRow(row, actions) }
    }
    item(key = "hosts") { SectionHeader("Hosts") }
    items(hosts, key = { "host-${it.record.hostId}" }) { host -> HostRow(host, now, actions) }
    item(key = "add") {
        OutlinedButton(onClick = actions.addHost, modifier = Modifier.padding(16.dp)) { Text("Add host") }
    }
    item(key = "alerts") { LiveAlertsRow() }
}

private fun LazyListScope.questions(questions: List<InboxItem>, now: Long, actions: HubActions) {
    if (questions.isEmpty()) {
        item { Text("No open questions", modifier = Modifier.padding(16.dp)) }
        return
    }
    items(questions, key = { "${it.key}/${it.question.questionId}" }) { item ->
        val target = PageTarget.Question(item.question.conversationId, item.question.questionId)
        ListItem(
            supportingContent = {
                Text("${item.hostName} · conversation ${item.question.conversationId} · ${ago(item.question.at, now)}")
            },
            modifier = Modifier.clickable(onClickLabel = "Open question") { actions.open(item.key, target) },
        ) { Text(item.projectName) }
    }
}

@Composable
private fun SectionHeader(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp).semantics { heading() },
    )
}

@Composable
private fun ProjectRow(row: Row, actions: HubActions) {
    val project = row.project
    val questions = project.questions.size
    val details = listOfNotNull(
        row.hostName,
        project.folder.takeIf { it != project.name },
        project.group,
        row.presence.label,
        if (questions > 0) if (questions == 1) "1 question" else "$questions questions" else null,
    ).joinToString(" · ")
    ListItem(
        supportingContent = { Text(details) },
        leadingContent = { StatusGlyph(row.kind) },
        trailingContent = actions.openBeside?.let { beside ->
            {
                TextButton(
                    onClick = { beside(row.key) },
                    modifier = Modifier.semantics { contentDescription = "Open ${project.name} beside" },
                ) { Text("Beside") }
            }
        },
        modifier = Modifier
            .clickable(onClickLabel = "Open") { actions.open(row.key, PageTarget.Project) }
            .semantics { stateDescription = row.kind.label },
    ) { Text(project.name) }
}

/** A shape cue for each kind, so that status never depends on color alone. */
@Composable
private fun StatusGlyph(kind: StatusKind) {
    val (glyph, color) = when (kind) {
        StatusKind.NeedsYou -> "?" to MaterialTheme.colorScheme.tertiary
        StatusKind.Failed -> "!" to MaterialTheme.colorScheme.error
        StatusKind.Working -> "…" to MaterialTheme.colorScheme.primary
        StatusKind.Done -> "✓" to MaterialTheme.colorScheme.secondary
        StatusKind.Idle -> "–" to MaterialTheme.colorScheme.outline
        StatusKind.Unknown -> "·" to MaterialTheme.colorScheme.outlineVariant
    }
    Box(
        Modifier.size(32.dp).background(color, CircleShape).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, color = Color.White, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun HostRow(host: HostView, now: Long, actions: HubActions) {
    val count = host.snapshot?.projects?.size
    val inventory = when (count) {
        null -> "no inventory yet"
        0 -> "no projects"
        1 -> "1 project"
        else -> "$count projects"
    }
    val link = when (host.link) {
        Link.Connecting -> "Connecting"
        Link.Online -> if (host.snapshot?.fresh == false) "Online, scan failed" else "Online"
        Link.Offline -> host.lastContactAt?.let { "Offline, last contact ${ago(it, now)}" } ?: "Offline"
        Link.NeedsUnlock -> "Needs unlock"
        Link.Denied -> "Denied. This Host may have revoked this device."
    }
    ListItem(
        supportingContent = { Text("$link · $inventory") },
        trailingContent = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (host.link == Link.Offline || host.link == Link.Denied) {
                    TextButton(onClick = { actions.retry(host.record.hostId) }) { Text("Retry") }
                }
                TextButton(onClick = { actions.remove(host) }) { Text("Remove") }
            }
        },
    ) { Text(host.record.name) }
}

@Composable
private fun LiveAlertsRow() {
    val context = LocalContext.current
    val running by AlertsService.running.collectAsState()
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) AlertsService.start(context)
    }
    val toggle = { on: Boolean ->
        when {
            !on -> AlertsService.stop(context)
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED -> AlertsService.start(context)
            else -> permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    ListItem(
        trailingContent = { Switch(checked = running, onCheckedChange = null) },
        modifier = Modifier.toggleable(value = running, role = Role.Switch, onValueChange = toggle),
    ) { Text("Live alerts") }
}

private fun ago(at: Long, now: Long): String =
    DateUtils.getRelativeTimeSpanString(at, now, DateUtils.MINUTE_IN_MILLIS).toString()
