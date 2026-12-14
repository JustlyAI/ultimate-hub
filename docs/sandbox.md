# Ultimate in a sandbox

Hub can show and control an Ultimate that runs in a sandbox: a Docker container, Docker Sandboxes (`sbx`), a dev container, Podman, a Lima or other VM, or a remote machine through an SSH tunnel. Hub does not know the sandbox tool. It needs one file from the process that starts the sandbox. For a remote machine, the launcher is in the repository: see [An Ultimate on another machine](#an-ultimate-on-another-machine).

## Why a sandbox needs its own lock

Hub finds a local Ultimate from `~/.ultimate/projects/<project>/ultimate.lock`, and proves it when the process in the lock listens on the lock's port. In a sandbox, that pid is a process inside the sandbox, and a forwarder of the sandbox tool owns the port on the host. So a sandbox needs a lock that names a host process.

## The launcher

The launcher is the host process that starts the sandbox. It must:

1. Run in the foreground for as long as the sandbox runs, and exit when the sandbox stops.
2. Write the sandbox lock when Ultimate in the sandbox answers on the host port.
3. On SIGTERM, stop the sandbox, remove the lock, and exit.

A command that starts a sandbox and exits at once, such as `docker run -d` or `docker start`, is not a launcher. Put it in a wrapper that stays in the foreground, as in the example below.

Hub sends SIGTERM only to the launcher, never to a process of the sandbox.

## Requirements

Hub and the example launcher check the sandbox's Ultimate with `POST /api/extensions/status/actions/status`. They call it from outside the browser, with an `Origin` header for the instance's own port and no browser headers such as `Sec-Fetch-Site`. Ultimate must answer with 200 and a valid status result, or with 403 when it is guarded and its forwarder is proven (see "A guarded Ultimate in a sandbox" below).

Some security extensions refuse API requests that do not come from Ultimate's own page. Such an Ultimate never passes this check. While the sandbox runs, the example launcher keeps waiting and writes no lock, so Hub shows no tab. Hub logs nothing about this, because there is no lock to read. To check, run the same curl as the example launcher below, using your port. A 403 means Ultimate refuses the request. Even with a lock, Hub does not show a sandbox whose status check fails, unless it is a 403 from a guarded sandbox with a proven forwarder.

A local Ultimate is different: Hub proves it by its process and port, so it can still show a running tab when the status call is refused. The tab shows **Unknown** once any earlier status expires (after a minute). The reason is in `hub.log`, with `answered 403` for a refused request.

## The sandbox lock

Write it to `~/.ultimate/projects/<any-name>.sandbox.lock`, beside the project folders, not in one. The name must end in `.sandbox.lock`. Write a temporary file in the same folder, then rename it, so that Hub never reads half a lock.

```json
{
  "pid": 41237,
  "start": "Tue Nov 17 10:53:38 2026",
  "port": 4799,
  "project": "/Users/me/dev/website",
  "restart": ["/usr/local/bin/sandboxed-ultimate", "/Users/me/dev/website", "4799"]
}
```

| Field | Value |
| --- | --- |
| `pid` | The pid of the launcher. |
| `start` | The launcher's start time, as `LC_ALL=C ps -o lstart= -p <pid>` prints it. Hub compares it before it trusts or signals the pid, because macOS reuses pids. Extra spaces do not matter. |
| `port` | The port on the host where Ultimate answers, on `127.0.0.1`. |
| `project` | The absolute real path of the project on the host, with no symbolic links. Hub resolves it again and keys the tab by it. If the folder does not exist, Hub ignores the lock. |
| `restart` | Optional. The command that starts the launcher again: an absolute program, then its arguments, all strings. A missing `restart` and `null` mean the same: Hub must not start this sandbox again. |
| `forwarder` | Optional. `{"pid": …, "start": …}` of the host process that holds the port for the sandbox (for Docker Sandboxes, the `sbx` daemon), with its start time as for `start`. Write it only after the sandbox tool says it publishes this port for this sandbox and that process is the port's only listener. Hub needs it to send a token (below). |

Hub ignores other fields.

## A guarded Ultimate in a sandbox

An Ultimate that refuses requests from outside its page (see Requirements) admits `uh` with a token (`docs/cli-contract.md`). For a sandbox, the token is the file `<name>.uh.token` beside `<name>.sandbox.lock`, never a file in the sandbox's project home, which the sandbox can write. Keep that folder out of every sandbox mount, so the guest can neither read nor plant the file.

Before each `uh` command, `uh` proves that the port is the sandbox's: the launcher runs with its start time, the `forwarder` runs with its start time, both as your user, and the forwarder is the only process that listens on the port. Only then does it read the token. Each request then opens its own connection, and `uh` sends the header only after `lsof` shows that the forwarder holds the other end of that connection, so a process that takes the port later gets no request. A lock without `forwarder` gets no token. A token file that holds anything but one token of 64 hex characters is refused. A lock whose port another process holds, or whose forwarder pid now belongs to a later process, makes `uh` stop with `internal` and send nothing. While a lock of the root has a live launcher, `uh` never reads the token of the sandbox's own home, even when an `ultimate.lock` there names the root.

Such an Ultimate answers Hub's status call with 403, so Hub also shows a sandbox whose launcher runs, whose status call gets exactly 403, and whose port is proven to be its forwarder. A timeout, a 5xx or an answer of another format still hides it.

## What Hub does

- **Show.** At each scan, about once a second, Hub shows the project when the launcher runs with that start time and with your user, and Ultimate's status action answers on the port, or answers 403 and its forwarder is proven (above). When Ultimate stops answering, the tab goes, even if the launcher still runs.
- **Pause.** Hub saves `restart` in its `tabs.json`, then sends SIGTERM to the launcher. If the lock has no `restart`, Hub refuses Pause.
- **Start.** Hub runs the saved `restart` with no shell, detached, in the project folder, with the login shell's `PATH` and with no `ULTIMATE_HOME` or `ULTIMATE_PORT`. If that process exits before a new sandbox lock proves the sandbox, the start failed. So `restart` must run the launcher, not a command that exits at once.
- **Close.** Hub sends SIGTERM to the launcher.
- **+ > Ultimate** never uses `restart`, because it starts that one sandbox, not a new project.

Leave out `restart` when the sandbox must start only through your own tool. Hub can then show and close the sandbox, but not pause it.

## One project, one port

Keep one live lock for each project. A launcher that crashes can leave its lock behind. Hub ignores a lock whose launcher does not run with its start time.

If two live locks name the same project or the same port, Hub shows one: the newest launch, by `start`. It does not signal the other. A local Ultimate that owns its port always wins its project and its port over a sandbox.

## Trust

Hub trusts the sandbox lock as much as `ultimate.lock`: both are files in your home folder. Hub runs `restart` as you and signals `pid` as you, after it checks the start time and the user. A launcher must not put untrusted text, such as a project name from another person, into `restart` without care.

## An Ultimate on another machine

`bin/remote-ultimate` is a launcher for an Ultimate that already runs on a machine that you reach with SSH: a server, a VM, or a machine on your Tailscale network. It starts and stops nothing there. It holds an SSH forward of the Ultimate's port, and keeps the sandbox lock while it runs.

```sh
bin/remote-ultimate <ssh-host> <port> <project>
```

| Argument | Value |
| --- | --- |
| `ssh-host` | The target as you give it to `ssh`, such as a Host from `~/.ssh/config`. SSH must log in with a key and ask no question. |
| `port` | The port of the Ultimate on the other machine. The launcher takes the same port on this Mac, because Ultimate refuses a request whose address has another port. Start the remote Ultimate with `--port` on a port that this Mac does not use. A local Ultimate takes the first free port from 4747, so use a port far from it, such as 14747. |
| `project` | A folder on this Mac that stands for the remote project. Hub keys the tab by it, and the terminal panel opens there. An empty folder is enough. Do not use a folder where a local Ultimate also runs, because the local one wins the tab. |

- **Link.** When the link drops, the tab goes. The launcher tries again after 2 seconds, then waits twice as long each time, up to 30 seconds. The tab returns when Ultimate answers again. This covers sleep, a change of network, and Tailscale that is off for a time.
- **Pause, Play and Close.** Pause and Close stop the launcher, which closes the forward. The Ultimate continues on the other machine. Play starts the launcher again.
- **One launcher for each project.** The lock is `<home>.sandbox.lock`, where `<home>` is the name that Ultimate gives the home of `<project>`: the folder's name, a hyphen, and the first 8 hex characters of the SHA-256 of its path. A second launcher of the same project stops at once. Put a label file at `<home>.hub.json` (see [labels.md](labels.md)).
- **No token.** The lock has no `forwarder`, so a guarded Ultimate gets no token and does not show.

To start a launcher at login and after a crash, use a launchd agent in `~/Library/LaunchAgents/`. Copy the script to a path that does not change, because the lock's `restart` and the agent both name it. With `SuccessfulExit` false, launchd leaves the launcher stopped after Pause or Close.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ultimate-hub.remote.website</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/me/.local/bin/remote-ultimate</string>
    <string>my-server</string>
    <string>14747</string>
    <string>/Users/me/remote/website</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict>
</plist>
```

## Example launcher

This POSIX shell wrapper keeps any foreground sandbox command in a launcher. Replace `run_sandbox` with your tool's command.

```sh
#!/bin/sh
# Usage: sandboxed-ultimate <project> <port>
# Runs Ultimate in a sandbox in the foreground, and keeps a sandbox lock for Ultimate Hub while it runs.
set -eu
project=$(cd "$1" && pwd -P)
port=$2
self=$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")
lock="$HOME/.ultimate/projects/$(basename "$project")-$port.sandbox.lock"

# Replace this with the command that runs Ultimate in your sandbox, in the foreground, published on 127.0.0.1:$port.
# It must stop the sandbox when it gets SIGTERM.
run_sandbox() { exec your-sandbox-tool run --publish "127.0.0.1:$port" "$project"; }

run_sandbox &
sandbox=$!
trap 'kill -TERM "$sandbox" 2>/dev/null' TERM INT HUP
trap 'rm -f "$lock" "$lock.tmp"' EXIT

until curl -sf -o /dev/null -X POST -H "Origin: http://127.0.0.1:$port" -d '{"args":{}}' \
  "http://127.0.0.1:$port/api/extensions/status/actions/status"; do
  kill -0 "$sandbox" 2>/dev/null || exit 1
  sleep 1
done

# This sketch does not escape JSON, so the paths must not contain " or \.
start=$(LC_ALL=C ps -o lstart= -p $$)
mkdir -p "$(dirname "$lock")"
printf '{"pid":%s,"start":"%s","port":%s,"project":"%s","restart":["%s","%s","%s"]}\n' \
  $$ "$start" "$port" "$project" "$self" "$project" "$port" >"$lock.tmp"
mv "$lock.tmp" "$lock"

# wait returns early when a trap runs, so wait again until the sandbox has stopped.
wait "$sandbox" || wait "$sandbox" || true
```
