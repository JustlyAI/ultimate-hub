# Ultimate Hub for Android v0.1

**Status:** Proposed release specification · **Target:** A privately signed APK for a foldable Android phone, a per-machine UH Host, and the Mac changes needed for continuity.

## 1. Release goal

Open one app and see the Ultimates on all enrolled machines, including those inside sandboxes. Start work on the Mac, answer a question on the folded phone, unfold it to compare two projects, and return to the Mac without copying a conversation or starting a second agent.

The phone connects to each machine over Tailscale. It does not depend on a primary Mac, a running Electron window, a public endpoint, or a cloud database. A machine must be awake and reachable to use its projects. Loss of one machine must not interrupt any other machine.

**All features below are in v0.1.** The milestones are testable builds, not cuts to release scope. The first build must prove access to a guarded sandbox before the team builds the full UI.

### The release demonstration

1. Start an Ultimate on Mac A and a guarded sandbox on Mac B. Leave a third project running under Linux or WSL. Open UH on the phone. No per-project setup is necessary.
2. Send a prompt from the Mac. On the locked phone, receive a generic alert. Unlock UH and go directly to the waiting question. Answer it once. Verify that the Mac shows the answer and both inboxes clear.
3. Unfold the phone. Put two projects side by side. Dictate a draft in one and review a file in the other. Fold, change from Wi-Fi to cellular, reopen, and resume the draft.
4. Put Mac A to sleep. Keep working on Mac B. Restart its sandbox on a different port. Verify the tab, favorite, group and conversation still refer to the same project. Wake Mac A and verify recovery without duplicate rows.
5. Revoke the phone on each enrolled Host. Verify that it loses access to pages, live streams, terminal sessions and controls, including sessions that were open at revocation. Repeat with tailnet device removal alone.

## 2. What to build

```text
Android (Kotlin + Compose + WebView)     Mac (Electron)
                 │                         │
                 └──── enrolled clients ────┘
                              │
                independent connections over Tailscale
                 ┌────────────┼────────────┐
             UH Host A    UH Host B    UH Host C
                macOS        macOS      Linux / WSL
                 │            │            │
             Ultimate     launcher      Ultimate
                              │
                           sandbox
```

| Component | Responsibility |
| --- | --- |
| Android app, `android/` | Native Hub navigation, device unlock, host connections, inbox, notifications, two page panes, sharing and terminal. Use Kotlin, Jetpack Compose and Android adaptive layout APIs. Use DataStore for small preferences, Room for structured local records and Android Keystore for device credentials. |
| UH Host, `src/host/` | A headless Node 26 user service on each machine. Own discovery, status collection, authorization, session routing, lifecycle operations and PTYs. Run independently of Electron under `launchd` or `systemd --user`. Run inside the relevant Linux environment for WSL; prove the tailnet route to it. No native Windows service is required. |
| Shared UH rules | Keep Ultimate file formats, local process checks and API access in [ultimate.ts](../src/main/ultimate.ts). Separate macOS and Linux process proofs there. Keep tab behavior in [tabs.ts](../src/shared/tabs.ts). Use shared TypeScript rules on the Host and Mac; supply JSON examples and expected results for Kotlin tests. Do not embed Node in the APK. |
| Mac integration | Connect to the same Host inventory and preferences as Android. Keep standalone local use available without installing Host. When paired, use one authority per project for lifecycle and settings. Do not let Electron and Host both signal a process or write the same state file. |
| Ultimate | Remains the agent, conversation store and page UI. Open its own responsive page in a top-level WebView. Do not rebuild chat, stream a desktop, fork Ultimate, or read its database. |

The existing [CLI](../docs/cli-contract.md) remains local, JSON-based and network-listener-free. Reuse its underlying operations where appropriate. Do not expose the CLI, a general shell command endpoint, or the filesystem as the mobile API.

## 3. Prove access first

Use a separate test clone, temporary homes, synthetic projects and a scripted model. Record Android, WebView, Ultimate, host OS and Tailscale versions. Test on the actual foldable, not just an emulator.

| Fixture | What the proof must establish |
| --- | --- |
| Ordinary Ultimate on each of two Macs | Open Ultimate's own Tailscale HTTPS URL in a WebView. Check login admission, its mobile layout, streaming, uploads and cross-project navigation. Repeat with the same local port on both machines. |
| Ordinary sandbox | Discover the launcher and prove the forwarded destination. Open the complete page without putting a tailnet node or credentials in the guest. |
| Guarded sandbox with a test security policy equivalent to Maite | Prove status, page load, live events, submit, question answer, file handling and revocation with the guard enabled. A status response alone is not a pass. |
| Linux or WSL | Verify user, process start, listening socket and connected peer checks on this OS. Test restart and a stale lock. Do not rely on the macOS `lsof` output format. |

For each route, send a prompt, background the app, change networks during streaming, reconnect and verify the final answer once. Also prove that session isolation and device revocation hold. Record the supported route per fixture, any required extension interface and test evidence in `docs/android-connectivity.md` during implementation.

### Page routing decision

- Prefer Ultimate's built-in Tailscale extension for direct HTTPS access **only** if the operator's grants, Ultimate's login allowlist and device policy enforce both Host unpairing and tailnet device revocation, including existing streams. A UH pairing does not secure an independently served URL. Test access outside UH as well. Do not independently publish a protected instance just to make it appear in Android.
- Otherwise use a Host-managed page session. Give each project an isolated HTTPS origin and browser storage context, separate from the Host control origin. Authenticate the device before serving any page. Bind the session to one enrollment, project and live instance. Support assets, uploads, event streams, WebSocket upgrades where used, and relative navigation. Test that cookies, storage and service workers cannot cross projects, including when a port is reused. Different ports alone do not isolate cookies.
- Preserve Ultimate's origin, navigation, request and extension checks. Use a supported remote origin or an explicitly approved integration with the guard. Do not disguise arbitrary remote traffic as trusted local browser traffic, inject `uh.token` into a page, turn off a check or build a general URL proxy. A token for status does not grant web access.
- If a route cannot meet those conditions, show **Access unavailable** with a reason. Stop that workstream and specify the required upstream or guard change for review. A guarded fixture that cannot open blocks release. Do not silently omit it.

Ultimate's built-in project list can supply hints. It is not proof of a sandbox, process, identity or permission. Do not assume its browser push subscriptions work in Android WebView.

## 4. Enrollment and security

Host is **opt-in**. Today [UH opens no port](../SECURITY.md). Keep that true for the desktop app and CLI. Document Host as a new trust boundary before enabling it. Install as the project owner, never root. Serve authenticated HTTPS on the tailnet only. Use Tailscale Serve or a verified tailnet-only listener. No Funnel, public fallback, LAN listener or in-app VPN.

1. The owner enables Host locally, selects allowed projects and capabilities, and displays a short-lived, single-use pairing QR code. Support manual code entry. The code identifies the Host and pairing challenge, not a reusable credential.
2. Android verifies the HTTPS identity. Host verifies the tailnet user and device through a trusted Tailscale identity source, not caller-supplied headers. The owner confirms the device and requested capabilities on that machine. Reject expired, replayed or mismatched attempts.
3. Register a device-bound key using maintained platform authentication libraries. Keep private keys in Keystore. Use short-lived, revocable sessions. Separate inventory, page access, handoff, lifecycle and **terminal** permissions. Scope them to projects. Default lifecycle and terminal to off. An authorized Ultimate page can itself run agent tools; disabling the terminal does not make that page read-only.
4. Check authorization on every operation and stream renewal. Restrict network grants to approved devices and ports. Provide local list/revoke commands on every Host and a lost-device procedure that removes the phone from the tailnet. Revoke active streams and browser grants, not just future sign-ins. An offline client must reauthorize before reconnecting.

Use `BiometricPrompt` on entry and after device lock or the configured inactivity timeout. Hide sensitive content in Recents and on the lock screen. Require fresh authentication before terminal access or a destructive action. On lock, cover panes and disconnect interactive input. Background monitoring may receive only the minimal alert signal.

Disable Android backup and device transfer for app data. Encrypt sensitive local records with Keystore-backed keys. Do not log prompts, answers, terminal traffic, tokens, file contents, project paths or pairing codes. Keep a local audit of time, device ID, opaque project ID, operation and result. Clear local grants, protected browser data, temporary files and notifications on unpair. Do not claim remote erasure of an offline phone.

## 5. Discovery, identity and Host contract

Enroll once per machine. Host discovers existing and newly launched Ultimates from proven local and [sandbox locks](../docs/sandbox.md), not a scan of tailnet ports. Apply [launcher labels](../docs/labels.md) once. Preserve UH's duplicate-lock rules. For a guarded project apply the [token and connection proof](../docs/cli-contract.md#per-instance-access-token) on the owning machine. Never send tokens, restart commands or launcher arguments to Android.

- `hostId`: persistent random installation ID, independent of DNS name and IP.
- `projectId`: persistent opaque ID assigned on the owning Host to the canonical project root. The pair `(hostId, projectId)` identifies a tab. Neither port, display name nor PID is an identity.
- `generation`: changes on process or launcher replacement. Bind page grants, actions and streams to it. Reject stale actions and resolve a new route before reopening. Do not restore drafts into a different project or replacement conversation store.
- `conversationId` and `questionId`: Ultimate's stable identifiers within the project and its conversation store. Never match a question by text or list position. Confirm these identifiers in the proof build.

An existing `bin/remote-ultimate` tunnel represents a connection, not a second owner. Prefer the origin Host when an explicit mapping proves both entries refer to one project. Never merge by name or port. Without proof, label the connection separately. Pause or Close on that row disconnects the tunnel, **not** the remote Ultimate. A guarded tunnel without a proven forwarder cannot receive a token.

### Proposed v1 interface

Use versioned HTTPS JSON for control, server-sent events for inventory changes, and a separately authorized WebSocket for each PTY. These are new Host operations, not existing Ultimate endpoints. Publish request, response and error fixtures for both clients before parallel implementation.

| Operation under `/v1` | Required behavior |
| --- | --- |
| `GET /snapshot` | Return host ID, protocol version, revision, freshness, authorized projects, labels, searchable folder label, generation, runtime state, status counts, observation time and available actions. No raw lock data. |
| `GET /events` | Stream ordered changes with revision IDs and heartbeats. Resume from last revision or request a full snapshot on a gap or Host restart. Never apply an old event to a new generation. |
| `GET /questions` | Return authorized open question references, conversation references and times. Fetch sensitive detail only after unlock. Distinguish no questions from unavailable data. |
| `POST /projects/{id}/session` | Check generation and access. Issue a scoped page session and validated destination for a project, conversation or question. Never accept an arbitrary URL. Keep credentials out of URLs and logs. |
| `GET/PUT /preferences` and `GET/PUT /projects/{id}/handoff` | Read or conditionally update versioned records. Reject stale revisions. Never include launcher state in preferences. |
| `POST /projects/{id}/actions` and `GET /operations/{id}` | Start, pause, play or close by authorized ID. Supply expected generation or stopped-record revision and unique operation ID. Return progress and final outcome. |
| `GET /launch-profiles` | Return only approved, authorized start targets and their display labels, including eligible projects that have never run. Resolve paths and commands on the Host. |
| `POST /projects/{id}/terminal` | After separate authorization issue a single-use attach grant. Support bounded output, resize, input, detach and explicit end. |

Return distinct errors for denial, stale identity, conflict, unsupported capability, unreachable instance and uncertain outcome. On a lost response, reconcile by operation ID before permitting another write. Never replay keystrokes, submissions, answers or process signals on reconnect. An ambiguous page submission requires checking the conversation, not automatic resubmission.

Scan about every two seconds and collect status every five seconds while observed. Poll once per Host, not per open pane. On transport loss mark that machine offline, show last contact and disable its actions. Reconnect independently with jittered backoff capped at 30 seconds; retry immediately on network change or foreground entry. Keep the last inventory distinct from an authoritative empty result. Expire status after 60 seconds. Never report a connection failure as an agent failure.

## 6. Android interaction contract

### Hub and pages

- Show **Needs You, Failed, Working, Done, Idle, Unknown** in Mac order. Match the reducer's precedence, derived Done and acknowledgement rules. Show the host and a sandbox or tunnel marker. Distinguish offline, paused and starting from agent status.
- Support rename, groups, collapse, favorites, drag reorder, move, search by name, folder, group or host, and a recent-project switcher. Favorites are references, not additional sessions. Include accessible alternatives to drag and swipe.
- Select a tab to open Ultimate's own page, including conversations, files, tools, extensions and streaming. Route known cross-project links to the correct tab and preserve validated conversation targets. Open unrelated HTTPS links in the system browser. Reject untrusted intent, file and script navigation. Never expose a broad native JavaScript bridge.
- Keep a WebView only for each visible pane, with a bounded recent cache if measurements justify it. Android may kill a renderer. Restore from the saved project, conversation and anchor after reauthorization. Do not keep one live browser for every tab.

| Available space | Layout and controls |
| --- | --- |
| Compact / folded | Full-screen active Ultimate. Hub button and edge gesture open the drawer. Show the Needs You count even when closed. Swipe on Hub chrome to switch recent projects without intercepting page gestures or Android Back. |
| Expanded / unfolded | Persistent resizable sidebar or narrow status rail. Show one page by default. **Open beside** puts a different project in a second independently scrollable pane. Support swap, divider resize, focus and return to one pane. |
| Resize, rotation, hinge, multi-window or keyboard | Adapt to available width and hinge bounds, not model name. Keep controls clear of the hinge and input method. If two usable panes no longer fit, keep the focused one and remember the other for expansion. Never reload solely because the posture changed. |

Back dismisses an overlay first, then follows page history within the project, then returns to Hub. Support keyboard search (`Ctrl+Shift+F`), numbered tab selection (`Ctrl+1…9`), terminal (Ctrl + backtick) and Escape. Preserve text selection, keyboard focus, font scaling, TalkBack labels, non-color status cues and touch targets of at least 48 dp.

### Needs You and notifications

Aggregate actual open question cards from all authorized Hosts. Count questions separately from waiting projects. Show host, project, conversation and time after unlock. Tap to open the exact live card. Use Ultimate's answer action through its page, not `uh send`, which sends a new prompt. Recheck before answering. If another device answered, show the resolved conversation and remove the pending item.

Use native Android notification channels for questions, failures and optional completions. Deduplicate by event identity. Default to generic text with no project name or message. A tap unlocks UH, checks authorization and freshness and then opens the target. Clear resolved items on all connected clients. Do not offer lock-screen approvals.

Provide a user-started **Live alerts** mode over the tailnet with a visible ongoing notification and Stop action. Give this mode a separate, revocable subscription that carries only opaque event IDs and event types. Resolve the target after unlock. Do not keep a full page or inventory session alive to receive alerts. Verify that the foreground service use and type are permitted on the target Android release, including timeout and battery limits. Test screen-off delivery. When it cannot run, show monitoring as suspended and reconcile on resume or permitted scheduled work. Never promise instant delivery after force-stop, during an outage or under OS suspension. No public push relay. If the target OS prevents sustained live alerts, review the transport before release rather than claiming periodic polling is live.

### Dictation and sharing

Support on-device voice dictation into an editable draft. Ask for microphone permission only on use. Do not send audio to a cloud recognizer by default. If local recognition is unavailable, explain why and retain typed input. Register Android share targets for text, links, images and documents. Require explicit project and conversation selection, a preview and confirmation. Use scoped content URI grants, enforce type and size limits, handle cancellation and clean temporary copies. No auto-send. Verify that a share cannot land in the other pane when focus changes.

## 7. Continuity and ownership

| Data | Authority and behavior |
| --- | --- |
| Conversations, tasks, history, answers and ongoing work | Ultimate on its original host. Clients reconnect to it. No transcript replication or local offline send queue. |
| Names, favorites, groups, membership and order | Versioned UH preferences shared by Mac and Android. Store each project's fields on its owning Host. Give groups stable IDs and sortable positions. Replicate group definitions and order through paired clients to participating Hosts, without copying project lists to unrelated machines. |
| Selected conversation, scroll anchor and draft | Save per project and conversation. Preserve local state across posture, pane switches and renderer death. Provide **Continue from Mac/phone** to restore a message anchor and explicitly transfer an unsent draft. Never move another active client's focus. |
| Layout, zoom, recent tabs and notification settings | Per device. The folded phone need not use the Mac sidebar width or selected tab. |
| Process and launcher state | Owning Host only. Keep separate from synced preferences and browser data. |

Initialize the paired Mac's preferences from its existing [saved tabs](../src/main/saved.ts) without exporting local paths or restart records. Use conditional revisions for writes. Persist pending preference edits locally, retry on reconnect and reconcile disjoint fields. For conflicting edits to the same field, show both values and require a choice. Keep group deletion records until all participating Hosts acknowledge them. A returning machine must not recreate a deleted group.

Draft handoff is opt-in per project. Use an approved, origin-scoped Ultimate integration for draft text, attachment references, selected conversation and a stable message anchor. Prove it on both clients. Do not scrape the DOM, copy an entire browser profile or assume local storage follows a port change. Use an encrypted, short-lived handoff record on the owning Host. Delete it after confirmed import or expiry. Confirm attachment transfer separately. If both clients have drafts, preserve both until the user chooses. Never send a draft as part of handoff. A missing integration is a dependency to resolve before release, not an excuse to lose drafts.

## 8. Lifecycle and terminal

Reuse [lifecycle.ts](../src/main/lifecycle.ts) and the [sandbox contract](../docs/sandbox.md). Show controls only for authorized operations and explain why an unavailable operation is disabled. The confirmation names the host, project, environment and effect on active work.

- **Start:** choose a Host and a locally approved project or launch profile. The phone cannot supply a path, command, environment, PID or port. A protected project must use its designated launcher, never a generic Ultimate start.
- **Pause / Play:** record the verified restart method before stopping. Refuse Pause if no safe restart exists. Signal only the proven supervisor or launcher. Play uses the saved method once. Verify the new generation before attaching.
- **Close:** distinguish stopping the project from disconnecting a tunnel, hiding a pane and ending a shell. Serialize operations per project. Recheck ownership and generation immediately before acting. A timeout is not permission to signal again.
- **Terminal:** provide a resizable panel with one Host-owned PTY per authorized project session. Label its actual machine and execution environment. Use the approved project working directory. For a sandbox, require an approved guest terminal entry; never substitute a host shell. Do not expose a shell in a tunnel's placeholder folder as the remote terminal. Support hardware keys, Ctrl/Esc/Tab, selection, paste confirmation and resize. Detach on transient loss; resume only for the same authorized device and generation within five minutes. End on explicit close, expiry, revocation or project removal. Never log terminal data.

## 9. Build sequence and release checks

Each step must leave a working build. Use the preceding step's proof as the entry condition for the next.

| Step | Deliverable | Exit check |
| --- | --- | --- |
| 0. Connectivity | Minimal WebView and Host test harness | Complete §3, including a real guarded test sandbox. Prove the interfaces for question links, handoff, attachments and background alerts. Record decisions and blockers. |
| 1. Single project | Signed development APK, enrollment, unlock, one page and adaptive shell | Send, stream, switch posture and recover without losing a draft. Denied devices cannot read the project. |
| 2. Fleet | Host services, shared inventory rules, events and multi-host UI | Two Macs and Linux/WSL appear together. One sleeping Host cannot delay another. Same ports and names remain distinct. |
| 3. Protected projects | Production page routing, sandbox verification and revocation | Repeat the guarded proof with final authentication. Reject stale listeners, wrong owners, unapproved origins and revoked devices. |
| 4. Continuity | Mac client, groups, favorites, search, draft handoff and split view | Confirm cross-device edits, conflict handling, port changes, two live panes and renderer recovery. |
| 5. Mobile workflow | Unified inbox, deep links, alerts, dictation and sharing | Answer from the folded phone, reconcile on Mac, test duplicate alerts and permission denial. |
| 6. Operations | Start, pause, play, close and terminal | Exercise every allowed and refused transition, including tunnel semantics, dropped replies and active revocation. |
| 7. Release | Private release APK, Host packages, Mac build and operating instructions | Pass the release demonstration and checks below. Install an update with the same signing identity without losing enrollment. |

### Required evidence

- **Automated:** Host unit and integration tests with fake clocks, temporary locks, controlled process replacement and scripted Ultimates. Shared fixtures for status, grouping, identity, revision conflicts and event replay. Android JVM tests and Compose/WebView instrumented tests for navigation, process death, deep links and permission failures.
- **Regression:** Follow [AGENTS.md](../AGENTS.md) and [CONTRIBUTING.md](../CONTRIBUTING.md). On macOS run `pnpm typecheck`, `pnpm test`, `pnpm dist`, `pnpm -s verify:uh` and `pnpm -s verify` with isolated fixtures. Run separate Linux/WSL Host tests. Document Gradle wrapper commands for lint, unit tests, connected tests and release assembly.
- **Device:** Test on the target foldable, outer and inner displays, with a hardware keyboard, screen lock, Wi-Fi/cellular transitions, tailnet down, host sleep, renderer kill and Android battery restrictions. Include a two-pane run while another Host is unreachable.
- **Performance:** With 30 running projects across three Hosts on a healthy tailnet, display cached navigation after unlock within one second, discover a new project within five seconds and show a changed status within ten seconds in at least 19 of 20 trials. Measure cold page load separately. Verify browser count stays bounded after cycling through every tab. Record alert latency with screen on and off, and battery use over an eight-hour monitoring run.
- **Security:** Verify no public or LAN access, expired pairing rejection, device removal, cross-project isolation, denied terminal access, no credential delivery to a replacement listener, no sensitive notifications or logs and no backup leakage. On Host revocation, close active streams within five seconds on a healthy network and deny reopen. On loss of trusted identity, fail closed. Record tailnet removal propagation time separately. Update `SECURITY.md` and document the exact trust boundaries before shipping.
- **Operations:** Supply reproducible builds, checksums, signing-key custody outside Git, install/update/uninstall instructions for each Host OS, device pairing and lost-phone revocation, and recovery instructions for suspended alerts and offline Hosts. Use only synthetic data in screenshots and reports.

Release v0.1 only after the full demonstration passes. A build that lists projects but cannot safely open the guarded sandbox, restore work or deliver the tested alert workflow is a prototype.
