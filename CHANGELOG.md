# Changelog

User-visible changes to Ultimate Hub, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style.

## Unreleased

### Added

- Show an Ultimate on your tailnet in a project's tab: **Use an HTTPS origin…** in the tab's menu approves one origin for that project, for its status and its page. An older Hub keeps the tab but drops the approval when it saves. (#NN)
- Add UH Host and the Android app: an opt-in Host on each machine serves its allowed Ultimates over Tailscale to paired phones, and the app shows the Ultimates of every machine and opens their pages. See docs/android-connectivity.md. (#31)
- Show the Hub logo and a demo video in the README. (#3)
- Show and control Ultimates in sandboxes; do not use an older Hub with a paused sandbox, or saved tabs can be lost. (#13)
- Let `uh` use an optional per-instance access token for Ultimates that restrict API requests. (#17)
- Show, poll, start and reach guarded sandboxes with `uh`: Hub sends a sandbox's host-only token only once the port's listener is proven to be the sandbox's forwarder. (#22)
- Let the process that starts an Ultimate suggest its tab's name and group in a label file beside its home; `uh list` gives them as `name` and `group`. A user's rename or move always wins. (#25)
- Star a tab to also show it under Favorites; the tab stays in its group, and the star and the section's collapsed state are saved. (#20)
- Show an Ultimate that runs on another machine: `bin/remote-ultimate` keeps an SSH forward of its port and the sandbox lock, and connects again when the link drops. (#29)

### Changed

- Rename the per-instance `uh` access token file to `uh.token` and its header to `X-Uh-Token`. Extensions must use the new names; the old names are no longer supported. (#18)
- Select another Ultimate's tab when a link points to it. (#7)
- Build into `dist.noindex` so Spotlight shows only the installed app. (#8)

### Fixed

- Open the conversation that a tab last showed when its project returns on a different port or its page is replaced. (#NN)
- Show open questions again under Needs You, on the rail and in `uh status` for current Ultimates, which report them as `waiting`. Older Ultimates still work. (#28)
- `uh read` and `uh wait` work with Ultimate's batched event subscriptions, while still supporting older installs. (#15)
- Restore the README's known limits and independence note. (#1)
- Let a drag above the pages move the window. (#4)
- Make the title bar taller so the window is easier to drag. (#6)

### Security

- Update the minimatch build dependency to fix a denial-of-service vulnerability. (#5)

## 0.1.0

Initial release at `c991f2c`.

### Added

- Show each running Ultimate on the Mac in its own tab.
- Rename, reorder, and group tabs, with names and order saved by project folder.
- Show each Ultimate's status and find tabs by name, folder, or group.
- Add, pause, start, and close Ultimates from the sidebar.
- Open a shell in each tab's project folder.
- Drive running Ultimates from scripts with the `uh` command.
