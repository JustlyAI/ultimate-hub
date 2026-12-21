import type { IncomingMessage, ServerResponse } from 'node:http'
import { type OpenAlert, alertEvents } from './alerts.ts'
import { type Auth, isP256Key } from './auth.ts'
import {
  type Capability,
  ERROR_STATUS,
  type PageRequest,
  type PageSession,
  type PageTarget,
  type PairRequest,
  PROTOCOL,
  type Questions,
  type SessionPurpose,
  type SessionRequest,
  type Snapshot,
  pathOf,
} from './contract.ts'
import { HostError } from './error.ts'
import type { Holds } from './holds.ts'
import type { Inventory, View } from './inventory.ts'
import { PAGE_COOKIE, type Proxy } from './proxy.ts'
import type { Device, Store } from './store.ts'
import type { Peer, PeerOf } from './tailnet.ts'

const BODY_LIMIT = 64 * 1024

type Open = { request: IncomingMessage; response: ServerResponse; peer: Peer; params: string[] }
type Signed = Open & { device: Device; expiresAt: number }
type Reply = { status: number; body: unknown } | 'streaming'
type Route = { method: string; path: RegExp } & (
  | { auth: 'none'; run(call: Open): Reply | Promise<Reply> }
  | { auth: SessionPurpose; capability: Capability; run(call: Signed): Reply | Promise<Reply> }
)

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  let text = ''
  for await (const chunk of request.setEncoding('utf8')) {
    text += chunk
    if (text.length > BODY_LIMIT) throw new HostError('invalid', 'The request is too large.')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new HostError('invalid', 'The request is not JSON.')
  }
}

const invalid = (what: string) => new HostError('invalid', `The request has no valid ${what}.`)
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

function parsePairRequest(body: unknown): PairRequest {
  const { code, deviceName, sessionKey, alertsKey } = (body ?? {}) as Record<string, unknown>
  if (!isText(code, 16)) throw invalid('code')
  if (!isText(deviceName, 60) || /\p{Cc}/u.test(deviceName) || deviceName.trim() === '') throw invalid('deviceName')
  if (!isText(sessionKey, 512) || !isP256Key(sessionKey)) throw invalid('sessionKey')
  if (!isText(alertsKey, 512) || !isP256Key(alertsKey) || alertsKey === sessionKey) throw invalid('alertsKey')
  return { code: code.toUpperCase(), deviceName: deviceName.trim(), sessionKey, alertsKey }
}

function parseSessionRequest(body: unknown): SessionRequest {
  const { deviceId, purpose, nonce, signature } = (body ?? {}) as Record<string, unknown>
  if (!isText(deviceId, 64)) throw invalid('deviceId')
  if (purpose !== 'session' && purpose !== 'alerts') throw invalid('purpose')
  if (!isText(nonce, 64)) throw invalid('nonce')
  if (!isText(signature, 256)) throw invalid('signature')
  return { deviceId, purpose, nonce, signature }
}

function parseTarget(target: unknown): PageTarget {
  const { kind, conversationId, questionId } = (target ?? {}) as Record<string, unknown>
  if (kind === 'project') return { kind }
  if (kind === 'conversation' && isId(conversationId)) return { kind, conversationId }
  if (kind === 'question' && isId(conversationId) && isId(questionId)) return { kind, conversationId, questionId }
  throw invalid('target')
}

function parsePageRequest(body: unknown): PageRequest {
  const { generation, target } = (body ?? {}) as Record<string, unknown>
  if (!isText(generation, 64)) throw invalid('generation')
  return { generation, target: parseTarget(target) }
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

export type ApiOptions = {
  store: Store
  hostName: string
  auth: Auth
  inventory: Inventory
  proxy: Proxy
  holds: Holds
  peerOf: PeerOf
  now: () => number
  heartbeatMs: number
  log: (line: string) => void
}

/** The control API of docs/host-v1.md. `changed` sends each open stream what changed. */
export function createApi({ store, hostName, auth, inventory, proxy, holds, peerOf, now, heartbeatMs, log }: ApiOptions) {
  const hostId = store.read().hostId
  const snapshotStreams = new Set<(view: View) => void>()
  const alertStreams = new Set<(alerts: Map<string, OpenAlert>) => void>()

  const visible = (projectId: string) => store.read().projects.some((record) => record.projectId === projectId && record.allowed)

  function snapshotFor(device: Device): Snapshot {
    const { boot, revision, fresh, observedAt, projects } = inventory.view()
    return {
      protocol: PROTOCOL,
      hostId,
      hostName,
      boot,
      revision,
      fresh,
      observedAt,
      projects: projects.map(({ available: _, ...project }) => ({
        ...project,
        page: device.capabilities.includes('page') && project.generation !== null && proxy.serves(project.projectId),
      })),
    }
  }

  /** A server-sent event stream that ends with the token, the device's access, or the client. */
  function openStream({ request, response, device, expiresAt }: Signed, onClose: () => void) {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    // A client must see the stream open before the first event, which can be a heartbeat 15 seconds later.
    response.flushHeaders()
    const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), heartbeatMs)
    const release = holds.add({
      deviceId: device.deviceId,
      projectId: null,
      address: request.socket.remoteAddress!,
      live: () => now() < expiresAt,
      close: () => response.destroy(),
    })
    response.once('close', () => {
      clearInterval(heartbeat)
      release()
      onClose()
    })
    return (event: string, data: unknown) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const session = (method: string, path: RegExp, capability: Capability, run: (call: Signed) => Reply | Promise<Reply>): Route => ({ method, path, auth: 'session', capability, run })
  const unsupported = (method: string, path: RegExp) =>
    session(method, path, 'inventory', () => {
      throw new HostError('unsupported', 'This Host does not offer this operation.')
    })

  const routes: Route[] = [
    {
      method: 'POST',
      path: /^\/v1\/pair$/,
      auth: 'none',
      async run({ request, peer }) {
        const accepted = auth.pair(parsePairRequest(await bodyOf(request)), peer)
        return { status: 202, body: { ...accepted, hostId, hostName } }
      },
    },
    { method: 'GET', path: /^\/v1\/pair\/(\w+)$/, auth: 'none', run: ({ peer, params: [id] }) => ({ status: 200, body: auth.pairState(id, peer) }) },
    {
      method: 'POST',
      path: /^\/v1\/auth\/challenge$/,
      auth: 'none',
      async run({ request, peer }) {
        const { deviceId } = ((await bodyOf(request)) ?? {}) as Record<string, unknown>
        if (!isText(deviceId, 64)) throw invalid('deviceId')
        return { status: 200, body: auth.challenge(deviceId, peer) }
      },
    },
    {
      method: 'POST',
      path: /^\/v1\/auth\/session$/,
      auth: 'none',
      run: async ({ request, peer }) => ({ status: 200, body: auth.session(parseSessionRequest(await bodyOf(request)), peer) }),
    },
    session('GET', /^\/v1\/snapshot$/, 'inventory', ({ device }) => ({ status: 200, body: snapshotFor(device) })),
    session('GET', /^\/v1\/events$/, 'inventory', (call) => {
      const write = openStream(call, () => snapshotStreams.delete(stream))
      const stream = () => write('snapshot', snapshotFor(call.device))
      snapshotStreams.add(stream)
      stream()
      return 'streaming'
    }),
    session('GET', /^\/v1\/questions$/, 'inventory', () => {
      const { revision, projects } = inventory.view()
      const body: Questions = {
        hostId,
        revision,
        projects: projects.filter(({ runtime }) => runtime === 'running').map(({ projectId, available, questions }) => ({ projectId, available, questions })),
      }
      return { status: 200, body }
    }),
    session('POST', /^\/v1\/projects\/(\w+)\/session$/, 'page', async ({ request, device, params: [projectId] }) => {
      const { generation, target } = parsePageRequest(await bodyOf(request))
      if (!visible(projectId)) throw new HostError('not_found', 'No such project.')
      if (inventory.running(projectId)?.generation !== generation) throw new HostError('stale', 'The project restarted or stopped.')
      if (!proxy.serves(projectId)) throw new HostError('unreachable', 'The Host cannot serve this project page now.')
      const { value, expiresAt } = proxy.issue(device.deviceId, projectId, generation)
      const body: PageSession = { origin: proxy.originOf(projectId), path: pathOf(target), generation, cookie: { name: PAGE_COOKIE, value, expiresAt } }
      return { status: 200, body }
    }),
    {
      method: 'GET',
      path: /^\/v1\/alerts$/,
      auth: 'alerts',
      capability: 'alerts',
      run(call) {
        const write = openStream(call, () => alertStreams.delete(stream))
        let sent = new Map<string, OpenAlert>()
        const stream = (current: Map<string, OpenAlert>) => {
          for (const { event, alert } of alertEvents(sent, current)) write(event, alert)
          sent = current
        }
        alertStreams.add(stream)
        stream(inventory.alerts())
        return 'streaming'
      },
    },
    session('GET', /^\/v1\/alerts\/(\w+)$/, 'inventory', ({ params: [id] }) => {
      const alert = inventory.alerts().get(id)
      if (!alert || !visible(alert.projectId)) throw new HostError('not_found', 'No such alert.')
      const { at: _, ...target } = alert
      return { status: 200, body: target }
    }),
    unsupported('GET', /^\/v1\/preferences$/),
    unsupported('PUT', /^\/v1\/preferences$/),
    unsupported('GET', /^\/v1\/projects\/\w+\/handoff$/),
    unsupported('PUT', /^\/v1\/projects\/\w+\/handoff$/),
    unsupported('POST', /^\/v1\/projects\/\w+\/actions$/),
    unsupported('GET', /^\/v1\/operations\/\w+$/),
    unsupported('GET', /^\/v1\/launch-profiles$/),
    unsupported('POST', /^\/v1\/projects\/\w+\/terminal$/),
  ]

  async function handle(request: IncomingMessage, response: ServerResponse) {
    try {
      // Every request, even one for a path that does not exist, must come from a tailnet node that whois can name.
      const peer = await peerOf(request.socket.remoteAddress).catch(() => {
        throw new HostError('denied', 'The Host cannot name the tailnet node of this call.')
      })
      const path = new URL(request.url ?? '/', 'https://host').pathname
      let params: string[] = []
      const route = routes.find((candidate) => {
        const match = candidate.method === request.method && candidate.path.exec(path)
        if (match) params = match.slice(1)
        return Boolean(match)
      })
      if (!route) throw new HostError('not_found', 'No such operation.')
      let reply: Reply
      if (route.auth === 'none') reply = await route.run({ request, response, peer, params })
      else {
        const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1]
        if (!token) throw new HostError('unauthenticated', 'No session.')
        const { device, expiresAt } = auth.authorize(token, route.auth, peer)
        if (!device.capabilities.includes(route.capability)) throw new HostError('denied', 'This device lacks the capability.')
        reply = await route.run({ request, response, peer, params, device, expiresAt })
      }
      if (reply !== 'streaming') send(response, reply.status, reply.body)
    } catch (error) {
      if (response.headersSent) return void response.destroy()
      if (!(error instanceof HostError)) log(`control: ${String(error)}`)
      const { code, message } = error instanceof HostError ? error : new HostError('uncertain', 'The Host failed.')
      send(response, ERROR_STATUS[code], { error: { code, message } })
    }
  }

  return {
    handle,
    changed(view: View, alerts: Map<string, OpenAlert>) {
      for (const stream of snapshotStreams) stream(view)
      for (const stream of alertStreams) stream(alerts)
    },
  }
}
