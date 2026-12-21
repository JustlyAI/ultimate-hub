import { existsSync, unlinkSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { isAbsolute } from 'node:path'
import type { Auth } from './auth.ts'
import type { PairState } from './contract.ts'
import { HostError } from './error.ts'
import type { Holds } from './holds.ts'
import { randomId } from './ids.ts'
import type { Inventory } from './inventory.ts'
import type { Proxy } from './proxy.ts'
import type { Store } from './store.ts'

// The commands of `uh-host` that change the Host. Only the serve process runs them, so it stays the one writer.

export type OwnerRequest =
  | { op: 'pair' }
  | { op: 'code'; code: string }
  | { op: 'decide'; pairingId: string; approve: boolean }
  | { op: 'devices' }
  | { op: 'revoke'; deviceId: string }
  | { op: 'projects' }
  | { op: 'allow'; root: string }
  | { op: 'deny'; root: string }

export type CodeAnswer =
  | { state: 'waiting' | 'expired' }
  | { state: 'used'; pairingId: string; deviceName: string; node: string; user: string; pairing: PairState }

export type OwnerAnswers = {
  pair: { text: string; expiresAt: number }
  code: CodeAnswer
  decide: PairState
  devices: { devices: { deviceId: string; name: string; node: string; user: string; capabilities: string[]; pairedAt: number; revokedAt: number | null }[] }
  revoke: { revoked: boolean }
  projects: { projects: { projectId: string; root: string; allowed: boolean; pagePort: number; running: boolean }[] }
  allow: { projectId: string; pagePort: number }
  deny: { projectId: string }
}

export type Owner = <R extends OwnerRequest>(request: R) => Promise<OwnerAnswers[R['op']]>

export type OwnerOptions = {
  store: Store
  auth: Auth
  inventory: Inventory
  proxy: Proxy
  holds: Holds
  dns: string
  controlPort: number
  firstPagePort: number
}

/** The Host keeps the canonical root, so that a link or a moved name cannot make two projects of one. */
async function canonical(root: string): Promise<string> {
  if (typeof root !== 'string' || !isAbsolute(root)) throw new HostError('invalid', 'Give an absolute path.')
  return realpath(root).catch(() => {
    throw new HostError('not_found', 'No folder at that path.')
  })
}

export function createOwner({ store, auth, inventory, proxy, holds, dns, controlPort, firstPagePort }: OwnerOptions): Owner {
  const hostId = store.read().hostId
  const freePort = () => {
    const used = new Set(store.read().projects.map(({ pagePort }) => pagePort))
    let port = firstPagePort
    while (used.has(port)) port++
    return port
  }

  const ops: { [K in OwnerRequest['op']]: (request: Extract<OwnerRequest, { op: K }>) => Promise<OwnerAnswers[K]> } = {
    async pair() {
      const { code, expiresAt } = auth.issueCode()
      return { text: `uhpair:1:${dns}:${controlPort}:${hostId}:${code}`, expiresAt }
    },
    async code({ code }) {
      const found = auth.codeState(code)
      if (found.state !== 'used') return found
      const { pairingId, deviceName, peer, state } = found.pairing
      return { state: 'used', pairingId, deviceName, node: peer.name, user: peer.user, pairing: state }
    },
    async decide({ pairingId, approve }) {
      return auth.decide(pairingId, approve === true)
    },
    async devices() {
      return {
        devices: store.read().devices.map(({ deviceId, name, nodeName, user, capabilities, pairedAt, revokedAt }) => ({ deviceId, name, node: nodeName, user, capabilities, pairedAt, revokedAt })),
      }
    },
    async revoke({ deviceId }) {
      const revoked = auth.revoke(deviceId)
      proxy.forget(deviceId)
      holds.closeWhere((hold) => hold.deviceId === deviceId)
      return { revoked }
    },
    async projects() {
      return { projects: store.read().projects.map((record) => ({ ...record, running: inventory.running(record.projectId) !== null })) }
    },
    async allow({ root }) {
      const real = await canonical(root)
      const record = store.update((state) => {
        let found = state.projects.find((candidate) => candidate.root === real)
        if (!found) state.projects.push((found = { projectId: randomId(), root: real, allowed: true, pagePort: freePort() }))
        found.allowed = true
        return { ...found }
      })
      const pagePort = await proxy.open(record.projectId, record.pagePort)
      if (pagePort !== record.pagePort) store.update((state) => void (state.projects.find(({ projectId }) => projectId === record.projectId)!.pagePort = pagePort))
      await inventory.scanNow()
      return { projectId: record.projectId, pagePort }
    },
    async deny({ root }) {
      const real = await canonical(root).catch(() => root)
      const record = store.read().projects.find((candidate) => candidate.root === real && candidate.allowed)
      if (!record) throw new HostError('not_found', 'That project is not allowed.')
      store.update((state) => void (state.projects.find(({ projectId }) => projectId === record.projectId)!.allowed = false))
      await inventory.scanNow()
      await proxy.close(record.projectId)
      return { projectId: record.projectId }
    },
  }

  return ((request: OwnerRequest) => (ops[request.op] as (request: OwnerRequest) => Promise<unknown>)(request)) as Owner
}

const LINE_LIMIT = 64 * 1024

/**
 * The owner's socket: one JSON request and one JSON answer per connection. Its folder is owner-only, so only this user
 * can connect. A socket that still answers belongs to a serve that runs, so a second serve refuses to start.
 */
export async function serveOwner(path: string, owner: Owner): Promise<() => Promise<void>> {
  if (existsSync(path)) {
    if (await askOwner(path, { op: 'devices' }).then(() => true, () => false)) throw new Error('Another uh-host serve runs.')
    unlinkSync(path)
  }
  const server = createServer((socket) => {
    let text = ''
    socket.setEncoding('utf8')
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk: string) => {
      text += chunk
      if (text.length > LINE_LIMIT) return void socket.destroy()
      const end = text.indexOf('\n')
      if (end === -1) return
      socket.removeAllListeners('data')
      Promise.resolve()
        .then(() => owner(JSON.parse(text.slice(0, end))))
        .then(
          (answer) => ({ ok: true, answer }),
          (error) => ({ ok: false, message: error instanceof HostError ? error.message : 'uh-host serve failed to do it.' }),
        )
        .then((reply) => socket.end(`${JSON.stringify(reply)}\n`))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => resolve())
  })
  return () => new Promise((resolve) => server.close(() => resolve()))
}

export function askOwner<R extends OwnerRequest>(path: string, request: R): Promise<OwnerAnswers[R['op']]> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let text = ''
    socket.setEncoding('utf8')
    socket.once('error', () => reject(new Error('uh-host serve does not run.')))
    socket.on('data', (chunk: string) => (text += chunk))
    socket.once('end', () => {
      try {
        const reply = JSON.parse(text)
        if (reply.ok) resolve(reply.answer)
        else reject(new Error(reply.message))
      } catch {
        reject(new Error('uh-host serve gave no answer.'))
      }
    })
    // Not `end`: a socket that ends its side closes the serve side before the answer.
    socket.write(`${JSON.stringify(request)}\n`)
  })
}
