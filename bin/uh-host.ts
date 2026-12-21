#!/usr/bin/env -S node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { renderUnicodeCompact } from 'uqr'
import { startHost, OWNER_SOCKET } from '../src/host/host.ts'
import { install } from '../src/host/install.ts'
import { type OwnerRequest, askOwner } from '../src/host/owner.ts'
import { hostHome } from '../src/host/store.ts'
import { createTailnet } from '../src/host/tailnet.ts'

const USAGE = `Usage: uh-host <command>

  serve              Run the Host. Its user service runs this.
  pair               Show a pairing code, then approve or deny the device that uses it.
  devices            List the paired devices.
  revoke <deviceId>  End a device's access at once.
  projects           List the projects that the Host knows.
  allow <path>       Let paired devices see and open this project.
  deny <path>        Stop showing this project to paired devices.
  install            Install the Ultimate extension and the user service.
`

const home = hostHome()
const say = (line = '') => process.stdout.write(`${line}\n`)
const ask = <R extends OwnerRequest>(request: R) => askOwner(join(home, OWNER_SOCKET), request)
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const timeOf = (ms: number) => new Date(ms).toLocaleString()

const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`)

async function serve() {
  if (process.getuid!() === 0) throw new Error('Run UH Host as the user who runs Ultimate, never as root.')
  const host = await startHost({
    home,
    tailnet: createTailnet(process.env.UH_HOST_TAILSCALE ?? 'tailscale', join(home, 'tls')),
    log,
    ownerSocket: true,
  })
  log(`UH Host serves on port ${host.controlPort}.`)
  const stop = async () => {
    await host.stop()
    process.exit(0)
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

async function pair() {
  const { text, expiresAt } = await ask({ op: 'pair' })
  const code = text.split(':').at(-1)!
  say(renderUnicodeCompact(text))
  say(text)
  say(`\nScan the code in UH on the phone, or type the line above. It works once, until ${timeOf(expiresAt)}.`)
  for (;;) {
    const found = await ask({ op: 'code', code })
    if (found.state === 'expired') throw new Error('The code expired. Run uh-host pair again.')
    if (found.state === 'used') {
      say(`\nDevice:        ${found.deviceName}\nTailnet node:  ${found.node}\nTailnet user:  ${found.user}`)
      const prompt = createInterface({ input: process.stdin, output: process.stdout })
      const answer = await prompt.question('Approve this device for inventory, pages, and alerts? [y/N] ')
      prompt.close()
      const state = await ask({ op: 'decide', pairingId: found.pairingId, approve: /^y(es)?$/i.test(answer.trim()) })
      say(state.state === 'approved' ? `Approved. Device ID: ${state.deviceId}` : `The pairing is ${state.state}.`)
      return
    }
    await sleep(1000)
  }
}

const commands: Record<string, { args: number; run(args: string[]): Promise<void> }> = {
  serve: { args: 0, run: serve },
  pair: { args: 0, run: pair },
  devices: {
    args: 0,
    async run() {
      const { devices } = await ask({ op: 'devices' })
      if (devices.length === 0) say('No paired devices.')
      for (const device of devices)
        say(`${device.deviceId}  ${device.revokedAt === null ? 'approved' : `revoked ${timeOf(device.revokedAt)}`}  ${device.name}  ${device.node}  ${device.user}`)
    },
  },
  revoke: {
    args: 1,
    async run([deviceId]) {
      const { revoked } = await ask({ op: 'revoke', deviceId })
      say(revoked ? 'Revoked. Its streams and pages are closed.' : 'No approved device has that ID.')
    },
  },
  projects: {
    args: 0,
    async run() {
      const { projects } = await ask({ op: 'projects' })
      if (projects.length === 0) say('No projects. Add one with uh-host allow <path>.')
      for (const { projectId, allowed, running, pagePort, root } of projects)
        say(`${projectId}  ${allowed ? 'allowed' : 'denied '}  ${running ? 'running' : 'stopped'}  ${pagePort}  ${root}`)
    },
  },
  allow: {
    args: 1,
    async run([path]) {
      const { projectId, pagePort } = await ask({ op: 'allow', root: resolve(path) })
      say(`Allowed ${projectId} on port ${pagePort}.`)
    },
  },
  deny: {
    args: 1,
    async run([path]) {
      const { projectId } = await ask({ op: 'deny', root: resolve(path) })
      say(`Denied ${projectId}.`)
    },
  },
  install: {
    args: 0,
    async run() {
      const installed = install({
        home: process.env.HOME!,
        state: home,
        platform: process.platform,
        node: process.execPath,
        entry: import.meta.filename,
        path: process.env.PATH ?? '',
      })
      say(`Wrote the Ultimate extension to ${installed.extension}`)
      say(`Wrote the user service to ${installed.service}`)
      say(`Start UH Host with:\n  ${installed.load}`)
    },
  },
}

const [name, ...args] = process.argv.slice(2)
const command = name === undefined ? undefined : commands[name]
if (!command || args.length !== command.args) {
  process.stderr.write(USAGE)
  process.exitCode = 2
} else
  await command.run(args).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
