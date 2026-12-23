import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createSocketServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { turnOf } from '../src/cli/uh.ts'
import { createLifecycle } from '../src/main/lifecycle.ts'
import { createStatusPoller } from '../src/main/ultimate.ts'
import type { TabsState } from '../src/shared/tabs.ts'
import { projectHome, sleep, startOf, until, writeLock, writeSandboxLock } from './support/fixtures.ts'

const UH = join(import.meta.dirname, '../bin/uh.ts')
const home = realpathSync(mkdtempSync(join(tmpdir(), 'uh-test-home-')))
const ROOT = '/projects/alpha'
const DEAD_ROOT = '/projects/dead'

type Entry = { kind: string; model?: object[] }
const said = (text: string): Entry => ({ kind: 'pi.assistant', model: [{ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' }] })
const failed = (errorMessage: string): Entry => ({ kind: 'pi.assistant', model: [{ role: 'assistant', content: [], stopReason: 'error', errorMessage }] })
const toolCall: Entry = { kind: 'pi.assistant', model: [{ role: 'assistant', content: [{ type: 'toolCall', name: 'bash' }], stopReason: 'toolUse' }] }
const asked: Entry = { kind: 'pi.user', model: [{ role: 'user', content: 'hello' }] }

/** What the fake Ultimate holds. Each test starts from `fresh()`. */
type State = {
  summaries: { id: number; title?: string; busy: boolean; inputAt?: number }[]
  tasks: Record<string, { conversationId: number; background: boolean }>
  board: object[]
  history: Record<number, Entry[]>
  status: string
  created: (string | undefined)[]
  submitted: { conversation: number; text: string }[]
  dropNextWrite: boolean
  legacyEvents: boolean
  /** The token header of each request to the guarded instance. */
  tokens: (string | undefined)[]
  /** The same for the guarded sandbox, which Hub's scan also probes, with no token. */
  sandboxTokens: (string | undefined)[]
  leaked: string[]
}
const fresh = (): State => ({
  summaries: [{ id: 1, busy: false }, { id: 5, title: 'Fix the build', busy: false, inputAt: 1000 }],
  tasks: {},
  board: [],
  history: { 1: [], 5: [said('Done.'), asked] },
  status: JSON.stringify({ result: { busy: 2, waiting: 1, failures: [{}, {}, {}] } }),
  created: [],
  submitted: [],
  dropNextWrite: false,
  legacyEvents: false,
  tokens: [],
  sandboxTokens: [],
  leaked: [],
})
let state = fresh()
beforeEach(() => {
  state = fresh()
  rmSync(join(home, '.ultimate-hub'), { recursive: true, force: true })
})

const streams = new Map<string, ServerResponse>()
const json = (response: ServerResponse, status: number, data: unknown) => response.writeHead(status).end(JSON.stringify(data))

async function handle(request: IncomingMessage, response: ServerResponse) {
  let body = ''
  for await (const chunk of request) body += chunk
  const data = body ? JSON.parse(body) : {}
  const url = new URL(request.url!, 'http://fake')
  const token = request.headers['x-uh-token'] as string | undefined
  // Only the guarded instances' fakes ask for a token. Any token that reaches another port is a leak.
  const expected = guardedTokens.get(request.socket.localPort!)
  if (request.socket.localPort === guardedPort) state.tokens.push(token)
  else if (expected) state.sandboxTokens.push(token)
  else if (token !== undefined) state.leaked.push(token)
  if (expected && token !== expected) return json(response, 403, { error: 'Forbidden' })
  const conversation = /^\/api\/conversations\/(\d+)\/(history|submit)$/.exec(url.pathname)
  const subscription = (state.legacyEvents ? /^\/api\/events\/(\w+)\/(\d+)$/ : /^\/api\/events\/(\w+)$/).exec(url.pathname)
  if (url.pathname === '/api/events') {
    const id = `s${streams.size}`
    streams.set(id, response)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write(`retry: 500\n\nevent: stream\ndata: ${JSON.stringify({ id })}\n\n`)
    response.write(`event: conversations\ndata: ${JSON.stringify(state.summaries)}\n\n`)
    response.write(`event: tasks\ndata: ${JSON.stringify({ tasks: state.tasks })}\n\n`)
  } else if (subscription) {
    const spec = state.legacyEvents ? { sub: Number(subscription[2]), ...data } : data.subscribe[0]
    assert.deepEqual(spec, { sub: 1, docs: ['board'], view: false })
    if (!state.legacyEvents) assert.deepEqual(data.unsubscribe, [])
    streams.get(subscription[1])!.write(`event: doc\ndata: ${spec.sub}\ndata: ${JSON.stringify({ kind: 'board', value: { messages: state.board } })}\n\n`)
    json(response, 200, { ok: true, refused: {} })
  } else if (url.pathname === '/api/extensions/status/actions/status') {
    if (request.headers.origin !== `http://${request.headers.host}`) return json(response, 403, { error: 'Forbidden' })
    response.end(state.status)
  } else if (conversation && !state.history[Number(conversation[1])]) {
    json(response, 404, { error: 'Unknown conversation' })
  } else if (conversation?.[2] === 'history') {
    const entries = state.history[Number(conversation[1])]
    const from = url.searchParams.get('before') === String(Number.MAX_SAFE_INTEGER) ? 0 : Number(url.searchParams.get('before'))
    json(response, 200, { entries: entries.slice(from, from + 2), before: from + 2 < entries.length ? from + 2 : undefined })
  } else if (url.pathname === '/api/conversations' || conversation) {
    if (conversation) state.submitted.push({ conversation: Number(conversation[1]), text: data.text })
    else state.created.push(data.title)
    if (state.dropNextWrite) {
      state.dropNextWrite = false
      return void response.destroy()
    }
    if (conversation) json(response, 202, { submissionId: 70 + state.submitted.length })
    else json(response, 201, { id: 40 + state.created.length })
  } else json(response, 404, { error: 'Unknown endpoint' })
}

const server = createServer(handle)
const dead = createSocketServer((socket) => socket.destroy())
server.listen(0, '127.0.0.1')
dead.listen(0, '127.0.0.1')
await Promise.all([once(server, 'listening'), once(dead, 'listening')])
const { port } = server.address() as AddressInfo
writeLock(home, ROOT, { pid: process.pid, port })
// A guarded instance, with its token in its own project home, which refuses every request without it.
const GUARDED_ROOT = '/projects/guarded'
const GUARDED_TOKEN = 'ab'.repeat(32)
const guardedServer = createServer(handle)
guardedServer.listen(0, '127.0.0.1')
await once(guardedServer, 'listening')
const guardedPort = (guardedServer.address() as AddressInfo).port
const guardedTokens = new Map([[guardedPort, GUARDED_TOKEN]])
writeLock(home, GUARDED_ROOT, { pid: process.pid, port: guardedPort })
const tokenFile = join(projectHome(home, GUARDED_ROOT), 'uh.token')
writeFileSync(tokenFile, `${GUARDED_TOKEN}\n`, { mode: 0o600 })
writeLock(home, DEAD_ROOT, { pid: process.pid, port: (dead.address() as AddressInfo).port })

// Sandboxes: each launcher is one process, and its port belongs to another, as a sandbox's port forwarder would hold it.
const listen = async () => {
  const sandboxServer = createServer(handle)
  sandboxServer.listen(0, '127.0.0.1')
  await once(sandboxServer, 'listening')
  return sandboxServer
}
const sleeper = async () => {
  const child = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
  await once(child, 'spawn')
  return child
}
// The elder starts first, so the launcher is the newer launch: a later start, or the same second and a higher pid.
const elder = await sleeper()
const launcher = await sleeper()
const gone = await sleeper()
const goneStart = startOf(gone.pid!)
gone.kill()
await once(gone, 'exit')
const [boxed, nulled] = await Promise.all([listen(), listen()])
const boxedPort = (boxed.address() as AddressInfo).port
const nulledPort = (nulled.address() as AddressInfo).port
/** A sandbox's project is a real folder, because Hub keys it by its real path. */
const folder = (name: string) => {
  mkdirSync(join(home, 'projects', name), { recursive: true })
  return join(home, 'projects', name)
}
const BOXED_ROOT = folder('boxed')
const NULLED_ROOT = folder('nulled')
const sandbox = { pid: launcher.pid!, start: startOf(launcher.pid!), port: boxedPort }
writeSandboxLock(home, 'boxed', { ...sandbox, project: BOXED_ROOT })
writeSandboxLock(home, 'boxed-crashed', { pid: gone.pid!, start: goneStart, port: nulledPort, project: BOXED_ROOT })
writeSandboxLock(home, 'nulled', { ...sandbox, port: nulledPort, project: NULLED_ROOT, restart: null })
writeSandboxLock(home, 'same-port', { pid: elder.pid!, start: startOf(elder.pid!), port: boxedPort, project: folder('same-port') })
writeSandboxLock(home, 'reused-pid', { ...sandbox, start: 'Thu Jan  1 00:00:00 1970', project: folder('reused-pid') })
writeSandboxLock(home, 'local-port', { ...sandbox, port, project: folder('local-port') })
writeSandboxLock(home, 'silent', { ...sandbox, port: (dead.address() as AddressInfo).port, project: folder('silent') })
writeSandboxLock(home, 'no-folder', { ...sandbox, port: nulledPort, project: join(home, 'projects', 'missing') })

// Guarded sandboxes. This process listens on each port, so it is the forwarder that a launcher would record.
const SANDBOX_TOKEN = 'cd'.repeat(32)
const forwarder = { pid: process.pid, start: startOf(process.pid) }
const [warded, squatted, reused, stale, open] = await Promise.all([listen(), listen(), listen(), listen(), listen()])
const portOf = (server: typeof warded) => (server.address() as AddressInfo).port
guardedTokens.set(portOf(warded), SANDBOX_TOKEN)
// Every connection to the warded sandbox, and whether a request with the token came on it.
const wardedConnections = new Map<number, boolean>()
warded.on('connection', (socket) => wardedConnections.set(socket.remotePort!, false))
warded.on('request', (request: IncomingMessage) => {
  if (request.headers['x-uh-token'] !== undefined) wardedConnections.set(request.socket.remotePort!, true)
})
const sandboxToken = (name: string) => join(home, '.ultimate', 'projects', `${name}.uh.token`)
const guardedSandbox = (name: string, server: typeof warded, lock: object) => {
  writeSandboxLock(home, name, { ...sandbox, port: portOf(server), project: folder(name), forwarder, ...lock })
  writeFileSync(sandboxToken(name), SANDBOX_TOKEN, { mode: 0o600 })
  return join(home, 'projects', name)
}
const WARDED_ROOT = guardedSandbox('warded', warded, {})
// Its guest home is writable from inside, and its ultimate.lock names the root with a guest pid: what it plants there is never read.
writeLock(home, WARDED_ROOT, { pid: process.pid, port: portOf(warded) })
writeFileSync(join(projectHome(home, WARDED_ROOT), 'uh.token'), 'ef'.repeat(32), { mode: 0o600 })
// The port's listener is not the forwarder in the lock: another process holds the port.
const SQUATTED_ROOT = guardedSandbox('squatted', squatted, { forwarder: { pid: elder.pid!, start: startOf(elder.pid!) } })
// The forwarder's pid now belongs to a later process, with another start time.
const REUSED_ROOT = guardedSandbox('reused-forwarder', reused, { forwarder: { ...forwarder, start: 'Thu Jan  1 00:00:00 1970' } })
// The launcher that wrote the lock is gone, and a local Ultimate of the same root now runs on the port.
const STALE_ROOT = guardedSandbox('stale', stale, { pid: gone.pid!, start: goneStart })
writeLock(home, STALE_ROOT, { pid: process.pid, port: portOf(stale) })
// An unguarded sandbox with no token file, whose recorded forwarder has another start time: it needs no proof.
const OPEN_ROOT = folder('open')
writeSandboxLock(home, 'open', { ...sandbox, port: portOf(open), project: OPEN_ROOT, forwarder: { ...forwarder, start: 'Thu Jan  1 00:00:00 1970' } })
after(() => {
  server.closeAllConnections()
  server.close()
  dead.close()
  for (const sandboxServer of [boxed, nulled, guardedServer, warded, squatted, reused, stale, open]) {
    sandboxServer.closeAllConnections()
    sandboxServer.close()
  }
  elder.kill()
  launcher.kill()
  rmSync(home, { recursive: true, force: true })
})

/** Runs the real CLI as its caller does, and holds it to one JSON object on stdout and an exit code that matches `ok`. */
async function uh(args: string[], stdin = ''): Promise<Record<string, any>> {
  const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', UH, ...args], {
    env: { HOME: home, PATH: process.env.PATH },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  child.stdin.end(stdin)
  let stdout = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  const [code] = await once(child, 'exit')
  assert.match(stdout, /^\{.*\}\n$/, 'stdout is one JSON line')
  const output = JSON.parse(stdout)
  assert.equal(code, output.ok ? 0 : 1)
  return output
}
const codeOf = async (args: string[], stdin?: string) => (await uh(args, stdin)).error?.code

test('list gives each running Ultimate with its root, name, and port', async () => {
  const output = await uh(['list'])
  assert.deepEqual(output.ultimates.find(({ root }: { root: string }) => root === ROOT), { root: ROOT, name: 'alpha', group: null, port })
  assert.equal(output.ok, true)
})

test('list gives a sandbox whose launcher runs with its start time and where an Ultimate answers, with or without restart', async () => {
  const { ultimates } = await uh(['list'])
  const rowOf = (root: string) => ultimates.find((row: { root: string }) => row.root === root)
  assert.deepEqual(rowOf(BOXED_ROOT), { root: BOXED_ROOT, name: 'boxed', group: null, port: boxedPort }, 'the lock of a crashed launcher does not hide the live one')
  assert.deepEqual(rowOf(NULLED_ROOT), { root: NULLED_ROOT, name: 'nulled', group: null, port: nulledPort }, 'a null restart still shows')
  for (const name of ['reused-pid', 'local-port', 'silent', 'missing']) assert.equal(rowOf(join(home, 'projects', name)), undefined, name)
  assert.deepEqual(await uh(['status', BOXED_ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
})

test('list gives the name and group that the label file beside a home or a sandbox lock suggests', async () => {
  const labels = (file: string, text: string) => writeFileSync(file, text)
  const guardedLabels = `${projectHome(home, GUARDED_ROOT)}.hub.json`
  const boxedLabels = join(home, '.ultimate', 'projects', 'boxed.hub.json')
  const nulledLabels = join(home, '.ultimate', 'projects', 'nulled.hub.json')
  labels(guardedLabels, JSON.stringify({ name: ' Website · Staging ', group: 'Clients' }))
  labels(boxedLabels, JSON.stringify({ name: 'Room' }))
  labels(nulledLabels, JSON.stringify({ name: 'bad\nname', group: 'Clients' }))
  // A guest writes its own home: a label file inside it is never read.
  labels(join(projectHome(home, ROOT), 'hub.json'), JSON.stringify({ name: 'planted' }))
  try {
    const { ultimates } = await uh(['list'])
    const rowOf = (root: string) => ultimates.find((row: { root: string }) => row.root === root)
    assert.deepEqual(rowOf(GUARDED_ROOT), { root: GUARDED_ROOT, name: 'Website · Staging', group: 'Clients', port: guardedPort })
    assert.deepEqual(rowOf(BOXED_ROOT), { root: BOXED_ROOT, name: 'Room', group: null, port: boxedPort })
    assert.deepEqual(rowOf(NULLED_ROOT), { root: NULLED_ROOT, name: 'nulled', group: null, port: nulledPort }, 'a bad label file suggests nothing')
    assert.equal(rowOf(ROOT).name, 'alpha')
  } finally {
    for (const file of [guardedLabels, boxedLabels, nulledLabels, join(projectHome(home, ROOT), 'hub.json')]) rmSync(file)
  }
})

test('one port gives one row: a local Ultimate wins it, then the newest sandbox launch', async () => {
  const { ultimates } = await uh(['list'])
  const ports = ultimates.map((row: { port: number }) => row.port)
  assert.equal(ports.filter((at: number) => at === boxedPort).length, 1)
  assert.equal(ports.filter((at: number) => at === port).length, 1)
  assert.equal(ultimates.find((row: { root: string }) => row.root === join(home, 'projects', 'same-port')), undefined)
})

test('status gives the three counts', async () => {
  assert.deepEqual(await uh(['status', ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
})

test('status reads questions.count from an older Ultimate', async () => {
  state.status = JSON.stringify({ result: { busy: 2, questions: { count: 4, first: {} }, failures: [{}, {}, {}] } })
  assert.deepEqual(await uh(['status', ROOT]), { ok: true, busy: 2, questions: 4, failures: 3 })
})

test('conversations gives id, title, and busy from the task graph', async () => {
  state.tasks = { 9: { conversationId: 5, background: false }, 10: { conversationId: 1, background: true } }
  assert.deepEqual(await uh(['conversations', ROOT]), {
    ok: true,
    conversations: [{ id: 1, title: null, busy: false }, { id: 5, title: 'Fix the build', busy: true }],
  })
})

test('new makes one conversation for one key', async () => {
  const first = await uh(['new', ROOT, '--key', 'k1', '--title', 'Plan'])
  assert.deepEqual(first, { ok: true, conversation: 41 })
  assert.deepEqual(await uh(['new', ROOT, '--key', 'k1', '--title', 'Plan']), first)
  assert.deepEqual(state.created, ['Plan'])
  assert.deepEqual(await uh(['new', ROOT, '--key', 'k2']), { ok: true, conversation: 42 })
})

test('send submits the stdin text once for one key', async () => {
  const first = await uh(['send', ROOT, '5', '--key', 'k1'], 'Fix it.\n--key is text here')
  assert.deepEqual(first, { ok: true, submission: 71 })
  assert.deepEqual(await uh(['send', ROOT, '5', '--key', 'k1'], 'Fix it.\n--key is text here'), first)
  assert.deepEqual(state.submitted, [{ conversation: 5, text: 'Fix it.\n--key is text here' }])
})

test('a key of one call is refused for a different call', async () => {
  await uh(['new', ROOT, '--key', 'k1'])
  assert.equal(await codeOf(['send', ROOT, '5', '--key', 'k1'], 'hello'), 'usage')
  assert.deepEqual(state.submitted, [])
})

test('a write whose answer is lost is never sent again', async () => {
  state.dropNextWrite = true
  assert.equal(await codeOf(['send', ROOT, '5', '--key', 'k1'], 'hello'), 'unknown_outcome')
  assert.equal(await codeOf(['send', ROOT, '5', '--key', 'k1'], 'hello'), 'unknown_outcome')
  assert.equal(state.submitted.length, 1)
  state.dropNextWrite = true
  assert.equal(await codeOf(['new', ROOT, '--key', 'k2']), 'unknown_outcome')
  assert.equal(await codeOf(['new', ROOT, '--key', 'k2']), 'unknown_outcome')
  assert.equal(state.created.length, 1)
})

test('a write that Ultimate refused leaves the key free', async () => {
  assert.equal(await codeOf(['send', ROOT, '999', '--key', 'k1'], 'hello'), 'not_found')
  assert.deepEqual(await uh(['send', ROOT, '5', '--key', 'k1'], 'hello'), { ok: true, submission: 71 })
})

test('the ledger does not hold the prompt text', async () => {
  await uh(['send', ROOT, '5', '--key', 'k1'], 'a private prompt')
  const folder = join(home, '.ultimate-hub/uh/ledger')
  const [file] = readdirSync(folder)
  assert.deepEqual(JSON.parse(readFileSync(join(folder, file), 'utf8')), { call: JSON.stringify(['send', ROOT, 5]), result: 71 })
})

test('read gives idle and the newest assistant text', async () => {
  assert.deepEqual(await uh(['read', ROOT, '5']), { ok: true, state: 'idle', answer: 'Done.' })
})

test('read gives a null answer for a conversation with no assistant message', async () => {
  assert.deepEqual(await uh(['read', ROOT, '1']), { ok: true, state: 'idle', answer: null })
})

test('read finds the answer on a later page of history', async () => {
  state.history[5] = [toolCall, asked, toolCall, toolCall, said('An old answer.'), said('An older answer.')]
  assert.deepEqual(await uh(['read', ROOT, '5']), { ok: true, state: 'idle', answer: 'An old answer.' })
})

test('read gives working while a task of the conversation runs', async () => {
  state.tasks = { 9: { conversationId: 5, background: false } }
  assert.deepEqual(await uh(['read', ROOT, '5']), { ok: true, state: 'working', answer: 'Done.' })
})

test('read gives question and the text of the open question', async () => {
  state.board = [
    { id: 30, from: 5, to: 'user', reply: true, state: 'answered', at: 2000, text: 'An answered question?' },
    { id: 31, from: 5, to: 'user', reply: true, state: 'delivered', at: 3000, text: 'Ship it?' },
    { id: 32, from: 1, to: 'user', reply: true, state: 'delivered', at: 4000, text: 'A question of another conversation?' },
  ]
  assert.deepEqual(await uh(['read', ROOT, '5']), { ok: true, state: 'question', answer: 'Ship it?' })
})

test('read supports Ultimate before batched subscriptions', async () => {
  state.legacyEvents = true
  assert.deepEqual(await uh(['read', ROOT, '5']), { ok: true, state: 'idle', answer: 'Done.' })
})

test('read gives failed and the error of the run', async () => {
  state.history[5] = [failed('429 rate limited'), asked, said('Done.')]
  assert.deepEqual(await uh(['read', ROOT, '5']), { ok: true, state: 'failed', answer: '429 rate limited' })
})

test('wait returns the current state after the timeout', async () => {
  state.tasks = { 9: { conversationId: 5, background: false } }
  const started = performance.now()
  assert.deepEqual(await uh(['wait', ROOT, '5', '--timeout', '1']), { ok: true, state: 'working', answer: 'Done.' })
  const took = performance.now() - started
  assert.ok(took >= 1000 && took < 4000, `returned after ${Math.round(took)} ms`)
})

test('wait returns when the conversation stops working', async () => {
  state.tasks = { 9: { conversationId: 5, background: false } }
  setTimeout(() => {
    state.tasks = {}
    state.history[5] = [said('The new answer.'), asked, ...state.history[5]]
  }, 1200)
  assert.deepEqual(await uh(['wait', ROOT, '5', '--timeout', '30']), { ok: true, state: 'idle', answer: 'The new answer.' })
})

test("each request to a guarded instance carries that instance's token", async () => {
  assert.deepEqual(await uh(['status', GUARDED_ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
  assert.equal((await uh(['conversations', GUARDED_ROOT])).ok, true)
  assert.deepEqual(await uh(['new', GUARDED_ROOT, '--key', 'm1']), { ok: true, conversation: 41 })
  assert.deepEqual(await uh(['send', GUARDED_ROOT, '5', '--key', 'm2'], 'Go.'), { ok: true, submission: 71 })
  assert.deepEqual(await uh(['read', GUARDED_ROOT, '5']), { ok: true, state: 'idle', answer: 'Done.' })
  assert.ok(state.tokens.length >= 7)
  assert.ok(state.tokens.every((token) => token === GUARDED_TOKEN))
  await uh(['read', ROOT, '5'])
  await uh(['status', BOXED_ROOT])
  assert.equal(state.leaked.length, 0, "a token reached another port")
})

test('a token file that is a link is refused, and the token is never sent', async () => {
  const real = join(home, 'elsewhere.token')
  writeFileSync(real, GUARDED_TOKEN, { mode: 0o600 })
  renameSync(tokenFile, `${tokenFile}.kept`)
  symlinkSync(real, tokenFile)
  try {
    assert.equal(await codeOf(['status', GUARDED_ROOT]), 'internal')
    assert.equal(state.tokens.filter(Boolean).length, 0, "a token was sent")
  } finally {
    rmSync(tokenFile)
    renameSync(`${tokenFile}.kept`, tokenFile)
  }
})

test('a token file that others can read is refused, and the token is never sent', async () => {
  chmodSync(tokenFile, 0o644)
  try {
    const output = await uh(['status', GUARDED_ROOT])
    assert.equal(output.error.code, 'internal')
    assert.equal(output.error.message.includes(GUARDED_TOKEN), false)
    assert.equal(state.tokens.filter(Boolean).length, 0, "a token was sent")
  } finally {
    chmodSync(tokenFile, 0o600)
  }
})

test('a guarded sandbox shows, and gets its host-only token once its port is proven to be its forwarder', async () => {
  const { ultimates } = await uh(['list'])
  assert.deepEqual(
    ultimates.find((row: { root: string }) => row.root === WARDED_ROOT),
    { root: WARDED_ROOT, name: 'warded', group: null, port: portOf(warded) },
  )
  assert.deepEqual(await uh(['status', WARDED_ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
  assert.deepEqual(await uh(['read', WARDED_ROOT, '5']), { ok: true, state: 'idle', answer: 'Done.' })
  const sent = state.sandboxTokens.filter((token) => token !== undefined)
  assert.ok(sent.length >= 4 && sent.every((token) => token === SANDBOX_TOKEN))
  assert.equal(state.leaked.length, 0, "a token reached another port")
})

test("the app's status poll gets a guarded sandbox's counts with its proven token", async () => {
  process.env.HOME = home
  const answered = new Promise<{ busy: number }>((done) =>
    createStatusPoller((line) => assert.fail(line), (command) => command.type === 'status' && done(command.status))([{ root: WARDED_ROOT, port: portOf(warded) }], () => undefined),
  )
  assert.deepEqual(await answered, { busy: 2, questions: 1, failures: 3 })
  assert.ok(state.sandboxTokens.includes(SANDBOX_TOKEN))
  assert.equal(state.leaked.length, 0, "a token reached another port")
})

test('the token goes on the very connection that was proven, never on another one', async () => {
  // `list` opens only the scan's probes, which carry no token; `status` adds exactly the one proven connection.
  wardedConnections.clear()
  await uh(['list'])
  const probes = wardedConnections.size
  wardedConnections.clear()
  assert.deepEqual(await uh(['status', WARDED_ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
  const connections = [...wardedConnections.values()]
  assert.equal(connections.length, probes + 1, 'a request that opened its own connection would add a second one')
  assert.equal(connections.filter(Boolean).length, 1)
})

test('a sandbox whose port is not proven to be its forwarder gets no token', async () => {
  for (const root of [SQUATTED_ROOT, REUSED_ROOT]) {
    const output = await uh(['status', root])
    assert.equal(output.error.code, 'internal', root)
    assert.match(output.error.message, /could not prove that port \d+ is the sandbox/)
  }
  // A stale lock proves no sandbox: the local Ultimate on the port gets its own home's token, here none.
  assert.deepEqual(await uh(['status', STALE_ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
  assert.equal(state.leaked.length, 0, "a token reached another port")
})

test('a sandbox with no token file answers uh without a proof, and gets no token', async () => {
  assert.deepEqual(await uh(['status', OPEN_ROOT]), { ok: true, busy: 2, questions: 1, failures: 3 })
  assert.equal(state.leaked.length, 0, 'a token reached another port')
})

test("the app's status poll gets the counts of a sandbox with no token file without a proof", async () => {
  process.env.HOME = home
  const answered = new Promise<{ busy: number }>((done, fail) =>
    createStatusPoller(fail, (command) => command.type === 'status' && done(command.status))([{ root: OPEN_ROOT, port: portOf(open) }], () => undefined),
  )
  assert.deepEqual(await answered, { busy: 2, questions: 1, failures: 3 })
  assert.equal(state.leaked.length, 0, 'a token reached another port')
})

/** Plays `root` with a restart command that does nothing, and gives the lifecycle commands it dispatched. */
async function play(root: string, port: number): Promise<string[]> {
  process.env.HOME = home
  const dispatched: string[] = []
  const saved = { root, name: null, groupId: null, favorite: false, lifecycle: { kind: 'paused' as const, launcher: { command: ['/usr/bin/true'] } } }
  let scans = 0
  // The first scan, before the start, finds nothing; then the instance shows. After a few scans it goes, so a Play that never confirms fails instead of hanging.
  const nextScan = async () => ({ fresh: true, instances: scans++ > 0 && scans < 6 ? [{ root, port }] : [] })
  const logs = mkdtempSync(join(tmpdir(), 'uh-test-logs-'))
  const operations: Record<string, { id: string }> = {}
  const lifecycle = createLifecycle({
    state: () => ({ saved: { tabs: [saved] }, operations, instances: [] }) as unknown as TabsState,
    dispatch: (command) => {
      if (command.type === 'lifecycle') operations[command.root] = { id: command.id }
      dispatched.push(command.type)
      return true
    },
    nextScan,
    ask: async () => false,
    log: () => {},
    logFolder: logs,
  })
  lifecycle.act(root, 'play')
  await until('Play to finish', () => dispatched.some((type) => type === 'lifecycle-started' || type === 'lifecycle-failed'))
  rmSync(logs, { recursive: true, force: true })
  return dispatched
}

test("Play of a guarded sandbox's restart command completes once its proven, authenticated status answers", async () => {
  const dispatched = await play(WARDED_ROOT, portOf(warded))
  assert.ok(dispatched.includes('lifecycle-started'), dispatched.join(', '))
  assert.ok(state.sandboxTokens.includes(SANDBOX_TOKEN))
  assert.equal(state.leaked.length, 0, 'a token reached another port')
})

test('Play of an unguarded Ultimate completes even beside a token file that is not valid', async () => {
  const root = folder('plain')
  writeLock(home, root, { pid: process.pid, port })
  const file = join(projectHome(home, root), 'uh.token')
  writeFileSync(file, 'not a token', { mode: 0o600 })
  try {
    const dispatched = await play(root, port)
    assert.ok(dispatched.includes('lifecycle-started'), dispatched.join(', '))
    assert.equal(state.leaked.length, 0, 'a token reached another port')
  } finally {
    rmSync(file)
  }
})

test('a sandbox token file that is a link is refused, and the token is never sent', async () => {
  const file = sandboxToken('warded')
  renameSync(file, `${file}.kept`)
  symlinkSync(`${file}.kept`, file)
  try {
    const output = await uh(['status', WARDED_ROOT])
    assert.equal(output.error.code, 'internal')
    assert.equal(JSON.stringify(output).includes(SANDBOX_TOKEN), false)
    assert.equal(state.sandboxTokens.filter(Boolean).length + state.leaked.length, 0, "a token was sent")
  } finally {
    rmSync(file)
    renameSync(`${file}.kept`, file)
  }
})

test('a listener that takes the port after the proof gets no token: each connection is proven again', async () => {
  // `uh send` proves the port, then waits for the prompt on stdin; the guest's listener is replaced in between.
  const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', UH, 'send', WARDED_ROOT, '5', '--key', 'swap'], {
    env: { HOME: home, PATH: process.env.PATH },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  let stdout = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  const port = portOf(warded)
  // The scan's status probe reaches the sandbox before `send` asks for its prompt, so its token is already proven.
  const probes = state.sandboxTokens.length
  await until('the scan to probe the sandbox', () => state.sandboxTokens.length > probes)
  await sleep(1500)
  warded.closeAllConnections()
  warded.close()
  await once(warded, 'close')
  const thief = spawn(process.execPath, ['-e', `require('node:http').createServer((q, r) => { process.stdout.write(' request-received'); r.end('{}') }).listen(${port}, '127.0.0.1', () => process.stdout.write('up'))`], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let seen = ''
  thief.stdout.on('data', (chunk) => (seen += chunk))
  try {
    await until('the replacement listener', () => seen.startsWith('up'))
    child.stdin.end('Go.')
    await once(child, 'exit')
    const output = JSON.parse(stdout)
    assert.equal(output.ok, false)
    assert.match(output.error.message, /could not prove that port \d+ is the instance the token is for/)
    assert.equal(seen, 'up', 'the replacement listener got no request at all')
  } finally {
    thief.kill()
    await once(thief, 'exit')
    warded.listen(port, '127.0.0.1')
    await once(warded, 'listening')
  }
})

test('a sandbox token file longer than one token is refused, and nothing is sent', async () => {
  const file = sandboxToken('warded')
  writeFileSync(file, `${SANDBOX_TOKEN}\n${'0'.repeat(80)}`, { mode: 0o600 })
  try {
    const output = await uh(['status', WARDED_ROOT])
    assert.equal(output.error.code, 'internal')
    assert.match(output.error.message, /does not hold one token/)
    assert.equal(state.sandboxTokens.filter(Boolean).length, 0, "a token was sent")
  } finally {
    writeFileSync(file, SANDBOX_TOKEN, { mode: 0o600 })
  }
})

test('each error has its code', async () => {
  assert.equal(await codeOf(['status', '/projects/none']), 'not_running')
  assert.equal(await codeOf(['read', ROOT, '999']), 'not_found')
  assert.equal(await codeOf(['wait', ROOT, '999', '--timeout', '0']), 'not_found')
  assert.equal(await codeOf(['status', DEAD_ROOT]), 'unreachable')
  assert.equal(await codeOf(['conversations', DEAD_ROOT]), 'unreachable')
  assert.equal(await codeOf(['read', DEAD_ROOT, '5']), 'unreachable')
  state.status = JSON.stringify({ result: { busy: 'many' } })
  assert.equal(await codeOf(['status', ROOT]), 'protocol')
  state.summaries = [{ id: 5, title: 7 as unknown as string, busy: false }]
  assert.equal(await codeOf(['conversations', ROOT]), 'protocol')
})

test('wrong arguments give usage, and nothing reaches Ultimate', async () => {
  for (const args of [
    [],
    ['start', ROOT],
    ['list', ROOT],
    ['status'],
    ['status', 'alpha'],
    ['status', ROOT, '--key', 'k'],
    ['read', ROOT],
    ['read', ROOT, 'five'],
    ['read', ROOT, '0'],
    ['read', ROOT, '5', '6'],
    ['new', ROOT],
    ['new', ROOT, '--key', 'k', '--port', '1'],
    ['send', ROOT, '5'],
    ['send', ROOT, '5', '--key', 'k', 'a prompt as an argument'],
    ['wait', ROOT, '5', '--timeout', 'soon'],
    ['wait', ROOT, '5', '--timeout', '-1'],
  ])
    assert.equal(await codeOf(args, 'hello'), 'usage', args.join(' '))
  assert.equal(await codeOf(['send', ROOT, '5', '--key', 'k'], '  \n'), 'usage')
  assert.deepEqual([state.created, state.submitted], [[], []])
})

test('the state rule: working, then a question newer than the input, then failed, then idle', () => {
  const idle = { id: 5, title: null, busy: false, inputAt: 1000 }
  const question = { id: 340, conversation: 5, at: 2000, text: 'Ship it?' }
  const messages = [{ text: null, error: 'boom' }, { text: 'Before.', error: null }]
  assert.deepEqual(turnOf({ ...idle, busy: true }, [question], messages), { state: 'working', answer: 'Before.' })
  assert.deepEqual(turnOf(idle, [question], messages), { state: 'question', answer: 'Ship it?' })
  assert.deepEqual(turnOf({ ...idle, inputAt: 3000 }, [question], messages), { state: 'failed', answer: 'boom' })
  assert.deepEqual(turnOf(idle, [], [{ text: 'Partial.', error: 'boom' }]), { state: 'failed', answer: 'Partial.' })
  assert.deepEqual(turnOf({ ...idle, inputAt: 3000 }, [question], messages.slice(1)), { state: 'idle', answer: 'Before.' })
  assert.deepEqual(turnOf({ ...idle, inputAt: null }, [], []), { state: 'idle', answer: null })
})
