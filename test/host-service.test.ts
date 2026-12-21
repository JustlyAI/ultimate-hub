import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { type IncomingHttpHeaders, type ServerResponse, createServer } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { type SessionPurpose, signedText } from '../src/host/contract.ts'
import { type Host, startHost } from '../src/host/host.ts'
import { GRANT_FILE } from '../src/host/proxy.ts'
import type { Peer } from '../src/host/tailnet.ts'
import type { Direct } from '../src/main/ultimate.ts'

// The Host reads Ultimate's homes under HOME for a token, so it gets an empty one, never the developer's.
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'host-test-')))
process.env.HOME = temp
after(() => rmSync(temp, { recursive: true, force: true }))

const certFile = join(temp, 'tls-cert.txt')
const keyFile = join(temp, 'tls-private.txt')
execFileSync(
  'openssl',
  ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=host.test', '-addext', 'subjectAltName=DNS:host.test'],
  { stdio: 'ignore' },
)
const cert = readFileSync(certFile, 'utf8')

const PHONE: Peer = { node: 'nPHONE1CNTRL', name: 'pixel-fold', user: 'owner@example.com' }
const tailnet = {
  peer: PHONE as Peer | null,
  self: async () => ({ dns: 'host.test', name: 'host', addresses: ['127.0.0.1'] }),
  async whois(): Promise<Peer> {
    if (!tailnet.peer) throw new Error('no node has this address')
    return tailnet.peer
  },
  cert: async () => ({ cert, key: readFileSync(keyFile, 'utf8') }),
}

/** A fake Ultimate: its status, its event stream with the board, a page, and a page stream that stays open. */
async function fakeUltimate() {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = []
  const state = { status: { result: { busy: 0, waiting: 0, failures: [] as object[] } }, board: [] as object[], heldClosed: 0 }
  const streams = new Map<string, ServerResponse>()
  const server = createServer(async (request, response) => {
    seen.push({ url: request.url!, headers: request.headers })
    let body = ''
    for await (const chunk of request) body += chunk
    const url = new URL(request.url!, 'http://fake')
    const subscription = /^\/api\/events\/(\w+)$/.exec(url.pathname)
    if (url.pathname === '/api/extensions/status/actions/status') response.end(JSON.stringify(state.status))
    else if (url.pathname === '/api/events') {
      const id = `s${streams.size}`
      streams.set(id, response)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(`event: stream\ndata: ${JSON.stringify({ id })}\n\nevent: conversations\ndata: []\n\nevent: tasks\ndata: {"tasks":{}}\n\n`)
    } else if (subscription) {
      const spec = JSON.parse(body).subscribe[0]
      streams.get(subscription[1])!.write(`event: doc\ndata: ${spec.sub}\ndata: ${JSON.stringify({ kind: 'board', value: { messages: state.board } })}\n\n`)
      response.end(JSON.stringify({ ok: true, refused: {} }))
    } else if (url.pathname === '/held') {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(': open\n\n')
      response.once('close', () => state.heldClosed++)
    } else {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end(`page ${url.pathname}`)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const proxied = () => seen.filter(({ url }) => !url.startsWith('/api/'))
  return { server, port: (server.address() as AddressInfo).port, seen, proxied, state }
}

const alpha = await fakeUltimate()
const beta = await fakeUltimate()
const hidden = await fakeUltimate()
after(() => {
  for (const { server } of [alpha, beta, hidden]) {
    server.closeAllConnections()
    server.close()
  }
})

function project(name: string, port: number, pid: number): Direct {
  const root = join(temp, 'projects', name)
  const home = join(temp, 'ultimate-homes', name)
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  return { root, port, pid, start: 'Sun Dec 20 10:00:00 2026', home }
}
const instances = [project('alpha', alpha.port, 4101), project('beta', beta.port, 4102), project('hidden', hidden.port, 4103)]
const [ALPHA, BETA, HIDDEN] = instances

let skew = 0
const logs: string[] = []
const host: Host = await startHost({
  home: join(temp, 'state'),
  tailnet,
  log: (line) => logs.push(line),
  now: () => Date.now() + skew,
  scan: async () => ({ fresh: true, instances: [...instances] }),
  controlPort: 0,
  firstPagePort: 20000 + Math.floor(Math.random() * 30000),
  scanMs: 50,
  statusMs: 100,
})
after(() => host.stop())
const alphaPage = await host.owner({ op: 'allow', root: ALPHA.root })
const betaPage = await host.owner({ op: 'allow', root: BETA.root })

type Answer = { status: number; body: any; headers: IncomingHttpHeaders }

function call(method: string, path: string, options: { token?: string; body?: unknown; port?: number; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      {
        host: '127.0.0.1',
        port: options.port ?? host.controlPort,
        path,
        method,
        ca: cert,
        servername: 'host.test',
        agent: false,
        headers: { ...(options.token && { authorization: `Bearer ${options.token}` }), ...options.headers },
      },
      async (response) => {
        let text = ''
        for await (const chunk of response) text += chunk
        const json = (response.headers['content-type'] ?? '').startsWith('application/json')
        resolve({ status: response.statusCode!, body: json ? JSON.parse(text) : text, headers: response.headers })
      },
    )
    request.once('error', reject)
    request.end(options.body === undefined ? undefined : JSON.stringify(options.body))
  })
}

type Stream = { status: number; text(): string; closed: Promise<number> }

function stream(path: string, options: { port?: number; headers: Record<string, string> }): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({ host: '127.0.0.1', port: options.port ?? host.controlPort, path, ca: cert, servername: 'host.test', agent: false, headers: options.headers })
    request.once('response', (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => (text += chunk))
      response.on('error', () => {})
      request.on('error', () => {})
      resolve({ status: response.statusCode!, text: () => text, closed: new Promise((done) => response.once('close', () => done(performance.now()))) })
    })
    request.once('error', reject)
    request.end()
  })
}

/** The Host keeps a whois answer for two seconds. */
const outlastWhois = () => new Promise((done) => setTimeout(done, 2100))

/** When the stream closed, or Infinity when it did not close within `ms`. */
const closedWithin = (opened: Stream, ms = 6000) => Promise.race([opened.closed, new Promise<number>((done) => setTimeout(() => done(Infinity), ms))])

async function until<T>(what: string, read: () => T | Promise<T>, timeout = 5000): Promise<NonNullable<T>> {
  const started = performance.now()
  for (;;) {
    const value = await read()
    if (value) return value as NonNullable<T>
    if (performance.now() - started > timeout) assert.fail(`timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 25))
  }
}

const keyPair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' })
type KeyPair = ReturnType<typeof keyPair>
type Phone = { session: KeyPair; alerts: KeyPair; deviceId: string }
const spki = ({ publicKey }: KeyPair) => publicKey.export({ type: 'spki', format: 'der' }).toString('base64')

async function pairRequest(code: string, session = keyPair(), alerts = keyPair()) {
  return call('POST', '/v1/pair', { body: { code, deviceName: 'Pixel Fold', sessionKey: spki(session), alertsKey: spki(alerts) } })
}

const codeOf = (text: string) => text.split(':').at(-1)!

async function pair(): Promise<Phone> {
  const { text } = await host.owner({ op: 'pair' })
  const session = keyPair()
  const alerts = keyPair()
  const accepted = await pairRequest(codeOf(text), session, alerts)
  assert.equal(accepted.status, 202)
  const used = await host.owner({ op: 'code', code: codeOf(text) })
  assert.equal(used.state, 'used')
  if (used.state !== 'used') throw new Error()
  await host.owner({ op: 'decide', pairingId: used.pairingId, approve: true })
  const { body } = await call('GET', `/v1/pair/${accepted.body.pairingId}`)
  return { session, alerts, deviceId: body.deviceId }
}

async function signIn(phone: Phone, purpose: SessionPurpose = 'session', keys = phone[purpose]): Promise<Answer> {
  const challenge = await call('POST', '/v1/auth/challenge', { body: { deviceId: phone.deviceId } })
  assert.equal(challenge.status, 200)
  const { nonce } = challenge.body
  const signature = sign('sha256', Buffer.from(signedText(purpose, host.hostId, phone.deviceId, nonce)), { key: keys.privateKey, dsaEncoding: 'der' }).toString('base64')
  return call('POST', '/v1/auth/session', { body: { deviceId: phone.deviceId, purpose, nonce, signature } })
}

const tokenOf = async (phone: Phone, purpose: SessionPurpose = 'session') => (await signIn(phone, purpose)).body.token as string

async function runningSnapshot(token: string) {
  return until('both projects to run', async () => {
    const { body } = await call('GET', '/v1/snapshot', { token })
    return body.projects?.every((entry: { runtime: string }) => entry.runtime === 'running') && body.projects.length === 2 ? body : null
  })
}

async function pageOf(token: string, projectId: string, generation: string) {
  return call('POST', `/v1/projects/${projectId}/session`, { token, body: { generation, target: { kind: 'question', conversationId: 12, questionId: 340 } } })
}

const cookieHeader = (value: string) => ({ cookie: `__Host-uh-page=${value}` })
const grantOf = (home: string) => JSON.parse(readFileSync(join(home, GRANT_FILE), 'utf8'))

test('a device pairs with a code, the owner approves it on the machine, and it opens a session', async () => {
  const { text, expiresAt } = await host.owner({ op: 'pair' })
  const [scheme, version, dns, port, hostId, code] = text.split(':')
  assert.deepEqual([scheme, version, dns, Number(port), hostId], ['uhpair', '1', 'host.test', host.controlPort, host.hostId])
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{10}$/)
  assert.ok(expiresAt - Date.now() > 4.9 * 60_000 && expiresAt - Date.now() <= 5 * 60_000)

  const session = keyPair()
  const alerts = keyPair()
  const accepted = await pairRequest(code, session, alerts)
  assert.equal(accepted.status, 202)
  assert.deepEqual(Object.keys(accepted.body).sort(), ['expiresAt', 'hostId', 'hostName', 'pairingId'])
  assert.equal(accepted.body.hostId, hostId)
  assert.deepEqual((await call('GET', `/v1/pair/${accepted.body.pairingId}`)).body, { state: 'pending' })

  const used = await host.owner({ op: 'code', code })
  assert.deepEqual(used.state === 'used' && [used.deviceName, used.node, used.user], ['Pixel Fold', PHONE.name, PHONE.user])
  if (used.state !== 'used') throw new Error()
  await host.owner({ op: 'decide', pairingId: used.pairingId, approve: true })
  const approved = (await call('GET', `/v1/pair/${accepted.body.pairingId}`)).body
  assert.equal(approved.state, 'approved')
  assert.deepEqual(approved.capabilities, ['inventory', 'page', 'alerts'])

  const phone = { session, alerts, deviceId: approved.deviceId }
  const opened = await signIn(phone)
  assert.equal(opened.status, 200)
  assert.equal(opened.body.purpose, 'session')
  assert.ok(opened.body.expiresAt - Date.now() > 14.9 * 60_000 && opened.body.expiresAt - Date.now() <= 15 * 60_000)
  assert.equal((await call('GET', '/v1/snapshot', { token: opened.body.token })).status, 200)
  const { devices } = await host.owner({ op: 'devices' })
  assert.ok(devices.some((device) => device.deviceId === phone.deviceId && device.revokedAt === null))
})

test('the owner can deny a pairing, and the device learns it', async () => {
  const { text } = await host.owner({ op: 'pair' })
  const accepted = await pairRequest(codeOf(text))
  const used = await host.owner({ op: 'code', code: codeOf(text) })
  if (used.state !== 'used') throw new Error()
  await host.owner({ op: 'decide', pairingId: used.pairingId, approve: false })
  assert.deepEqual((await call('GET', `/v1/pair/${accepted.body.pairingId}`)).body, { state: 'denied' })
})

test('an expired, a replayed, and another Host code are refused', async () => {
  const used = await host.owner({ op: 'pair' })
  assert.equal((await pairRequest(codeOf(used.text))).status, 202)
  const replayed = await pairRequest(codeOf(used.text))
  assert.deepEqual([replayed.status, replayed.body.error.code], [410, 'expired'])

  const other = await pairRequest('K7M2QX9TBR')
  assert.deepEqual([other.status, other.body.error.code], [410, 'expired'])

  const late = await host.owner({ op: 'pair' })
  skew = 5 * 60_000
  try {
    const expired = await pairRequest(codeOf(late.text))
    assert.deepEqual([expired.status, expired.body.error.code], [410, 'expired'])
    assert.deepEqual(await host.owner({ op: 'code', code: codeOf(late.text) }), { state: 'expired' })
  } finally {
    skew = 0
  }
})

test('a pairing that the owner does not answer in five minutes expires', async () => {
  const { text } = await host.owner({ op: 'pair' })
  const accepted = await pairRequest(codeOf(text))
  skew = 5 * 60_000
  try {
    assert.deepEqual((await call('GET', `/v1/pair/${accepted.body.pairingId}`)).body, { state: 'expired' })
    const used = await host.owner({ op: 'code', code: codeOf(text) })
    if (used.state !== 'used') throw new Error()
    await assert.rejects(host.owner({ op: 'decide', pairingId: used.pairingId, approve: true }))
  } finally {
    skew = 0
  }
})

test('a signature by the wrong key, a used nonce, and an expired nonce are refused', async () => {
  const phone = await pair()
  const crossed = await signIn(phone, 'session', phone.alerts)
  assert.deepEqual([crossed.status, crossed.body.error.code], [403, 'denied'])
  const stranger = await signIn(phone, 'session', keyPair())
  assert.deepEqual([stranger.status, stranger.body.error.code], [403, 'denied'])

  const { body: challenge } = await call('POST', '/v1/auth/challenge', { body: { deviceId: phone.deviceId } })
  const signature = sign('sha256', Buffer.from(signedText('session', host.hostId, phone.deviceId, challenge.nonce)), { key: phone.session.privateKey, dsaEncoding: 'der' }).toString('base64')
  const request = { deviceId: phone.deviceId, purpose: 'session', nonce: challenge.nonce, signature }
  assert.equal((await call('POST', '/v1/auth/session', { body: request })).status, 200)
  const again = await call('POST', '/v1/auth/session', { body: request })
  assert.deepEqual([again.status, again.body.error.code], [410, 'expired'])

  const { body: late } = await call('POST', '/v1/auth/challenge', { body: { deviceId: phone.deviceId } })
  skew = 60_000
  try {
    const lateSignature = sign('sha256', Buffer.from(signedText('session', host.hostId, phone.deviceId, late.nonce)), { key: phone.session.privateKey, dsaEncoding: 'der' }).toString('base64')
    const expired = await call('POST', '/v1/auth/session', { body: { ...request, nonce: late.nonce, signature: lateSignature } })
    assert.deepEqual([expired.status, expired.body.error.code], [410, 'expired'])
  } finally {
    skew = 0
  }
})

test('a session token and an alerts token cannot stand in for each other', async () => {
  const phone = await pair()
  const session = await tokenOf(phone, 'session')
  const alerts = await signIn(phone, 'alerts')
  assert.equal(alerts.body.purpose, 'alerts')
  assert.ok(alerts.body.expiresAt - Date.now() > 11.9 * 60 * 60_000)

  const snapshotByAlerts = await call('GET', '/v1/snapshot', { token: alerts.body.token })
  assert.deepEqual([snapshotByAlerts.status, snapshotByAlerts.body.error.code], [401, 'unauthenticated'])
  const alertsBySession = await call('GET', '/v1/alerts', { token: session })
  assert.deepEqual([alertsBySession.status, alertsBySession.body.error.code], [401, 'unauthenticated'])
  assert.equal((await call('GET', '/v1/snapshot', { token: session })).status, 200)
  const opened = await stream('/v1/alerts', { headers: { authorization: `Bearer ${alerts.body.token}` } })
  assert.equal(opened.status, 200)
  assert.equal((await call('GET', '/v1/snapshot')).status, 401)
})

test('a session expires after 15 minutes', async () => {
  const token = await tokenOf(await pair())
  skew = 15 * 60_000
  try {
    assert.equal((await call('GET', '/v1/snapshot', { token })).status, 401)
  } finally {
    skew = 0
  }
})

test('the snapshot shows only allowed projects, and no path, port of Ultimate, pid, or token', async () => {
  const token = await tokenOf(await pair())
  const snapshot = await runningSnapshot(token)
  assert.deepEqual(snapshot.projects.map(({ projectId }: { projectId: string }) => projectId).sort(), [alphaPage.projectId, betaPage.projectId].sort())
  const fixture = JSON.parse(readFileSync(new URL('fixtures/host-v1/snapshot.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(snapshot).sort(), Object.keys(fixture).sort())
  for (const entry of snapshot.projects) assert.deepEqual(Object.keys(entry).sort(), Object.keys(fixture.projects[0]).sort())
  assert.deepEqual(
    snapshot.projects.map(({ name, folder, page }: { name: string; folder: string; page: boolean }) => [name, folder, page]).sort(),
    [
      ['alpha', 'alpha', true],
      ['beta', 'beta', true],
    ],
  )

  const strings: string[] = []
  const numbers: number[] = []
  const walk = (value: unknown) => {
    if (typeof value === 'string') strings.push(value)
    else if (typeof value === 'number') numbers.push(value)
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(snapshot)
  for (const text of strings) {
    assert.ok(!text.includes('/'), `no path: ${text}`)
    assert.ok(!text.startsWith('uh'), `no token: ${text}`)
    assert.ok(!text.includes('Dec'), `no start time: ${text}`)
  }
  for (const forbidden of [alpha.port, beta.port, hidden.port, ...instances.map(({ pid }) => pid)]) assert.ok(!numbers.includes(forbidden), `no port or pid: ${forbidden}`)

  const questions = await call('GET', '/v1/questions', { token })
  assert.deepEqual(questions.body.projects.map(({ projectId }: { projectId: string }) => projectId).sort(), [alphaPage.projectId, betaPage.projectId].sort())
  assert.ok(!existsSync(join(HIDDEN.home, GRANT_FILE)), 'a project that is not allowed gets no grant')
})

test('a page session gives the project origin, the Host path, and a cookie, and the proxy serves the page', async () => {
  const token = await tokenOf(await pair())
  const project = (await runningSnapshot(token)).projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
  const page = await pageOf(token, alphaPage.projectId, project.generation)
  assert.equal(page.status, 200)
  assert.deepEqual(Object.keys(page.body).sort(), ['cookie', 'generation', 'origin', 'path'])
  assert.equal(page.body.origin, `https://host.test:${alphaPage.pagePort}`)
  assert.equal(page.body.path, '/?conversation=12&message=340')
  assert.equal(page.body.cookie.name, '__Host-uh-page')
  assert.ok(page.body.cookie.expiresAt > Date.now())

  const served = await call('GET', '/files', { port: alphaPage.pagePort, headers: { host: `host.test:${alphaPage.pagePort}`, ...cookieHeader(page.body.cookie.value) } })
  assert.deepEqual([served.status, served.body], [200, 'page /files'])
  const refused = await call('GET', '/files', { port: alphaPage.pagePort })
  assert.equal(refused.status, 403)
  assert.match(refused.body, /Access unavailable/)

  const grant = grantOf(ALPHA.home)
  assert.deepEqual(Object.keys(grant).sort(), ['origin', 'secret'])
  assert.equal(grant.origin, page.body.origin)
  assert.equal(statSync(join(ALPHA.home, GRANT_FILE)).mode & 0o777, 0o600)
})

test('allowing a project again keeps its id and its port', async () => {
  assert.deepEqual(await host.owner({ op: 'allow', root: ALPHA.root }), alphaPage)
})

test('the proxy strips cookies, an inbound grant, and forwarding headers, adds its own grant, and keeps Host', async () => {
  const token = await tokenOf(await pair())
  const project = (await runningSnapshot(token)).projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
  const { body } = await pageOf(token, alphaPage.projectId, project.generation)
  const before = alpha.proxied().length
  const served = await call('POST', '/api-like/submit', {
    port: alphaPage.pagePort,
    body: { text: 'hello' },
    headers: {
      host: `host.test:${alphaPage.pagePort}`,
      cookie: `other=1; __Host-uh-page=${body.cookie.value}; theme=dark`,
      'x-uh-host-grant': 'forged',
      'x-forwarded-for': '100.64.0.9',
      'x-forwarded-host': 'evil.test',
      forwarded: 'for=100.64.0.9',
      'tailscale-user-login': 'someone@example.com',
      'x-uh-token': 'ab'.repeat(32),
      'content-type': 'application/json',
    },
  })
  assert.equal(served.status, 200)
  const forwarded = alpha.proxied().slice(before)
  assert.equal(forwarded.length, 1)
  const { headers } = forwarded[0]
  assert.equal(headers.host, `host.test:${alphaPage.pagePort}`)
  assert.equal(headers['x-uh-host-grant'], grantOf(ALPHA.home).secret)
  for (const name of ['cookie', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'tailscale-user-login', 'x-uh-token'])
    assert.equal(headers[name], undefined, name)

  for (const fake of [alpha, beta, hidden])
    for (const { headers: seen } of fake.seen) {
      assert.equal(seen.cookie, undefined)
      assert.notEqual(seen['x-uh-host-grant'], 'forged')
      assert.ok(!Object.keys(seen).some((name) => name.startsWith('x-forwarded-') || name === 'forwarded'))
    }
})

test('a WebSocket upgrade is refused on a page origin', async () => {
  const token = await tokenOf(await pair())
  const project = (await runningSnapshot(token)).projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
  const { body } = await pageOf(token, alphaPage.projectId, project.generation)
  const before = alpha.proxied().length
  const answer = await call('GET', '/socket', { port: alphaPage.pagePort, headers: { ...cookieHeader(body.cookie.value), connection: 'Upgrade', upgrade: 'websocket' } }).catch(() => null)
  assert.ok(answer === null || answer.status === 403)
  assert.equal(alpha.proxied().length, before)
})

test('a project A cookie is refused on project B port', async () => {
  const token = await tokenOf(await pair())
  const project = (await runningSnapshot(token)).projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
  const { body } = await pageOf(token, alphaPage.projectId, project.generation)
  const before = beta.proxied().length
  const crossed = await call('GET', '/', { port: betaPage.pagePort, headers: cookieHeader(body.cookie.value) })
  assert.equal(crossed.status, 403)
  assert.equal(beta.proxied().length, before)
})

test('a stale generation is refused for a page session, and a new process ends the old cookies and secret', async () => {
  const token = await tokenOf(await pair())
  const before = (await runningSnapshot(token)).projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
  const wrong = await pageOf(token, alphaPage.projectId, 'g_NOTCURRENT00000')
  assert.deepEqual([wrong.status, wrong.body.error.code], [409, 'stale'])
  const { body } = await pageOf(token, alphaPage.projectId, before.generation)
  const oldSecret = grantOf(ALPHA.home).secret
  const open = await stream('/held', { port: alphaPage.pagePort, headers: cookieHeader(body.cookie.value) })
  assert.equal(open.status, 200)

  ALPHA.pid = 4201
  const after = await until('a new generation', async () => {
    const { body: snapshot } = await call('GET', '/v1/snapshot', { token })
    const entry = snapshot.projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
    return entry.generation !== before.generation && entry.generation !== null ? entry : null
  })
  assert.ok((await closedWithin(open)) < Infinity, 'the old page request closed')
  const old = await call('GET', '/', { port: alphaPage.pagePort, headers: cookieHeader(body.cookie.value) })
  assert.equal(old.status, 403)
  const stale = await pageOf(token, alphaPage.projectId, before.generation)
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'stale'])
  await until('a new secret on disk', () => grantOf(ALPHA.home).secret !== oldSecret)
  const fresh = await pageOf(token, alphaPage.projectId, after.generation)
  assert.equal((await call('GET', '/', { port: alphaPage.pagePort, headers: cookieHeader(fresh.body.cookie.value) })).status, 200)
})

/** A device with an open event stream and an open page request. */
async function openEverything() {
  const phone = await pair()
  const token = await tokenOf(phone)
  const project = (await runningSnapshot(token)).projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId)
  const { body } = await pageOf(token, alphaPage.projectId, project.generation)
  const events = await stream('/v1/events', { headers: { authorization: `Bearer ${token}` } })
  await until('the first snapshot', () => events.text().includes('event: snapshot'))
  const held = alpha.state.heldClosed
  const page = await stream('/held', { port: alphaPage.pagePort, headers: cookieHeader(body.cookie.value) })
  await until('the page stream', () => page.text().includes(': open'))
  return { phone, token, cookie: body.cookie.value, events, page, held }
}

test('revoking a device closes its event stream and its page request within 5 seconds', async (t) => {
  const { phone, token, cookie, events, page, held } = await openEverything()
  const started = performance.now()
  assert.deepEqual(await host.owner({ op: 'revoke', deviceId: phone.deviceId }), { revoked: true })
  const [eventsClosed, pageClosed] = await Promise.all([closedWithin(events), closedWithin(page)])
  t.diagnostic(`after revoke: events closed in ${Math.round(eventsClosed - started)} ms, page in ${Math.round(pageClosed - started)} ms`)
  // The contract says at once. The 3-second recheck alone would also pass a 5-second bound.
  assert.ok(eventsClosed - started < 1000, `events closed after ${Math.round(eventsClosed - started)} ms`)
  assert.ok(pageClosed - started < 1000, `page closed after ${Math.round(pageClosed - started)} ms`)
  await until('Ultimate to see the page request end', () => alpha.state.heldClosed > held)
  assert.equal((await call('GET', '/v1/snapshot', { token })).status, 401)
  const challenge = await call('POST', '/v1/auth/challenge', { body: { deviceId: phone.deviceId } })
  assert.deepEqual([challenge.status, challenge.body.error.code], [403, 'denied'])
  assert.equal((await call('GET', '/', { port: alphaPage.pagePort, headers: cookieHeader(cookie) })).status, 403)
})

test('when whois stops naming the device, its stream and page request close within 5 seconds', async (t) => {
  const { events, page } = await openEverything()
  const started = performance.now()
  tailnet.peer = null
  try {
    const [eventsClosed, pageClosed] = await Promise.all([closedWithin(events), closedWithin(page)])
    t.diagnostic(`after whois failed: events closed in ${Math.round(eventsClosed - started)} ms, page in ${Math.round(pageClosed - started)} ms`)
    assert.ok(eventsClosed - started < 5000, `events closed after ${Math.round(eventsClosed - started)} ms`)
    assert.ok(pageClosed - started < 5000, `page closed after ${Math.round(pageClosed - started)} ms`)
    await outlastWhois()
    assert.equal((await call('GET', '/v1/snapshot')).body.error.code, 'denied')
  } finally {
    tailnet.peer = PHONE
    await outlastWhois()
  }
})

test('a device that calls from another tailnet node is denied', async () => {
  const token = await tokenOf(await pair())
  tailnet.peer = { node: 'nOTHER', name: 'laptop', user: PHONE.user }
  try {
    await outlastWhois()
    const answer = await call('GET', '/v1/snapshot', { token })
    assert.deepEqual([answer.status, answer.body.error.code], [403, 'denied'])
  } finally {
    tailnet.peer = PHONE
    await outlastWhois()
  }
})

test('an open question appears by its ids without its text, and alerts open and resolve', async () => {
  const phone = await pair()
  const token = await tokenOf(phone)
  const alertsToken = await tokenOf(phone, 'alerts')
  const alerts = await stream('/v1/alerts', { headers: { authorization: `Bearer ${alertsToken}` } })
  alpha.state.board = [{ id: 340, from: 12, to: 'user', reply: true, state: 'delivered', at: 1000, text: 'Ship it?' }]
  alpha.state.status = { result: { busy: 0, waiting: 1, failures: [] } }
  try {
    const entry = await until('the question', async () => {
      const { body } = await call('GET', '/v1/snapshot', { token })
      return body.projects.find(({ projectId, questions }: { projectId: string; questions: object[] }) => projectId === alphaPage.projectId && questions.length > 0)
    })
    assert.deepEqual(entry.questions, [{ questionId: 340, conversationId: 12, at: 1000 }])
    assert.equal(entry.status.questions, 1)
    const { body: questions } = await call('GET', '/v1/questions', { token })
    assert.deepEqual(
      questions.projects.find(({ projectId }: { projectId: string }) => projectId === alphaPage.projectId),
      { projectId: alphaPage.projectId, available: true, questions: [{ questionId: 340, conversationId: 12, at: 1000 }] },
    )
    assert.ok(!JSON.stringify(questions).includes('Ship it'))

    await until('the alert', () => alerts.text().includes('event: alert'))
    const alert = JSON.parse(/event: alert\ndata: (.*)\n/.exec(alerts.text())![1])
    assert.deepEqual(Object.keys(alert).sort(), ['at', 'id', 'type'])
    assert.equal(alert.type, 'question')
    const target = await call('GET', `/v1/alerts/${alert.id}`, { token })
    assert.deepEqual(target.body, { id: alert.id, type: 'question', projectId: alphaPage.projectId, generation: entry.generation, target: { kind: 'question', conversationId: 12, questionId: 340 } })
    assert.equal((await call('GET', `/v1/alerts/${alert.id}`, { token: alertsToken })).status, 401)

    alpha.state.board = []
    alpha.state.status = { result: { busy: 0, waiting: 0, failures: [] } }
    await until('the alert to resolve', () => alerts.text().includes(`event: resolved\ndata: ${JSON.stringify(alert)}`))
    assert.equal((await call('GET', `/v1/alerts/${alert.id}`, { token })).status, 404)
  } finally {
    alpha.state.board = []
    alpha.state.status = { result: { busy: 0, waiting: 0, failures: [] } }
  }
})

test('the operations that v1 does not offer answer unsupported', async () => {
  const token = await tokenOf(await pair())
  for (const [method, path] of [
    ['GET', '/v1/preferences'],
    ['PUT', '/v1/preferences'],
    ['GET', `/v1/projects/${alphaPage.projectId}/handoff`],
    ['PUT', `/v1/projects/${alphaPage.projectId}/handoff`],
    ['POST', `/v1/projects/${alphaPage.projectId}/actions`],
    ['GET', '/v1/operations/OP1'],
    ['GET', '/v1/launch-profiles'],
    ['POST', `/v1/projects/${alphaPage.projectId}/terminal`],
  ]) {
    const answer = await call(method, path, { token })
    assert.deepEqual([answer.status, answer.body.error.code], [501, 'unsupported'], `${method} ${path}`)
  }
})

test('a project that stops stays in the snapshot as stopped, without a page, a grant, or a questions entry', async () => {
  const token = await tokenOf(await pair())
  await runningSnapshot(token)
  instances.splice(instances.indexOf(BETA), 1)
  try {
    const stopped = await until('beta to stop', async () => {
      const { body } = await call('GET', '/v1/snapshot', { token })
      return body.projects.find(({ projectId, runtime }: { projectId: string; runtime: string }) => projectId === betaPage.projectId && runtime === 'stopped')
    })
    assert.deepEqual(
      { generation: stopped.generation, page: stopped.page, status: stopped.status, questions: stopped.questions },
      { generation: null, page: false, status: null, questions: [] },
    )
    const { body: questions } = await call('GET', '/v1/questions', { token })
    assert.deepEqual(questions.projects.map(({ projectId }: { projectId: string }) => projectId), [alphaPage.projectId])
    await until('the grant file to go', () => !existsSync(join(BETA.home, GRANT_FILE)))
    const page = await pageOf(token, betaPage.projectId, 'g_ANYTHING000000')
    assert.deepEqual([page.status, page.body.error.code], [409, 'stale'])
  } finally {
    instances.push(BETA)
  }
  await runningSnapshot(token)
  await until('a grant for the new run', () => existsSync(join(BETA.home, GRANT_FILE)))
})

test('denying a project hides it, removes its grant, and closes its origin', async () => {
  const token = await tokenOf(await pair())
  await runningSnapshot(token)
  assert.ok(existsSync(join(BETA.home, GRANT_FILE)))
  await host.owner({ op: 'deny', root: BETA.root })
  const { body } = await call('GET', '/v1/snapshot', { token })
  assert.deepEqual(body.projects.map(({ projectId }: { projectId: string }) => projectId), [alphaPage.projectId])
  await until('the grant file to go', () => !existsSync(join(BETA.home, GRANT_FILE)))
  await assert.rejects(call('GET', '/', { port: betaPage.pagePort }))
  const { projects } = await host.owner({ op: 'projects' })
  assert.deepEqual(projects.find(({ projectId }) => projectId === betaPage.projectId)?.allowed, false)
})

test('the log has no path, token, code, or cookie', () => {
  const text = logs.join('\n')
  assert.ok(!text.includes(temp), text)
  assert.ok(!/uh[spag]_/.test(text), text)
})
