import { rename, rm, writeFile } from 'node:fs/promises'
import { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import type { Auth } from './auth.ts'
import type { Holds } from './holds.ts'
import { randomId, secret } from './ids.ts'
import type { Run } from './inventory.ts'
import type { TlsServers } from './listen.ts'
import type { PeerOf } from './tailnet.ts'

export const PAGE_COOKIE = '__Host-uh-page'
const PAGE_MS = 8 * 60 * 60_000
/** The file that the uh-host extension of Ultimate reads, in the project's Ultimate home. Its contract is in the extension. */
export const GRANT_FILE = 'uh-host.json'

/** A page cookie: one device, one project, one process of it. */
type Grant = { deviceId: string; projectId: string; generation: string; expiresAt: number }
/** The secret that the proxy adds to each request it forwards, for one process of a project. */
type Key = { generation: string; secret: string; home: string }

// Hop-by-hop headers, and those that only the proxy may set or that a client could use to pose as someone else.
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
const dropped = (name: string) =>
  HOP.has(name) || name === 'cookie' || name === 'x-uh-host-grant' || name === 'x-uh-token' || name === 'forwarded' || name.startsWith('x-forwarded-') || name.startsWith('tailscale-')

function headersOf(headers: IncomingHttpHeaders, drop: (name: string) => boolean): OutgoingHttpHeaders {
  const kept: OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) if (value !== undefined && !drop(name)) kept[name] = value
  return kept
}

function cookieOf(header: string | undefined): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const [name, ...value] = part.trim().split('=')
    if (name === PAGE_COOKIE) return value.join('=')
  }
  return undefined
}

const UNAVAILABLE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Access unavailable</title><p>Access unavailable</p>\n'

function unavailable(response: ServerResponse) {
  response.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  response.end(UNAVAILABLE)
}

async function writeGrantFile(home: string, grant: { origin: string; secret: string }) {
  const temporary = join(home, `.${GRANT_FILE}.${randomId(8)}`)
  await writeFile(temporary, JSON.stringify(grant), { mode: 0o600, flag: 'wx' })
  await rename(temporary, join(home, GRANT_FILE))
}

export type ProxyOptions = {
  dns: string
  addresses: string[]
  servers: TlsServers
  auth: Auth
  holds: Holds
  peerOf: PeerOf
  running(projectId: string): Run | null
  now: () => number
  log: (line: string) => void
}

/**
 * One HTTPS origin for each allowed project, on its own port, that forwards to the project's Ultimate on loopback. A
 * request needs the page cookie of an approved device that calls from its own node, for this project and its current
 * process. The forwarded request has no cookie, keeps its Host, and carries the secret that the extension checks.
 */
export function createProxy({ dns, addresses, servers, auth, holds, peerOf, running, now, log }: ProxyOptions) {
  const listeners = new Map<string, { port: number; close(): Promise<void> }>()
  const keys = new Map<string, Key>()
  const grants = new Map<string, Grant>()
  let files = Promise.resolve()

  const originOf = (port: number) => `https://${dns}:${port}`

  /** Writes and removes of grant files, in order, so that the newest secret is the one on disk. */
  const onDisk = (change: () => Promise<void>) => (files = files.then(change).catch((error) => log(`grant file: ${String(error)}`)))

  async function forward(projectId: string, request: IncomingMessage, response: ServerResponse) {
    const value = cookieOf(request.headers.cookie)
    const grant = value === undefined ? undefined : grants.get(value)
    if (!request.url?.startsWith('/') || !grant || grant.projectId !== projectId || grant.expiresAt <= now()) return unavailable(response)
    const address = request.socket.remoteAddress!
    const peer = await peerOf(address).catch(() => null)
    const live = () => {
      const run = running(projectId)
      return grants.get(value!) === grant && grant.expiresAt > now() && run?.generation === grant.generation && keys.get(projectId)?.generation === run.generation
    }
    if (!peer || !auth.allows(grant.deviceId, peer, 'page') || !live()) return unavailable(response)
    const run = running(projectId)!
    const upstream = httpRequest({
      host: '127.0.0.1',
      port: run.port,
      method: request.method,
      path: request.url,
      setHost: false,
      agent: false,
      headers: { ...headersOf(request.headers, dropped), 'x-uh-host-grant': keys.get(projectId)!.secret },
    })
    const release = holds.add({
      deviceId: grant.deviceId,
      projectId,
      address,
      live,
      close() {
        upstream.destroy()
        request.socket.destroy()
      },
    })
    response.once('close', () => {
      release()
      upstream.destroy()
    })
    upstream.once('response', (answer) => {
      response.writeHead(answer.statusCode ?? 502, headersOf(answer.headers, (name) => HOP.has(name)))
      response.flushHeaders()
      answer.pipe(response)
    })
    upstream.once('error', () => (response.headersSent ? response.destroy() : unavailable(response)))
    request.pipe(upstream)
  }

  return {
    serves: (projectId: string) => listeners.has(projectId) && keys.has(projectId),
    originOf: (projectId: string) => originOf(listeners.get(projectId)!.port),

    /** Listens for the project, on its saved port if it is free, else on the next free one. Gives the port. */
    async open(projectId: string, port: number): Promise<number> {
      const open = listeners.get(projectId)
      if (open) return open.port
      for (let candidate = port; candidate < port + 100; candidate++) {
        try {
          const listener = await servers.listen(addresses, candidate, (request, response) => {
            forward(projectId, request, response).catch(() => (response.headersSent ? response.destroy() : unavailable(response)))
          })
          listeners.set(projectId, listener)
          return listener.port
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
        }
      }
      throw new Error('No free port for the project page.')
    },

    async close(projectId: string) {
      await listeners.get(projectId)?.close()
      listeners.delete(projectId)
    },

    /** A new process gets a new secret, and every page connection and cookie of the old one ends. */
    changed(projectId: string, run: Run | null) {
      holds.closeWhere((hold) => hold.projectId === projectId)
      for (const [value, grant] of grants) if (grant.projectId === projectId) grants.delete(value)
      const old = keys.get(projectId)
      keys.delete(projectId)
      const listener = listeners.get(projectId)
      if (run && listener) {
        const key = { generation: run.generation, secret: secret('uhg_'), home: run.home }
        keys.set(projectId, key)
        onDisk(() => writeGrantFile(key.home, { origin: originOf(listener.port), secret: key.secret }))
      } else if (old) onDisk(() => rm(join(old.home, GRANT_FILE), { force: true }))
    },

    issue(deviceId: string, projectId: string, generation: string): { value: string; expiresAt: number } {
      for (const [old, grant] of grants) if (grant.expiresAt <= now()) grants.delete(old)
      const value = secret('uhp_')
      const expiresAt = now() + PAGE_MS
      grants.set(value, { deviceId, projectId, generation, expiresAt })
      return { value, expiresAt }
    },

    forget(deviceId: string) {
      for (const [value, grant] of grants) if (grant.deviceId === deviceId) grants.delete(value)
    },

    /** Waits for the grant files that are still being written. */
    settled: () => files,

    async stop() {
      await Promise.all([...listeners.values()].map((listener) => listener.close()))
      listeners.clear()
      for (const { home } of keys.values()) onDisk(() => rm(join(home, GRANT_FILE), { force: true }))
      keys.clear()
      await files
    },
  }
}

export type Proxy = ReturnType<typeof createProxy>
