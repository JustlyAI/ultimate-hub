import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { ownFolder } from './store.ts'

const LABEL = 'com.ultimatehub.uh-host'
const EXTENSION = join(import.meta.dirname, 'extension')
const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

export type InstallOptions = {
  home: string
  state: string
  platform: NodeJS.Platform
  node: string
  /** The absolute path of bin/uh-host.ts. */
  entry: string
  /** The PATH to look for `tailscale` in. */
  path: string
}

export type Installed = { extension: string; service: string; load: string }

function findTailscale({ platform, path }: InstallOptions): string {
  const found = path
    .split(delimiter)
    .filter(Boolean)
    .map((folder) => join(folder, 'tailscale'))
    .find((candidate) => existsSync(candidate))
  if (found) return found
  if (platform === 'darwin' && existsSync(MAC_APP_CLI)) return MAC_APP_CLI
  throw new Error('Install Tailscale, or put its tailscale command on PATH, then run uh-host install again.')
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function launchAgent(options: InstallOptions, tailscale: string): string {
  const args = [options.node, '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', options.entry, 'serve']
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>UH_HOST_HOME</key><string>${xml(options.state)}</string>
    <key>UH_HOST_TAILSCALE</key><string>${xml(tailscale)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>${xml(join(options.state, 'serve.log'))}</string>
</dict>
</plist>
`
}

const quoted = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

function systemdUnit(options: InstallOptions, tailscale: string): string {
  return `[Unit]
Description=UH Host
After=network-online.target

[Service]
ExecStart=${quoted(options.node)} --disable-warning=MODULE_TYPELESS_PACKAGE_JSON ${quoted(options.entry)} serve
Environment=${quoted(`UH_HOST_HOME=${options.state}`)}
Environment=${quoted(`UH_HOST_TAILSCALE=${tailscale}`)}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

/**
 * Copies the Ultimate extension and writes the user service. It never loads the service, so the owner sees the one
 * command that starts the Host and runs it.
 */
export function install(options: InstallOptions): Installed {
  if (process.getuid!() === 0) throw new Error('Install UH Host as the user who runs Ultimate, never as root.')
  if (options.platform !== 'darwin' && options.platform !== 'linux') throw new Error('UH Host runs on macOS and Linux only.')
  const tailscale = findTailscale(options)
  ownFolder(options.state)
  const extension = join(options.home, '.ultimate', 'extensions', 'uh-host')
  mkdirSync(extension, { recursive: true })
  for (const name of ['server.ts', 'README.md']) copyFileSync(join(EXTENSION, name), join(extension, name))
  if (options.platform === 'darwin') {
    const service = join(options.home, 'Library', 'LaunchAgents', `${LABEL}.plist`)
    mkdirSync(join(service, '..'), { recursive: true })
    writeFileSync(service, launchAgent(options, tailscale), { mode: 0o644 })
    return { extension, service, load: `launchctl bootstrap gui/${process.getuid!()} '${service.replace(/'/g, `'\\''`)}'` }
  }
  const service = join(options.home, '.config', 'systemd', 'user', 'uh-host.service')
  mkdirSync(join(service, '..'), { recursive: true })
  writeFileSync(service, systemdUnit(options, tailscale), { mode: 0o644 })
  return { extension, service, load: 'systemctl --user daemon-reload && systemctl --user enable --now uh-host.service' }
}
