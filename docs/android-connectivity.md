# Android connectivity

How the Android app reaches the Ultimates on each machine, why it goes through a UH Host, and what Ultimate must add before v0.1 can ship. The wire protocol is in [host-v1.md](host-v1.md). The release plan is [plans/uh-android-v0.1.md](../plans/uh-android-v0.1.md).

## Route

```text
Android app ── tailnet HTTPS ──> UH Host control port (4780)
     │                                 │ scans ultimate.lock, proves the listener, reads status
     │                                 ▼
     └──── tailnet HTTPS ──> UH Host page port (4781+, one for each project)
                                       │ checks cookie, device, tailnet node, generation
                                       ▼
                               Ultimate on 127.0.0.1:<lock port>
                                       │ uh-host extension admits the page origin
```

Each machine runs its own Host. The phone connects to each Host on its own, so one machine that sleeps does not delay the others.

## Page routing decision

The spec allows Ultimate's built-in Tailscale extension only if it enforces Host unpairing and tailnet device revocation, including on open streams. It does not:

- Its access rule trusts the `Tailscale-User-Login` header that `tailscale serve` adds (`extensions/tailscale/server.ts:274` in the Ultimate test clone). It knows nothing of UH pairing, so revoking the phone in UH leaves the URL open to the same tailnet user.
- It does not close open event streams when access changes. Ultimate checks admission when a request starts (`server/request-security.ts:33-61`).

So v0.1 uses a Host-managed page session:

- Each allowed project gets its own HTTPS origin on the Host. The app opens it in a WebView profile of its own (androidx.webkit `ProfileStore`), so cookies, storage and service workers never cross projects, even when a port is later reused.
- The Host checks a page cookie bound to the device, project and generation, and the caller's tailnet node, on every request. It closes the connections it carries when the device is revoked, when the tailnet identity check fails, or when the project restarts.
- Ultimate admits the page origin through `host.access.allow`. A small user extension, `uh-host`, registers the rule. Its `verify` accepts a request only when it carries the per-project secret that only the Host proxy adds. The Host strips that header from inbound traffic. Ultimate's origin, fetch-metadata and extension-action checks stay on. The proxy adds no `X-Forwarded-*` header and never puts `uh.token` into a page.

If a device or project cannot meet these conditions, the app shows **Access unavailable** with the reason.

## Upstream dependencies

These need changes in Ultimate. v0.1 does not work around them.

| Need | Why | Status |
| --- | --- | --- |
| Draft handoff (spec section 7) | Ultimate keeps drafts only in the page's `localStorage`, per origin (`ultimate.draft.<conversationId>`). There is no API to read or restore a draft. Scraping the DOM is not allowed. | Open. **Continue from Mac/phone** is not built. |
| Per-device selected conversation | The selected conversation is shared server UI state (`web/src/sdk/ui-state.ts`). When the phone opens a conversation, the Mac's view moves too. The spec says never to move another client's focus. | Open. Recorded, not worked around. |
| Question deep link | `/?conversation=<id>&message=<messageId>` opens the question card in current Ultimate. The test clone predates it and opens only the conversation. | Present upstream. Update the test clone to prove it. |
| Background alerts without a page | Ultimate's push uses a browser service worker, which Android WebView does not support for push. The Host reads open questions itself and sends opaque alerts. | Solved in the Host. |

## Set up

On each machine, as the user who runs Ultimate:

1. Turn on MagicDNS and HTTPS certificates for the tailnet. Check that `tailscale cert <dns>` works for this user.
2. From a clone of this repository, run `pnpm install --frozen-lockfile`, then `node bin/uh-host.ts install`. It copies the `uh-host` extension to `~/.ultimate/extensions/uh-host/`, writes a launchd agent or a systemd user unit, and prints the command that loads it. Run that command.
3. Run `node bin/uh-host.ts allow <project path>` for each project the phone may see, then `node bin/uh-host.ts projects`.
4. Run `node bin/uh-host.ts pair`. Scan its QR code in the app (**Add host**), or paste the pairing string. Approve the device on the machine.

To build the app, run this from `android/`:

```bash
./gradlew assembleDebug lintDebug testDebugUnitTest   # app/build/outputs/apk/debug/app-debug.apk
./gradlew connectedDebugAndroidTest                    # needs a connected device; v0.1 has no instrumented tests yet
```

Install the debug APK with `adb install -r app/build/outputs/apk/debug/app-debug.apk`. A release build needs a signing key, which stays outside Git.

### Lost phone

On each machine, run `node bin/uh-host.ts devices` and `node bin/uh-host.ts revoke <deviceId>`. Then remove the phone from the tailnet in the Tailscale admin console. Either step alone closes the phone's open pages and streams. The Host cannot erase data on an offline phone.

## Known gaps in v0.1

- After the alerts stream reconnects, the Host sends the open alerts, but no marker of the end of that set. A notification for an alert that resolved while the stream was down stays until Live alerts stops.
- The Host reports `running` or `stopped` only. The app cannot show a project that is starting.
- The status rule compares Host times with the phone's clock. A clock that is more than a few seconds off can show a status as Unknown too early or too late.
- A Hub-guarded Ultimate (one with `uh.token`) may refuse pages through the proxy, because the proxy does not send the token. This is not tested.
- Not built yet: preferences shared with the Mac (names, groups, favorites, order), the Mac client, draft handoff, lifecycle controls, the terminal, dictation, the share target, keyboard shortcuts, and the drawer's edge gesture.

## Evidence

Automated checks pass on this branch. The checks on real machines are the user's to run, and this table grows as each one passes.

| Check | Where | Result |
| --- | --- | --- |
| Contract fixtures parse, and both clients agree on the status rule | `test/host-contract.test.ts`, `android/` `WireTest` and `RowsTest` | Passes |
| Pairing, sessions, revocation of open streams and pages, cross-project cookies, stale generations, stripped headers | `test/host-service.test.ts` | Passes. Revoke closes streams at once; a failing whois closes them in about 2.7 s. |
| The extension's rule against Ultimate's own `admit()` | `test/host-extension.test.ts` and a check against the test clone | Passes for 8 cases: grant admitted; no grant, forged grant, other Origin, other Host, cross-site POST refused |
| Linux process proof from `/proc` | `test/host-proc.test.ts` with fixture files | Passes. Not yet run on a real Linux or WSL machine. |
| Android Host client, SSE reconnect, navigation policy, pairing | `android/` unit tests (44) | Passes |
| Tailnet, `tailscale cert` and `whois`, the extension in a running Ultimate, the foldable, alerts with the screen off | Real machines and the phone | Not run |
