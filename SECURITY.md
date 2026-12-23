# Security

Report vulnerabilities privately through **Security > Report a vulnerability** on this repository. Do not post exploit details in a public issue.

Include the commit you tested, what you found, steps to reproduce it, and the impact. Remove secrets and personal data from logs.

Only the current `main` is supported.

## Build dependencies

electron-builder 26.18.0 asks for versions of minimatch, node-gyp, semver, and tar that have known advisories or depend on a version that does. The overrides in `pnpm-workspace.yaml` replace them with fixed versions. Remove an override when electron-builder asks for a fixed version itself.

`pnpm audit` still reports plist 3.1.0 for [GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp), a denial of service in its parser for binary property lists. Version 3.1.0 has no such parser, so there is no override.

These packages run during the build and are not included in the app. `pnpm audit --prod` checks the packages that are. Build only from trusted source and configuration.

## Scope

Ultimate Hub runs on your Mac and listens on no network port. It reads the lock file of each Ultimate under `~/.ultimate/projects/` and process data from `lsof` and `ps`. It asks each running Ultimate for its status on `127.0.0.1`. It contacts another machine only at an HTTPS origin that you approved for one tab (below). For an Ultimate that refuses requests from outside its own page, the status call carries the token from its owner-only `uh.token` file, and only after Hub has proved that the port belongs to that Ultimate ([docs/cli-contract.md](docs/cli-contract.md), [docs/sandbox.md](docs/sandbox.md)). Hub shows Ultimate's web UI in Electron. The app does not read project files or conversations. The `uh` CLI uses the same local API, and `uh read` and `uh wait` return a conversation's newest answer.

An approved origin is a tailnet HTTPS origin that you enter for one project in Hub's dialog. Hub saves it in `tabs.json`. The status call and the page of that tab then go to that origin and to no other:

- No lock, label file, page, link, or redirect can add or change an approval. The status call follows no redirect. The page cannot move its tab to another origin.
- Both connections need a valid certificate for the name, and there are no exceptions. The page opens only after the origin has answered the status call.
- Hub never sends a `uh.token` or any other credential of this Mac there. The other Ultimate's own access rules apply.
- The page runs in the same session partition as the project's local page, with the same browser permissions. Cookies and storage still belong to each origin, so neither page reads those of the other. They stay after the approval ends.

`bin/remote-ultimate` is a separate program that you start. It connects with `ssh`.

A vulnerability is anything that breaks this model without an action by the user. For example:

- a remote party reaches Hub, or drives an Ultimate through Hub;
- a project path or URL loads the wrong Ultimate, or escapes its tab's session partition;
- the terminal panel, Pause, Play, or Close affects a process or project that the user did not choose;
- a tab contacts or shows a remote origin that the user did not approve for that project;
- secrets from Ultimate or the machine go into Hub's logs or files;
- a `uh.token` reaches any process other than the Ultimate it belongs to.

## UH Host

UH Host (`uh-host`) is opt-in. The desktop app and the `uh` CLI still open no port. When the owner runs `uh-host serve`, the machine gets a new trust boundary:

- It listens with HTTPS only on the machine's Tailscale addresses, with the certificate from `tailscale cert`. It opens no LAN or public listener and does not use Funnel.
- A device gets access only after the owner approves it on the machine with `uh-host pair`. The device keeps its keys in Android Keystore. A session needs a fresh signature, and the session key needs the user's biometric or screen lock.
- On every request, the Host checks the session, the device, and the caller's tailnet node with `tailscale whois`. A failed check refuses the request. `uh-host revoke` closes the device's open streams and pages at once. The Host checks the tailnet identity of open streams again every three seconds.
- Only projects that the owner allows with `uh-host allow` are visible. Each one has its own page origin. The page proxy forwards to the proven Ultimate on `127.0.0.1` only, strips cookies and forwarding headers, and adds a secret that the `uh-host` Ultimate extension checks. It never sends `uh.token`, paths, ports of Ultimate, PIDs, or commands to a device.
- The Host's state is in `~/.uh-host`, readable only by the owner. Owner commands go over a Unix socket in that folder.

An approved device that opens a project page can do what that page can do, including running the agent's tools. Approve only your own devices.

A vulnerability in the Host is, for example: a device that was not approved, or that was revoked, reads the inventory or a page; a page cookie works for another project or after a restart; the Host serves on an address outside the tailnet; or a secret, path, or prompt reaches a device or a log. [docs/android-connectivity.md](docs/android-connectivity.md) has the design.

Out of scope: a hostile process that already runs on the machine, Ultimate's own boundary (see [Ultimate's SECURITY.md](https://github.com/HazAT/ultimate/blob/main/SECURITY.md)), and attacks that need the user to paste a prompt, run a command, or confirm a sheet.
