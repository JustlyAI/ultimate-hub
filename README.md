<p align="center">
  <img src="build/icon.svg" width="128" alt="Ultimate Hub logo">
</p>

# Ultimate Hub

I built Ultimate Hub because I run many copies of [Ultimate](https://github.com/HazAT/ultimate) at once, and I kept losing them among my Chrome tabs. Ultimate does all the real work. Hub only puts every Ultimate on your Mac in one window, with one named tab for each. It is a small tool that I made for my own work, and I share it in case it helps you too.

[![Ultimate Hub with four Ultimates: switching tabs, a group, status, the hidden sidebar, the terminal, and search](docs/demo/ultimate-hub.gif)](docs/demo/ultimate-hub.mp4)

The app finds each running Ultimate from the small lock file that Ultimate keeps in `~/.ultimate/projects/`. The lock holds only a process ID, a port, and the project path. An Ultimate in a Docker container, a VM, or another sandbox shows too, when the process that starts the sandbox writes a small lock for Hub. See [docs/sandbox.md](docs/sandbox.md). An Ultimate on another machine shows through an SSH forward that `bin/remote-ultimate` keeps open. If an Ultimate refuses requests that do not come from its own page, Hub also reads the `uh.token` file that its owner made for it, and sends the token only to that Ultimate, to ask for its status. See [docs/cli-contract.md](docs/cli-contract.md). The app itself does not read your project's files or your conversations, because each tab shows Ultimate's own page. The app writes nothing in your projects or in Ultimate's folders. It starts or stops an Ultimate only when you add it through **+ > Ultimate**, or use Pause, Play, or Close on its row. It opens no network port. It calls only `127.0.0.1`, except for an HTTPS origin on your tailnet that you approve for one tab. If you close the app, every Ultimate continues to run. The other processes it starts are the shells in its terminal panel, and the restart command of a paused sandbox when you start it.

## Install

You need an Apple Silicon Mac, Node 26, pnpm 11.8, and the Xcode Command Line Tools. `pnpm dist` compiles `node-pty` for Electron, so run `xcode-select -p` first, and `xcode-select --install` if it finds nothing.

```bash
git clone https://github.com/JustlyAI/ultimate-hub.git
cd ultimate-hub
pnpm install --frozen-lockfile
pnpm dist
ditto "dist.noindex/mac-arm64/Ultimate Hub.app" "/Applications/Ultimate Hub.app"
open "/Applications/Ultimate Hub.app"
```

Build the app on the Mac that uses it. The build is not signed, so macOS can block a copy from another machine. Spotlight does not index the build folder, so it shows only the copy in `/Applications`.

To update, run `git pull` and `pnpm dist`, quit the app, and run the `ditto` and `open` lines again. If you close the app, your Ultimates continue to run, but the shells in its terminal panel stop.

## What it does

- **Finds each Ultimate.** Start an Ultimate, and its tab appears within about two seconds. Start it with `ultimate --no-open`, or set `ULTIMATE_NO_OPEN=1`, so that it does not also open a Chrome window.
- **Groups.** Click `+`, then **Group**. Drag a tab onto a group to move it there. Click a group's name to show or hide its tabs.
- **Favorites.** Click the star on a row. The tab stays in its group, and it shows again in **Favorites** above the groups. Click **Favorites** to show or hide its tabs.
- **Sorting.** Drag tabs and groups into any order in the **Ultimates** list. Names, groups, and order follow the project folder, so they stay when a project returns on a different port. The process that starts an Ultimate can suggest a new tab's name and group; see [docs/labels.md](docs/labels.md).
- **Status.** The **Status** list sorts the running tabs by what each Ultimate reports: **Needs You**, **Failed**, **Working**, **Done**, **Idle**, or **Unknown**. When you hide the sidebar, the strip that stays shows each tab with a status dot. Hub asks each Ultimate every 5 seconds.
- **Terminal.** `` Ctrl+` `` opens a shell in the selected project's folder. Each tab keeps its own shell.
- **Search.** `⌘⇧F` finds a running tab by name, folder, or group.
- **An Ultimate on your tailnet.** Choose **Use an HTTPS origin…** in a tab's `⋯` menu to show that project from another machine, with no tunnel. See [An approved HTTPS origin](#an-approved-https-origin).
- **Conversations stay.** When a project returns on a different port, or its tab changes to an approved origin, the tab opens the conversation that it last showed.
- **Links.** A link from one Ultimate to another, such as a row in Ultimate's project rail, selects that Ultimate's tab. Other links to a different site open in your default browser.

Right-click a tab, or click its `⋯`, to rename it, move it, or close its Ultimate. The pause button on a row stops that Ultimate, and the play button starts it again.

## An approved HTTPS origin

Ultimate can serve itself on your tailnet with its own Tailscale extension, at an origin such as `https://mac-b.tail1234.ts.net:4747`. To show that Ultimate in a tab, choose **Use an HTTPS origin…** in the tab's `⋯` menu, enter the origin, and click **Approve origin**. The tab must exist first. A stopped or paused tab works too. For a project that Hub has never seen, **+ > Ultimate** makes the tab, but it also starts an Ultimate on this Mac, which you can pause before you approve the origin.

- The tab then gets its status and its page from that origin only. It shows the machine's name in place of a port.
- Only this dialog can approve an origin. No lock, label file, page, or redirect can. Hub accepts only `https://` with a full `.ts.net` name, and one origin serves one tab. The approval is in Hub's `tabs.json`.
- The certificate must be valid. Hub makes no exceptions. The other Ultimate decides who may open it, as it does for a browser. Hub sends it no `uh.token`.
- Hub does not pause, start, or close that Ultimate. While the approval lasts, the tab also does not show or control a local Ultimate of the same project. The terminal panel still opens the folder on this Mac.
- Approve only an Ultimate that has this project's conversations. Conversations go by number, so a different Ultimate can show another conversation with the same number.
- **Stop using HTTPS origin** ends the approval, and the tab shows the local Ultimate again. **Remove from Hub** takes the tab away with its name and approval. If a local Ultimate of the project runs, it returns as a new tab.

## The `uh` command

`uh` lets a script drive the Ultimates that run on this Mac. Each call prints one JSON object on stdout. It needs Node 26 and no build. Run `node bin/uh.ts`.

`uh` calls only `127.0.0.1`, opens no port, and never starts or stops an Ultimate. Its commands, output, and error codes are in [docs/cli-contract.md](docs/cli-contract.md). To make `new` and `send` safe to repeat, `uh` keeps one small file for each call under `~/.ultimate-hub/uh/ledger/`. It never deletes them.

## Known limits

- No `⌘R` or find in page. Zoom is one level for all pages, not one for each tab, and the sidebar does not zoom. The only right-click menu is the row menu, on a tab in **Ultimates**.
- Pause stops the server and interrupts active work. When the Ultimate starts again, it continues that work from its last checkpoint, as it does after any restart.
- The app can pause only an Ultimate whose start it can read: its Node binary and its `bin/ultimate.ts`. Otherwise a sheet gives the reason and nothing stops. Play starts the same installation again with `--no-open`.
- An Ultimate that the app starts gets the `PATH` of your login shell (`$SHELL -l -c`). That shell reads `~/.zprofile` and `~/.zshenv`, but not `~/.zshrc`. Put the `PATH` lines for tools that Ultimate needs, such as `bun`, in `~/.zprofile`. If a tool is set only in `~/.zshrc`, an Ultimate that the app starts cannot find it. If that shell takes more than 5 seconds, the app uses its own `PATH` with the folder of Node first, and writes this to `hub.log`.
- An Ultimate that the app starts gets the app's environment, without `ULTIMATE_HOME` and `ULTIMATE_PORT`.
- The stderr of an Ultimate that the app starts goes to `ultimate-logs/` in the app's user data folder. Each start empties its file.
- A stop that takes more than 15 seconds, or a start that takes more than 30, shows an error. The app keeps waiting. It never sends a second signal and never kills a start.
- The terminal panel runs your shell as a login shell in the project folder, so your shell startup files and hooks run.
- A tab's shell ends when the tab leaves the list, and every shell ends when you quit the app. The panel's height is not saved. In the shell, `⌘K`, `⌘W`, and `⌘1` to `⌘9` do nothing. If the project folder is missing, the panel does not open, and the error goes to `hub.log` in the app's user data folder.
- Drafts belong to an origin, which includes the port. A project that returns on a different port, or changes between a local port and an approved origin, does not show its drafts until it gets the old origin back. Use `--port` to keep one port.
- Hub reads a tab's conversation at each scan, about once a second. A conversation that you open less than a second or two before the port changes can be missed, and the tab then opens the one before it. Hub forgets conversations when you quit it.
- If an approved origin stops answering, its page stays open and its status goes to Unknown after 60 seconds. If its page does not load, Hub shows the reason and tries again after 30 seconds.
- Drafts in Chrome do not move to the app.
- A link to another Ultimate selects its tab but ignores the path of the link. After a click on Ultimate's project rail, the old tab can show "opening…" for up to 15 seconds.
- The app finds only projects under `~/.ultimate/projects/`.
- Each opened tab uses about 300 to 350 MB.
- Groups report per Ultimate, not per conversation.
- A run that starts and ends between two calls does not show as Working or Done.
- If a call fails, the tab keeps its last group for up to 60 seconds after its last good answer, and then shows Unknown. A failed call never shows as Failed. The reason is in `hub.log`.

## Develop

- [AGENTS.md](AGENTS.md): commands and code map
- [Contributing](CONTRIBUTING.md): build and verification instructions
- [Security](SECURITY.md): vulnerability reporting

## Thanks

Ultimate Hub exists because of [Ultimate](https://github.com/HazAT/ultimate) by Daniel Griesser ([HazAT](https://github.com/HazAT)). Ultimate does all the real work: the agent, its conversations and tasks, and the web UI in each tab. Its scripted test model also makes Hub's end-to-end tests possible. It is excellent software, and Hub is only a window around it. Thank you, Daniel, for building it and for sharing it under the MIT License.

Ultimate Hub is an independent project. Daniel Griesser did not make it and does not endorse it.

## License

MIT. See [LICENSE](LICENSE). Third-party notices are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
