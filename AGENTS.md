# Ultimate Hub

A desktop app that shows many local [Ultimate](https://github.com/HazAT/ultimate) instances in one window, with one named tab per instance. UH Host and the Android app bring the same projects to a phone over Tailscale.

## Commands

Use Node 26 and pnpm 11.8. On a machine where Node 26 is not the default, prefix each command with `fnm exec --using=26`.

```bash
pnpm install --frozen-lockfile
pnpm dist        # build the app at dist.noindex/mac-arm64/Ultimate Hub.app
pnpm typecheck
pnpm test        # pure tab rules, and the `uh` CLI against a fake Ultimate
pnpm -s verify:uh  # drive `uh` against one real Ultimate, with no build of the app
pnpm -s verify   # drive the packaged app, or add: rules groups launch real scale search zoom terminal lifecycle sandbox window sidebar add remote
pnpm -s demo     # record the README demo in docs/demo from the packaged app and four real Ultimates
```

The Android app builds from `android/` with `./gradlew assembleDebug lintDebug testDebugUnitTest`. It needs JDK 21 and an Android SDK with platform 37.2.

`pnpm dist` compiles `node-pty` for Electron, so it needs the Xcode Command Line Tools.

`verify` needs a clone of Ultimate at `~/dev/ultimate-test-clone`, or set `ULTIMATE_CLONE`. Its `real` section can overwrite non-text clipboard contents. Its `remote` section serves disposable HTTPS origins on loopback and needs `openssl`. The packaged app takes the keyboard, so `verify` stops, kills what it started, and exits with 3 at the first keyboard or mouse input, when the screen locks, or when it cannot read the Mac's idle time. Such a run does not count.

## Code map

- `src/shared/tabs.ts`: the data shape and the pure tab rules. All tab behavior belongs here.
- `src/main/ultimate.ts`: the only code that reads Ultimate's files, runs `lsof` or `ps` or reads `/proc` on Linux, calls its HTTP API on loopback or at an approved origin, signals or starts an Ultimate supervisor, or reads the login shell's `PATH`. The app and `uh` both use it.
- `bin/uh.ts`, `src/cli/uh.ts`, and `src/cli/ledger.ts`: the `uh` CLI for scripts and automation. Node runs it directly, with no Electron and no build. `uh.ts` has the command table and the rule for `state` and `answer`. `ledger.ts` makes `new` and `send` idempotent. Its contract is `docs/cli-contract.md`.
- `docs/sandbox.md`: the lock that a sandbox launcher writes so that Hub can show and control its Ultimate. Hub reads and proves it in `src/main/ultimate.ts`.
- `bin/remote-ultimate`: a sandbox launcher in POSIX shell for an Ultimate on another machine. It keeps an SSH forward and the sandbox lock. `test/remote-ultimate.test.ts` runs it against a fake `ssh`.
- `src/main/lifecycle.ts`: runs the steps of one Pause, Play, Close, or add from **+** > **Ultimate**. The rules for them are in `src/shared/tabs.ts`.
- `src/main/saved.ts`: reads and writes `tabs.json`, with each tab's paused or closing record.
- `src/main/pages.ts`: makes the page views match the state, keeps each page on its tab's one origin, and remembers the conversation that it showed. The rules for a local port or an approved HTTPS origin are in `src/shared/tabs.ts`.
- `src/main/terminal.ts`: the terminal panel. It owns one `node-pty` shell for each tab, the shells' views, and the panel's size.
- `src/main/index.ts`: the window, menu, scan loop, log, and the native menus that the shell asks for. While search or a question is open, it puts the shell view above the pages and the terminal panel.
- `src/shared/menu.ts`: the types of a native menu and of a question that cross IPC.
- `src/preload/index.ts` and `src/renderer/`: the sidebar, the messages, and the panel's drag handle. `src/renderer/name-dialog.ts` is the group name dialog, `src/renderer/sheet.ts` is the question dialog over the whole window, `src/renderer/search.ts` is the search panel, `src/renderer/reveal.ts` scrolls a list to the selected tab, and `src/renderer/rail.ts` is the tiles of the hidden sidebar.
- `src/preload/terminal.ts` and `src/renderer/terminal.ts`: the xterm.js screen of one shell.
- `scripts/demo.ts` and `scripts/demo-render.mjs`: the README demo. `demo.ts` drives the app and captures frames, and `demo-render.mjs` runs in Electron, draws the cursor and captions, and pipes frames to ffmpeg. It needs `ffmpeg` on `PATH`.
- `src/host/` and `bin/uh-host.ts`: UH Host, an opt-in service that serves `docs/host-v1.md` on the tailnet. `src/host/contract.ts` has the wire types, and `test/fixtures/host-v1/` the examples that both clients test against. `src/host/proxy.ts` is the page proxy, and `src/host/extension/` the Ultimate extension that admits it. `docs/android-connectivity.md` has the design and the setup.
- `android/`: the Android app, in Kotlin and Compose. `host/` talks to Hosts, `hub/Rows.kt` has the Hub rules, `nav/Navigation.kt` the link policy, and `ui/` the adaptive shell and the page panes.
- `test/`, `scripts/verify.ts`, `scripts/verify-uh.ts`, `scripts/measure-startup.ts`, and `scripts/measure-status.ts`: the proof.