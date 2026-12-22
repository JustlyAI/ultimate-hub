import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, openSync, realpathSync } from 'node:fs'
import { access, lstat, open, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect, type Socket } from 'node:net'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { type Command, type Instance, type InstanceStatus, type Launcher, type StatusTarget, type Suggestion, isCommand, localOrigin } from '../shared/tabs.ts'

// All knowledge of Ultimate's files lives here, because their format can change without notice.

const LSOF_TIMEOUT_MS = 5000
const FAILED_SCANS_BEFORE_EMPTY = 3
const STATUS_INTERVAL_MS = 5000
const API_TIMEOUT_MS = 5000
const WRITE_TIMEOUT_MS = 30000

type Log = (line: string) => void
type Listeners = Map<number, Set<number>>
type Lock = { pid: number; port: number; project: string }
/** A host process, named by its pid and the start time that tells it from a later process with the same pid. */
type Proc = { pid: number; start: string }
/**
 * The host lock of an Ultimate that runs in a sandbox, written by the host process that started the sandbox. Its format
 * is Hub's contract in docs/sandbox.md, so any sandbox can meet it. `restart` is null when Hub must not start it again.
 * `forwarder` is the host process that holds the port for the sandbox, or null when the launcher did not prove one.
 */
type SandboxLock = Lock & { start: string; restart: string[] | null; forwarder: Proc | null }

function parseLock(text: string): Lock {
  const { pid, port, project } = JSON.parse(text)
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('lock has no valid pid')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('lock has no valid port')
  if (typeof project !== 'string' || !isAbsolute(project)) throw new Error('lock has no absolute project')
  return { pid, port, project }
}

/** `ps` pads a day of one digit with a second space. A launcher in a shell can also keep it, so both sides collapse it. */
const oneSpace = (text: string) => text.trim().split(/\s+/).join(' ')

export function parseSandboxLock(text: string): SandboxLock {
  const lock = parseLock(text)
  const { start, restart, forwarder } = JSON.parse(text)
  if (typeof start !== 'string' || start.trim() === '') throw new Error('sandbox lock has no start time')
  // A missing and a null restart both mean that Hub must not start the sandbox again.
  if (restart != null && !isCommand(restart)) throw new Error('sandbox lock has no valid restart command')
  if (
    forwarder != null &&
    (!Number.isSafeInteger(forwarder.pid) || forwarder.pid < 1 || typeof forwarder.start !== 'string' || forwarder.start.trim() === '')
  )
    throw new Error('sandbox lock has no valid forwarder')
  return {
    ...lock,
    start: oneSpace(start),
    restart: restart ?? null,
    forwarder: forwarder == null ? null : { pid: forwarder.pid, start: oneSpace(forwarder.start) },
  }
}

const LOCK_LIMIT = 64 * 1024

/**
 * A sandbox can write the home it runs in, so a lock is read without following a link, from a regular file, and only
 * up to a size no lock reaches.
 */
async function readSmallFile(path: string, limit: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw new Error('not a regular file')
    const { bytesRead, buffer } = await file.read(Buffer.alloc(limit + 1), 0, limit + 1, 0)
    if (bytesRead > limit) throw new Error('too large')
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await file.close()
  }
}

/** A missing lock is normal. A bad lock is logged, with the reason only, never its text. Both mean that the project is not running. */
async function readLock<T>(path: string, parse: (text: string) => T, log: Log): Promise<T | null> {
  try {
    return parse(await readSmallFile(path, LOCK_LIMIT))
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException
    if (code !== 'ENOENT') log(`${path}: ${code ?? (error instanceof SyntaxError ? 'not JSON' : message)}`)
    return null
  }
}

/** The ports each process listens on. Only a process that owns the socket can prove that a lock is true. */
export function parseListeners(output: string): Listeners {
  const listeners: Listeners = new Map()
  let ports: Set<number> | undefined
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      ports = new Set()
      listeners.set(Number(line.slice(1)), ports)
    } else if (line.startsWith('n')) {
      ports?.add(Number(line.slice(line.lastIndexOf(':') + 1)))
    }
  }
  return listeners
}

/** null means that the check failed, which says nothing about what is running. */
async function readListeners(log: Log): Promise<Listeners | null> {
  try {
    return await proof.listeners()
  } catch (error) {
    log(`${proof.name}: ${String(error)}`)
    return null
  }
}

const projectsFolder = () => join(homedir(), '.ultimate', 'projects')

/** Ultimate keeps a folder for each project it has run in, named from the project's real path. It stays after a stop. */
const projectHome = (root: string) => join(projectsFolder(), `${basename(root)}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`)

const hasRun = async (root: string) => (await stat(projectHome(root)).catch(() => null))?.isDirectory() === true

/**
 * The real path of the chosen folder if Ultimate has run in it, else of the first folder in it, by name, where Ultimate
 * has run. If neither, the chosen folder with `ran` false.
 */
export async function findProject(chosen: string): Promise<{ root: string; ran: boolean }> {
  const root = await realpath(chosen)
  if (await hasRun(root)) return { root, ran: true }
  const entries = await readdir(root, { withFileTypes: true })
  const names = entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map(({ name }) => name)
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    const child = await realpath(join(root, name)).catch(() => null)
    if (child && (await hasRun(child))) return { root: child, ran: true }
  }
  return { root, ran: false }
}

const SANDBOX_LOCK = '.sandbox.lock'

/** Each lock with `file`, its path. */
async function readLocks(log: Log): Promise<{ locks: (Lock & { file: string })[]; sandboxes: (SandboxLock & { file: string })[] }> {
  const directory = projectsFolder()
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const withFile = async <T>(file: string, read: Promise<T | null>) => {
    const lock = await read
    return lock && { ...lock, file }
  }
  const [locks, sandboxes] = await Promise.all([
    Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => join(directory, name, 'ultimate.lock'))
        .map((file) => withFile(file, readLock(file, parseLock, log))),
    ),
    Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(SANDBOX_LOCK))
        .map(({ name }) => join(directory, name))
        .map((file) => withFile(file, readSandboxLock(file, log))),
    ),
  ])
  return { locks: locks.filter((lock) => lock !== null), sandboxes: sandboxes.filter((lock) => lock !== null) }
}

export const UH_TOKEN_FILE = 'uh.token'
/** A sandbox's token sits beside its lock, `<name>.uh.token` for `<name>.sandbox.lock`, where no sandbox mount reaches. */
const SANDBOX_UH_TOKEN = '.uh.token'

const TOKEN_LIMIT = 80

/** One descriptor, opened without following a link, is checked and read, so the file cannot change in between. */
async function readTokenFile(path: string): Promise<string | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw new Error(`${path} is not an owner-only file.`)
  })
  if (!file) return undefined
  try {
    const found = await file.stat()
    if (!found.isFile() || found.uid !== process.getuid!() || (found.mode & 0o077) !== 0) throw new Error(`${path} is not an owner-only file.`)
    const { bytesRead, buffer } = await file.read(Buffer.alloc(TOKEN_LIMIT + 1), 0, TOKEN_LIMIT + 1, 0)
    const token = buffer.subarray(0, bytesRead).toString('utf8').trim()
    if (bytesRead > TOKEN_LIMIT || !/^[0-9a-f]{64}$/.test(token)) throw new Error(`${path} does not hold one token of 64 hex characters.`)
    return token
  } finally {
    await file.close()
  }
}

/** Whether anything, even a link, is at `path`; it reads nothing there. */
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )

/** The pids that listen on `port`. A failed check proves nothing, so it throws. */
const listenersOf = (port: number) => proof.listenersOf(port)

const isOurs = async ({ pid, start }: Proc) => {
  const found = await processOf(pid)
  return found?.start === start && found.uid === process.getuid!()
}

/**
 * Whether the port's only listener is the sandbox's own forwarder: the launcher of the lock runs with its start time, the
 * forwarder it recorded runs with its start time, both as our user, and no other process listens on the port. A pid
 * that was reused has another start time, and a stale lock has a launcher that is gone.
 */
export async function forwarderProven(lock: SandboxLock): Promise<boolean> {
  if (!lock.forwarder || !(await isOurs(lock)) || !(await isOurs(lock.forwarder))) return false
  const pids = await listenersOf(lock.port)
  return pids.length === 1 && pids[0] === lock.forwarder.pid
}

/**
 * Whether `owner` (with its start time, as our user) holds the server end of this open connection: the proof names the
 * process at the other end of our own local port, so a listener that took the port since an earlier proof fails it.
 */
async function holdsSocket(owner: Proc, port: number, socket: Socket): Promise<boolean> {
  return (await proof.holds(owner.pid, port, socket.localPort!)) && (await isOurs(owner))
}

/**
 * The token that a guarded instance's inbound guard asks of `uh` and Hub's status poll, or none; discovery never sends
 * it. A file that is a link, of another user, or readable by others is refused, as the guard refuses it.
 *
 * A sandbox's token is the host-only file beside its lock, read and sent only once the port's listener is proven to be
 * that sandbox's forwarder; a lock with no forwarder, or no such file, gets no token and needs no proof. The sandbox's own home, which it can write, is never
 * read, even when its `ultimate.lock` names the root. Any other Ultimate's token is in the home whose lock names the
 * root and the port, with the lock's process listening there; a moved clone can leave an older home with the same root.
 * Each request proves its own connection again before the token goes on it: the sandbox's forwarder, or the local
 * lock's process, must hold the other end.
 */
export async function readUhToken(root: string, port: number, log: Log): Promise<Credential | undefined> {
  const { locks, sandboxes } = await readLocks(log)
  const launched = sandboxes.filter((lock) => lock.project === root)
  if ((await Promise.all(launched.map(isOurs))).some(Boolean)) {
    const lock = launched.find((candidate) => candidate.port === port)
    const tokenPath = lock && lock.file.slice(0, -SANDBOX_LOCK.length) + SANDBOX_UH_TOKEN
    if (lock && (!lock.forwarder || !(await exists(tokenPath!)))) return undefined
    if (!lock || !(await forwarderProven(lock))) throw new Error(`Hub could not prove that port ${port} is the sandbox of ${root}, so it sent no token.`)
    const token = await readTokenFile(tokenPath!)
    const { forwarder } = lock
    return token === undefined ? undefined : { token, proves: async (socket) => (await isOurs(lock)) && holdsSocket(forwarder!, port, socket) }
  }
  const lock = locks.find((candidate) => candidate.project === root && candidate.port === port)
  if (!lock || !(await listenersOf(port)).includes(lock.pid)) return undefined
  const owner = await processOf(lock.pid)
  const token = await readTokenFile(join(dirname(lock.file), UH_TOKEN_FILE))
  return token === undefined || !owner ? undefined : { token, proves: (socket) => holdsSocket({ pid: lock.pid, start: owner.start }, port, socket) }
}

/**
 * Ultimate keys a project by its real path, so a sandbox lock must name the same project in the same form. A project
 * folder that is gone is normal after a delete, so it is not logged.
 */
async function readSandboxLock(path: string, log: Log): Promise<SandboxLock | null> {
  const lock = await readLock(path, parseSandboxLock, log)
  if (!lock) return null
  try {
    return { ...lock, project: await realpath(lock.project) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log(`${path}: ${String(error)}`)
    return null
  }
}

/**
 * A sandbox's port can belong to any process, often one of another user that lsof cannot see, so the proof does not use
 * it. The launcher must run with its start time and our user, and an Ultimate must answer on the port at each check;
 * a guarded one answers 403, and then its proven forwarder (docs/sandbox.md) shows it.
 */
async function sandboxRuns(lock: SandboxLock): Promise<boolean> {
  const found = await processOf(lock.pid).catch(() => null)
  if (found?.start !== lock.start || found.uid !== process.getuid!()) return false
  const status = await statusOf(lock.port)
  return status === 'answers' || (status === 'refused' && (await forwarderProven(lock).catch(() => false)))
}

/** Local locks whose process owns the lock's port. While a project starts, its lock can hold a port that another project owns. */
const provenLocal = <T extends Lock>(locks: T[], listeners: Listeners) => locks.filter((lock) => listeners.get(lock.pid)?.has(lock.port))

/**
 * The sandbox that Hub shows for each project, from the sandboxes that run. A proven local Ultimate wins its project and
 * its port. Of the rest, the newest launch wins its project and its port, so a launcher that did not remove its lock never
 * hides or takes the place of a newer one. The scan and each stop use this one rule, so a stop signals the shown launcher.
 */
export function chooseSandboxes<T extends SandboxLock>(local: Lock[], running: T[]): Map<string, T> {
  const projects = new Set(local.map(({ project }) => project))
  const ports = new Set(local.map(({ port }) => port))
  const chosen = new Map<string, T>()
  const newestFirst = [...running].sort((a, b) => Date.parse(b.start) - Date.parse(a.start) || b.pid - a.pid)
  for (const lock of newestFirst) {
    if (projects.has(lock.project) || ports.has(lock.port)) continue
    chosen.set(lock.project, lock)
    projects.add(lock.project)
    ports.add(lock.port)
  }
  return chosen
}

async function shownSandboxes<T extends SandboxLock>(local: Lock[], sandboxes: T[]): Promise<Map<string, T>> {
  const runs = await Promise.all(sandboxes.map(sandboxRuns))
  return chooseSandboxes(local, sandboxes.filter((_, at) => runs[at]))
}

async function provenInstances(listeners: Listeners, log: Log): Promise<Instance[]> {
  const { locks, sandboxes } = await readLocks(log)
  const local = provenLocal(locks, listeners)
  const instances = new Map<string, Instance>()
  for (const { project, port, file } of [...local, ...(await shownSandboxes(local, sandboxes)).values()]) {
    const suggested = await readLock(labelFileOf(file), parseLabels, log)
    instances.set(project, { root: project, port, ...(suggested && { suggested }) })
  }
  return [...instances.values()].sort((a, b) => a.root.localeCompare(b.root))
}

const LABEL_MAX = 60

/** `<home>.hub.json` beside the home of `<home>/ultimate.lock` and beside `<home>.sandbox.lock`: outside the home, where no sandbox mount reaches. */
const labelFileOf = (lockFile: string) =>
  lockFile.endsWith(SANDBOX_LOCK) ? `${lockFile.slice(0, -SANDBOX_LOCK.length)}.hub.json` : `${dirname(lockFile)}.hub.json`

function labelOf(value: unknown, field: string): string | null {
  if (value == null) return null
  if (typeof value !== 'string' || value.trim() === '' || [...value.trim()].length > LABEL_MAX || /\p{Cc}/u.test(value))
    throw new Error(`labels have no valid ${field}`)
  return value.trim()
}

/** The label file of docs/labels.md. Each field is optional. */
export function parseLabels(text: string): Suggestion {
  const { name, group } = JSON.parse(text) ?? {}
  return { name: labelOf(name, 'name'), group: labelOf(group, 'group') }
}

/**
 * A local Ultimate that runs as our user, with its pid and start time, which tell it from a later process, and `home`,
 * the folder of its lock. Sandboxes are not direct.
 */
export type Direct = Instance & { pid: number; start: string; home: string }

async function provenDirect(listeners: Listeners, log: Log): Promise<Direct[]> {
  const { locks } = await readLocks(log)
  const found = new Map<string, Direct>()
  for (const { project, port, pid, file } of provenLocal(locks, listeners)) {
    const owner = await processOf(pid)
    if (owner?.uid !== process.getuid!()) continue
    const suggested = await readLock(labelFileOf(file), parseLabels, log)
    found.set(project, { root: project, port, pid, start: owner.start, home: dirname(file), ...(suggested && { suggested }) })
  }
  return [...found.values()].sort((a, b) => a.root.localeCompare(b.root))
}

/** `fresh` is false when the process check failed. Such a scan cannot prove that a project stopped. */
export type Scan<T extends Instance = Instance> = { instances: T[]; fresh: boolean }

function scannerOf<T extends Instance>(log: Log, prove: (listeners: Listeners, log: Log) => Promise<T[]>) {
  let last: T[] = []
  let failures = 0
  return async function scan(): Promise<Scan<T>> {
    const listeners = await readListeners(log)
    if (listeners)
      try {
        last = await prove(listeners, log)
        failures = 0
        return { instances: last, fresh: true }
      } catch (error) {
        log(`${proof.name}: ${String(error)}`)
      }
    // One failure must not close every loaded page. A list that stays frozen can show the wrong project.
    failures++
    if (failures < FAILED_SCANS_BEFORE_EMPTY) return { instances: last, fresh: false }
    last = await prove(new Map(), log)
    return { instances: last, fresh: false }
  }
}

export const createScanner = (log: Log) => scannerOf(log, provenInstances)

/** The scan of UH Host, which serves only direct Ultimates. */
export const createDirectScanner = (log: Log) => scannerOf(log, provenDirect)

function countOf(value: unknown, field: string): number {
  if (value === undefined) return 0
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`status has no valid ${field}`)
  return value as number
}

/**
 * A field that another extension owns is absent while that extension is off. A wrong type means a new format. Older
 * Ultimates count open questions in `questions.count`; current ones in `waiting`, the messages owed a user's answer.
 */
export function parseStatus(text: string): InstanceStatus {
  const { result } = JSON.parse(text)
  if (typeof result !== 'object' || result === null) throw new Error('status has no result')
  const { questions, waiting, failures, busy } = result
  if (questions !== undefined && (typeof questions !== 'object' || questions === null)) throw new Error('status has no valid questions')
  if (failures !== undefined && !Array.isArray(failures)) throw new Error('status has no valid failures')
  return {
    questions: questions === undefined ? countOf(waiting, 'waiting') : countOf(questions.count, 'questions'),
    failures: failures?.length ?? 0,
    busy: countOf(busy, 'busy'),
  }
}

export type UltimateErrorCode = 'unreachable' | 'not_found' | 'protocol'

/** `sent` is false only when Ultimate certainly did not do the requested work. A caller must not repeat a request that was sent. */
export class UltimateError extends Error {
  readonly code: UltimateErrorCode
  readonly sent: boolean
  readonly status?: number
  constructor(code: UltimateErrorCode, message: string, sent: boolean, status?: number) {
    super(message)
    this.code = code
    this.sent = sent
    this.status = status
  }
}

/**
 * The instance's access token for `uh`, and `proves`, which must accept the open socket before the token goes on it.
 * Every request opens its own connection, so a listener that took the port after one proof never gets the token.
 */
export type Credential = { token: string; proves: (socket: Socket) => Promise<boolean> }

type Call = { body?: object; origin?: boolean; timeout?: number; credential?: Credential }

class NotSent extends Error {}

/** One loopback connection, and the credential's proof of it when there is one. A refused proof sent nothing. */
function connectTo(port: number, credential: Credential | undefined, signal: AbortSignal): Promise<Socket> {
  return new Promise((done, fail) => {
    const socket = connect({ host: '127.0.0.1', port, signal })
    socket.once('error', (error) => fail(new NotSent(String(error))))
    socket.once('connect', () => {
      if (!credential) return done(socket)
      credential.proves(socket).then(
        (proven) => {
          if (proven) return done(socket)
          socket.destroy()
          fail(new NotSent(`Hub could not prove that port ${port} is the instance the token is for, so it sent no token.`))
        },
        (error) => {
          socket.destroy()
          fail(new NotSent(String(error)))
        },
      )
    })
  })
}

/** Plain HTTP on a proven connection; the response is never followed elsewhere, as Ultimate is on loopback. */
async function request(
  port: number,
  path: string,
  { method, headers, body, signal, credential }: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; credential?: Credential },
): Promise<IncomingMessage> {
  const socket = await connectTo(port, credential, signal)
  return new Promise((done, fail) => {
    const sent = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        signal,
        createConnection: () => socket,
        headers: { ...headers, Connection: 'close', ...(credential ? { 'X-Uh-Token': credential.token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      },
      done,
    )
    sent.once('error', fail)
    sent.once('close', () => socket.destroy())
    sent.end(body)
  })
}

async function textOf(response: IncomingMessage, limit = Infinity): Promise<string> {
  let text = ''
  for await (const chunk of response.setEncoding('utf8')) {
    text += chunk
    if (text.length > limit) throw new UltimateError('protocol', 'The answer is too long.', true)
  }
  return text
}

async function call(port: number, path: string, { body, origin, timeout = API_TIMEOUT_MS, credential }: Call = {}): Promise<string> {
  let response: IncomingMessage
  let text: string
  try {
    response = await request(port, path, {
      method: body ? 'POST' : 'GET',
      // Ultimate refuses an action with no Origin, and its status README tells dashboards to send their instance's own.
      headers: origin ? { Origin: localOrigin(port) } : {},
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
      credential,
    })
    text = await textOf(response)
  } catch (error) {
    // A failed connect or a refused proof sent nothing. Any later failure can come after Ultimate got the request.
    throw new UltimateError('unreachable', `${path}: ${String(error)}`, !(error instanceof NotSent))
  }
  const status = response.statusCode ?? 0
  if (status >= 200 && status < 300) return text
  if (status === 404 && text.includes('Unknown conversation')) throw new UltimateError('not_found', 'Unknown conversation', false)
  // Ultimate answers 4xx before it acts. A 5xx can come after a part of the work.
  throw new UltimateError('protocol', `${path} answered ${status}`, status >= 500, status)
}

/** A 2xx answer that does not parse is a new format. The request was done. */
function parsed<T>(what: string, parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    throw new UltimateError('protocol', `${what}: ${String(error)}`, true)
  }
}

const STATUS_PATH = '/api/extensions/status/actions/status'

export async function readStatus(port: number, since?: number, credential?: Credential): Promise<InstanceStatus> {
  const text = await call(port, STATUS_PATH, { body: { args: since === undefined ? {} : { since } }, origin: true, credential })
  return parsed('status', () => parseStatus(text))
}

const REMOTE_LIMIT = 1024 * 1024

/**
 * The status of the Ultimate at an origin that the user approved, the one call that leaves this machine. It takes no
 * credential, so no `uh.token` can go with it. Node follows no redirect, and any answer but 200 is a failure.
 */
export async function readRemoteStatus(origin: string, since?: number): Promise<InstanceStatus> {
  const response = await new Promise<IncomingMessage>((done, fail) => {
    const sent = httpsRequest(`${origin}${STATUS_PATH}`, {
      method: 'POST',
      agent: false,
      // Set here because NODE_TLS_REJECT_UNAUTHORIZED in Hub's environment could otherwise turn validation off.
      rejectUnauthorized: true,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      headers: { Origin: origin, 'Content-Type': 'application/json' },
    }, done)
    sent.on('error', fail)
    sent.end(JSON.stringify({ args: since === undefined ? {} : { since } }))
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new UltimateError('protocol', `${origin} answered ${response.statusCode}`, false, response.statusCode)
  }
  const text = await textOf(response, REMOTE_LIMIT)
  try {
    return parseStatus(text)
  } catch {
    // The parser's message can quote the answer.
    throw new UltimateError('protocol', `${origin} gave no valid status`, true)
  }
}

/** The tab and the log show this, so it holds no text of the origin: Node's own message can quote names from a certificate. */
function remoteFailure(origin: string, error: unknown): string {
  if (error instanceof UltimateError) return error.message
  const { code, name } = error as NodeJS.ErrnoException
  return `${origin} did not answer (${typeof code === 'string' ? code : name})`
}

export type Conversation = { id: number; title: string | null; busy: boolean; inputAt: number | null }
/** A message to the user that the user has not answered or dismissed. `id` is its board message id, which answers it. */
export type OpenQuestion = { id: number; conversation: number; at: number; text: string }
/** `error` is set when the run of this message failed. */
export type AssistantMessage = { text: string | null; error: string | null }
export type Live = { conversations: Conversation[]; questions: OpenQuestion[] }

const idOf = (value: unknown, what: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(`${what} has no valid id`)
  return value as number
}

/**
 * `busy` comes from the task graph with Ultimate's own rule. The `busy` field of a summary can be 100 ms older than
 * the graph, which is long enough to show a conversation as idle directly after a submit.
 */
export function parseConversations(summaries: unknown, graph: unknown): Conversation[] {
  if (!Array.isArray(summaries)) throw new Error('conversations is not a list')
  const tasks = (graph as { tasks?: unknown } | null)?.tasks
  if (typeof tasks !== 'object' || tasks === null) throw new Error('tasks has no task table')
  const busy = new Set<unknown>()
  for (const task of Object.values(tasks)) if (!task?.background) busy.add(task?.conversationId)
  return summaries.map((summary) => {
    const { title, inputAt } = summary ?? {}
    const id = idOf(summary?.id, 'conversation')
    if (title !== undefined && typeof title !== 'string') throw new Error('conversation has no valid title')
    if (inputAt !== undefined && typeof inputAt !== 'number') throw new Error('conversation has no valid inputAt')
    return { id, title: title ?? null, busy: busy.has(id), inputAt: inputAt ?? null }
  })
}

/** Ultimate's `openQuestion` rule from its `lib/message-state.ts`, on its `board` document. */
export function parseOpenQuestions(board: unknown): OpenQuestion[] {
  const messages = (board as { messages?: unknown } | null)?.messages
  if (!Array.isArray(messages)) throw new Error('board has no messages')
  return messages
    .filter((message) => message?.to === 'user' && message.reply === true && message.state === 'delivered' && typeof message.from === 'number')
    .map(({ id, from, at, text }) => {
      if (typeof at !== 'number' || typeof text !== 'string') throw new Error('question has no valid time or text')
      return { id: idOf(id, 'question'), conversation: from, at, text }
    })
}

/** One page of history, newest first. `before` is absent on the last page. */
export function parseHistory(text: string): { messages: AssistantMessage[]; before?: number } {
  const { entries, before } = JSON.parse(text)
  if (!Array.isArray(entries)) throw new Error('history has no entries')
  if (before !== undefined && !Number.isSafeInteger(before)) throw new Error('history has no valid cursor')
  const messages = entries
    .filter((entry) => entry?.kind === 'pi.assistant')
    .map((entry): AssistantMessage => {
      const message = entry.model?.[0]
      if (!Array.isArray(message?.content)) throw new Error('assistant entry has no content')
      const said = message.content
        .filter((block: { type?: unknown }) => block?.type === 'text')
        .map((block: { text?: unknown }) => {
          if (typeof block.text !== 'string') throw new Error('text block has no text')
          return block.text
        })
        .join('')
      const failed = message.stopReason === 'error'
      return { text: said || null, error: failed ? (typeof message.errorMessage === 'string' ? message.errorMessage : 'The run failed.') : null }
    })
  return { messages, before }
}

/** One server-sent event. An event of a subscription has the subscription's id as its first data line. */
export function parseEvent(block: string): { name: string; data: unknown[] } | null {
  const lines = block.split('\n')
  const name = lines.find((line) => line.startsWith('event: '))?.slice(7)
  if (!name) return null
  return { name, data: lines.filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6))) }
}

const BOARD_SUBSCRIPTION = 1

/**
 * Ultimate gives its conversation list, its task graph, and its open questions only on the event stream that a page
 * uses. This opens the stream, reads the first of each, and closes it. Open questions cost one subscription, to the
 * `board` document.
 */
export async function readLive(port: number, withQuestions: boolean, credential?: Credential): Promise<Live> {
  const path = '/api/events'
  const stop = new AbortController()
  const found: { conversations?: unknown; tasks?: unknown; board?: unknown } = {}
  const complete = () => 'conversations' in found && 'tasks' in found && (!withQuestions || 'board' in found)
  try {
    const response = await request(port, path, {
      method: 'GET',
      headers: {},
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
      credential,
    })
    if (response.statusCode !== 200) throw new UltimateError('protocol', `${path} answered ${response.statusCode}`, false)
    let buffer = ''
    for await (const chunk of response.setEncoding('utf8')) {
      buffer += chunk
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const event = parsed('event', () => parseEvent(buffer.slice(0, end)))
        buffer = buffer.slice(end + 2)
        if (event?.name === 'conversations' || event?.name === 'tasks') found[event.name] = event.data[0]
        else if (event?.name === 'doc' && event.data[0] === BOARD_SUBSCRIPTION) found.board = (event.data[1] as { value?: unknown } | null)?.value
        else if (event?.name === 'stream' && withQuestions) {
          const id = (event.data[0] as { id?: unknown } | null)?.id
          if (typeof id !== 'string') throw new UltimateError('protocol', 'stream has no id', false)
          const spec = { sub: BOARD_SUBSCRIPTION, docs: ['board'], view: false }
          try {
            const text = await call(port, `${path}/${id}`, { body: { subscribe: [spec], unsubscribe: [] }, credential })
            const answer = parsed('subscriptions', () => JSON.parse(text))
            if (answer.refused?.[BOARD_SUBSCRIPTION] !== undefined)
              throw new UltimateError('protocol', `board subscription refused: ${answer.refused[BOARD_SUBSCRIPTION]}`, false)
          } catch (error) {
            // Before Ultimate's batched subscriptions, each subscription had its own endpoint.
            if (!(error instanceof UltimateError) || error.status !== 404) throw error
            await call(port, `${path}/${id}/${BOARD_SUBSCRIPTION}`, { body: { docs: ['board'], view: false }, credential })
          }
        }
        if (complete()) break
      }
      if (complete()) break
    }
  } catch (error) {
    if (error instanceof UltimateError) throw error
    const cause = (error as { cause?: unknown }).cause
    throw new UltimateError('unreachable', `${path}: ${String(cause ?? error)}`, false)
  } finally {
    stop.abort()
  }
  if (!complete()) throw new UltimateError('protocol', `${path} ended before the first state`, false)
  return parsed('events', () => ({
    conversations: parseConversations(found.conversations, found.tasks),
    questions: withQuestions ? parseOpenQuestions(found.board) : [],
  }))
}

/** Newest first, down to the newest message that has text. Throws `not_found` for an unknown conversation. */
export async function readAssistantMessages(port: number, conversation: number, credential?: Credential): Promise<AssistantMessage[]> {
  const messages: AssistantMessage[] = []
  for (let before: number | undefined = Number.MAX_SAFE_INTEGER; before !== undefined; ) {
    const text = await call(port, `/api/conversations/${conversation}/history?before=${before}`, { credential })
    const page = parsed('history', () => parseHistory(text))
    const answer = page.messages.findIndex((message) => message.text !== null)
    if (answer !== -1) return [...messages, ...page.messages.slice(0, answer + 1)]
    messages.push(...page.messages)
    before = page.before
  }
  return messages
}

export async function createConversation(port: number, title: string | undefined, credential?: Credential): Promise<number> {
  const text = await call(port, '/api/conversations', { body: { title }, timeout: WRITE_TIMEOUT_MS, credential })
  return parsed('new conversation', () => idOf(JSON.parse(text).id, 'new conversation'))
}

/** Ultimate has no idempotency key for a submit. The caller must make sure that it sends each prompt once. */
export async function submit(port: number, conversation: number, prompt: string, credential?: Credential): Promise<number> {
  const text = await call(port, `/api/conversations/${conversation}/submit`, { body: { text: prompt }, timeout: WRITE_TIMEOUT_MS, credential })
  return parsed('submission', () => idOf(JSON.parse(text).submissionId, 'submission'))
}

/** Asks each instance on its own clock, and never waits, so that a slow Ultimate cannot hold a scan. */
export function createStatusPoller(log: Log, answer: (command: Extract<Command, { type: 'status' | 'remote-refused' | 'remote-failed' }>) => void) {
  const asked = new Map<string, { origin: string; at: number }>()
  return function poll(targets: StatusTarget[], sinceOf: (root: string) => number | undefined) {
    const now = performance.now()
    const running = new Set(targets.map(({ root }) => root))
    for (const root of asked.keys()) if (!running.has(root)) asked.delete(root)
    for (const target of targets) {
      const { root } = target
      const remote = 'approvedOrigin' in target
      const origin = remote ? target.approvedOrigin : localOrigin(target.port)
      const last = asked.get(root)
      if (last?.origin === origin && now - last.at < STATUS_INTERVAL_MS) continue
      asked.set(root, { origin, at: now })
      const since = sinceOf(root)
      const read = remote
        ? readRemoteStatus(origin, since)
        : // A guarded instance answers only with its token, proven on each connection as for `uh`.
          readUhToken(root, target.port, log).then((credential) => readStatus(target.port, since, credential))
      read
        .then((status) => answer({ type: 'status', root, origin, since, status }))
        .catch((error) => {
          log(`status ${root}: ${remote ? remoteFailure(origin, error) : String(error)}`)
          if (!remote) return
          if (error instanceof UltimateError && (error.status === 401 || error.status === 403)) answer({ type: 'remote-refused', root, origin })
          else answer({ type: 'remote-failed', root, origin, error: remoteFailure(origin, error), page: false })
        })
    }
  }
}

/**
 * Whether the instance answers its status. Only one that refuses it with 403 is asked again with the credential that
 * `uh` and the poll would send, so a guarded one answers too and an unguarded one never needs its token file.
 */
export async function statusAnswers(root: string, port: number, log: Log): Promise<boolean> {
  const status = await statusOf(port)
  if (status !== 'refused') return status === 'answers'
  return readUhToken(root, port, log)
    .then((credential) => readStatus(port, undefined, credential))
    .then(() => true, () => false)
}

/** `refused` is a 403: an Ultimate that answers only its own page and `uh`. Anything else that fails is `silent`. */
const statusOf = (port: number): Promise<'answers' | 'refused' | 'silent'> =>
  readStatus(port, undefined).then(
    () => 'answers' as const,
    (error) => (error instanceof UltimateError && error.status === 403 ? 'refused' : 'silent'),
  )

const PS = '/bin/ps'
const LSOF = '/usr/sbin/lsof'
const LOGIN_SHELL_TIMEOUT_MS = 5000

/**
 * One supervisor, proven by its lock, its socket, its user, and its start time. Never saved. For a sandbox, the pid is
 * the launcher of its lock, which stops the sandbox on SIGTERM, and `restart` is the lock's command to start it again.
 */
export type Supervisor = { pid: number; start: string; port: number; sandbox?: { restart: string[] | null } }

type Ran = { stdout: string; error: (Error & { code?: unknown }) | null }

function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: LSOF_TIMEOUT_MS, env }, (error, stdout) => resolve({ stdout, error }))
  })
}

/** lsof and ps exit 1 with no output when nothing matches. Any other failure says nothing about the process. */
async function query(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout, error } = await run(file, args, env)
  if (error && !(error.code === 1 && stdout.trim() === '')) throw new Error(`Hub could not check the process (${file.split('/').pop()} failed).`)
  return stdout
}

type ProcessInfo = { uid: number; start: string }

/** What a scan and a token need to know about local processes. Each method throws when its check could not run. */
type ProcessProof = {
  name: string
  /** The TCP ports that each process listens on. */
  listeners(): Promise<Listeners>
  listenersOf(port: number): Promise<number[]>
  portsOf(pid: number): Promise<Set<number>>
  /** null when the process is gone. `start` tells it from a later process with the same pid. */
  processOf(pid: number): Promise<ProcessInfo | null>
  /** Whether `pid` holds the server end of the loopback connection from our `localPort` to `port`. */
  holds(pid: number, port: number, localPort: number): Promise<boolean>
}

const macProof: ProcessProof = {
  name: 'lsof',
  listeners: () =>
    new Promise((resolve, reject) => {
      // An absolute path, because an app opened from Finder does not get the shell's PATH.
      execFile(LSOF, ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { timeout: LSOF_TIMEOUT_MS }, (error, stdout, stderr) => {
        // lsof exits 1, with nothing on stderr, when no process listens.
        if (error && (error.code !== 1 || stderr)) reject(error)
        else resolve(parseListeners(stdout))
      })
    }),
  async listenersOf(port) {
    const output = await query(LSOF, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'])
    return [...new Set(output.split('\n').filter((line) => line.startsWith('p')).map((line) => Number(line.slice(1))))]
  },
  async portsOf(pid) {
    return parseListeners(await query(LSOF, ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fpn'])).get(pid) ?? new Set()
  },
  // `lstart` has a resolution of one second, the same that Ultimate uses for its storage lock.
  async processOf(pid) {
    const output = (await query(PS, ['-o', 'uid=,lstart=', '-p', String(pid)], { ...process.env, LC_ALL: 'C' })).trim()
    if (output === '') return null
    const [uid, ...start] = output.split(/\s+/)
    return { uid: Number(uid), start: start.join(' ') }
  },
  async holds(pid, port, localPort) {
    const output = await query(LSOF, ['-nP', '-a', '-p', String(pid), `-iTCP@127.0.0.1:${localPort}`, '-Fn'])
    return output.split('\n').includes(`n127.0.0.1:${port}->127.0.0.1:${localPort}`)
  },
}

const TCP_LISTEN = 0x0a
const TCP_ESTABLISHED = 0x01

export type TcpRow = { local: { address: string; port: number }; remote: { address: string; port: number }; state: number; inode: number }

/** Linux prints each 32-bit word of an address in host order, which is little-endian on every platform that UH Host runs on. */
function procAddress(hex: string): string {
  const read = hex.match(/../g)!.map((pair) => parseInt(pair, 16))
  const bytes = Array.from({ length: read.length / 4 }, (_, at) => read.slice(at * 4, at * 4 + 4).reverse()).flat()
  if (bytes.length === 4) return bytes.join('.')
  const groups = Array.from({ length: 8 }, (_, at) => ((bytes[at * 2] << 8) | bytes[at * 2 + 1]).toString(16))
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') return bytes.slice(12).join('.')
  return groups.join(':')
}

/** The rows of `/proc/net/tcp` or `/proc/net/tcp6`. An IPv4 address mapped into IPv6 reads as IPv4. */
export function parseProcNetTcp(text: string): TcpRow[] {
  return text
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length >= 10)
    .map(([, local, remote, state, , , , , , inode]) => {
      const endpoint = (field: string) => {
        const [address, port] = field.split(':')
        return { address: procAddress(address), port: parseInt(port, 16) }
      }
      return { local: endpoint(local), remote: endpoint(remote), state: parseInt(state, 16), inode: Number(inode) }
    })
}

/** The process's start in clock ticks after boot, field 22 of `/proc/<pid>/stat`. The name in field 2 can hold spaces and parentheses. */
export function parseProcStart(stat: string): string {
  const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
  if (!/^\d+$/.test(start ?? '')) throw new Error('stat has no start time')
  return start
}

/** The effective user id from `/proc/<pid>/status`, the one that `ps -o uid` gives. */
export function parseProcUid(status: string): number {
  const uid = /^Uid:\s+\d+\s+(\d+)/m.exec(status)?.[1]
  if (uid === undefined) throw new Error('status has no uid')
  return Number(uid)
}

/** The ports that each process listens on, from the TCP tables and the socket inodes of each process's descriptors. */
export function procListeners(rows: TcpRow[], sockets: Map<number, number[]>): Listeners {
  const ports = new Map(rows.filter(({ state }) => state === TCP_LISTEN).map(({ inode, local }) => [inode, local.port]))
  const listeners: Listeners = new Map()
  for (const [pid, inodes] of sockets) {
    const owned = inodes.flatMap((inode) => (ports.has(inode) ? [ports.get(inode)!] : []))
    if (owned.length) listeners.set(pid, new Set(owned))
  }
  return listeners
}

/** The inode of the server end of the loopback connection from `localPort` to `port`. */
export function procConnection(rows: TcpRow[], port: number, localPort: number): number | null {
  const row = rows.find(
    ({ local, remote, state }) =>
      state === TCP_ESTABLISHED && local.address === '127.0.0.1' && local.port === port && remote.address === '127.0.0.1' && remote.port === localPort,
  )
  return row?.inode ?? null
}

const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT' || error.code === 'ESRCH'

async function procRows(): Promise<TcpRow[]> {
  const tcp6 = await readFile('/proc/net/tcp6', 'utf8').catch((error) => (missing(error) ? '' : Promise.reject(error)))
  return [...parseProcNetTcp(await readFile('/proc/net/tcp', 'utf8')), ...parseProcNetTcp(tcp6)]
}

/** The socket inodes that `pid` holds. Another user's process, or one that ended, holds none that we can see. */
async function procSockets(pid: number): Promise<number[]> {
  const folder = `/proc/${pid}/fd`
  const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => (missing(error) || error.code === 'EACCES' ? [] : Promise.reject(error)))
  const links = await Promise.all(names.map((name) => readlink(join(folder, name)).catch(() => '')))
  return links.flatMap((link) => /^socket:\[(\d+)\]$/.exec(link)?.slice(1).map(Number) ?? [])
}

async function procAllListeners(): Promise<Listeners> {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name)).map(Number)
  const sockets = new Map(await Promise.all(pids.map(async (pid) => [pid, await procSockets(pid)] as const)))
  return procListeners(await procRows(), sockets)
}

/** One boot's id: the start in ticks after boot names a process only within one boot. */
let bootId: Promise<string> | undefined

const linuxProof: ProcessProof = {
  name: '/proc',
  listeners: procAllListeners,
  async listenersOf(port) {
    return [...(await procAllListeners())].filter(([, ports]) => ports.has(port)).map(([pid]) => pid)
  },
  async portsOf(pid) {
    return procListeners(await procRows(), new Map([[pid, await procSockets(pid)]])).get(pid) ?? new Set()
  },
  async processOf(pid) {
    try {
      const [stat, status] = await Promise.all([readFile(`/proc/${pid}/stat`, 'utf8'), readFile(`/proc/${pid}/status`, 'utf8')])
      bootId ??= readFile('/proc/sys/kernel/random/boot_id', 'utf8').then((text) => text.trim())
      return { uid: parseProcUid(status), start: `${await bootId} ${parseProcStart(stat)}` }
    } catch (error) {
      if (missing(error as NodeJS.ErrnoException)) return null
      throw new Error(`Hub could not check the process (${String(error)}).`)
    }
  },
  async holds(pid, port, localPort) {
    const inode = procConnection(await procRows(), port, localPort)
    return inode !== null && (await procSockets(pid)).includes(inode)
  },
}

const proof = process.platform === 'linux' ? linuxProof : macProof

const processOf = (pid: number) => proof.processOf(pid)

async function fdPaths(pid: number, fd: string): Promise<string[]> {
  const output = await query(LSOF, ['-a', '-p', String(pid), '-d', fd, '-Fn'])
  return output.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1))
}

/** A check that ran and said no. A check that could not run is a plain Error, because it proves nothing either way. */
class NotProven extends Error {}

async function verifyLocal(lock: Lock): Promise<Supervisor> {
  if (!(await proof.portsOf(lock.pid)).has(lock.port)) throw new NotProven('The process in the lock does not own its port.')
  const found = await processOf(lock.pid)
  if (!found) throw new NotProven('The process in the lock is gone.')
  if (found.uid !== process.getuid!()) throw new NotProven('The process belongs to another user.')
  return { pid: lock.pid, start: found.start, port: lock.port }
}

/**
 * A sandbox can share Ultimate's project folder, so its project can also have an `ultimate.lock` with a pid from inside
 * the sandbox. Only a local lock that fails its proof gives way to the sandbox. If the check could not run, Hub stops.
 */
export async function verifySupervisor(root: string, log: Log): Promise<Supervisor> {
  const { locks, sandboxes } = await readLocks(log)
  const lock = locks.find(({ project }) => project === root)
  let refusal: Error | null = null
  if (lock)
    try {
      return await verifyLocal(lock)
    } catch (error) {
      if (!(error instanceof NotProven)) throw error
      refusal = error
    }
  if (sandboxes.some(({ project }) => project === root)) {
    const listeners = await readListeners(log)
    if (!listeners) throw new Error('Hub could not check the process (lsof failed).')
    const sandbox = (await shownSandboxes(provenLocal(locks, listeners), sandboxes)).get(root)
    if (sandbox) return { pid: sandbox.pid, start: sandbox.start, port: sandbox.port, sandbox: { restart: sandbox.restart } }
  }
  throw refusal ?? new Error('Ultimate is not running for this project.')
}

/**
 * The entry is the text that ends in `bin/ultimate.ts`. A relative path, as `pnpm start` gives (`node bin/ultimate.ts`),
 * resolves against the working directory, and the first split at a space that exists on disk handles paths with spaces.
 */
export function entryOf(args: string, cwd: string, exists: (path: string) => boolean): string | null {
  const match = /[ /]bin\/ultimate\.ts/.exec(args)
  if (!match) return null
  const end = match.index + match[0].length
  for (let at = args.indexOf(' '); at !== -1 && at < end; at = args.indexOf(' ', at + 1)) {
    const candidate = resolve(cwd, args.slice(at + 1, end))
    if (exists(candidate)) return candidate
  }
  return null
}

export async function verifyLauncher(launcher: Launcher): Promise<void> {
  if ('command' in launcher) {
    const [program] = launcher.command
    await access(program, constants.X_OK).catch(() => {
      throw new Error(`The sandbox's restart command is not available at ${program}.`)
    })
    return
  }
  try {
    await access(launcher.node, constants.X_OK)
  } catch {
    throw new Error(`Node is not available at ${launcher.node}.`)
  }
  try {
    const { name } = JSON.parse(await readFile(join(launcher.entry, '../../package.json'), 'utf8'))
    if (name !== 'ultimate' || !(await stat(launcher.entry)).isFile()) throw new Error()
  } catch {
    throw new Error(`Ultimate is not available at ${launcher.entry}.`)
  }
}

/**
 * For a local Ultimate, the Node binary that runs the supervisor, and its `bin/ultimate.ts`. `ps -o comm=` gives only
 * `node`. For a sandbox, the restart command of its lock.
 */
export async function readLauncher(target: Supervisor): Promise<Launcher> {
  if (target.sandbox) {
    const { restart } = target.sandbox
    if (!restart) throw new Error('This sandbox gives Hub no command to start it again, so Hub can close it but not pause it.')
    const launcher = { command: restart }
    await verifyLauncher(launcher)
    return launcher
  }
  const [node] = await fdPaths(target.pid, 'txt')
  const [cwd] = await fdPaths(target.pid, 'cwd')
  const args = (await query(PS, ['-o', 'args=', '-p', String(target.pid)])).trim()
  const entry = node && cwd ? entryOf(args, cwd, existsSync) : null
  if (!node || !entry) throw new Error('Hub cannot find how this Ultimate was started, so it could not start it again.')
  const launcher = { node: realpathSync(node), entry: realpathSync(entry) }
  await verifyLauncher(launcher)
  return launcher
}

export async function signalSupervisor(target: Supervisor): Promise<void> {
  const found = await processOf(target.pid)
  if (found?.start !== target.start || found.uid !== process.getuid!()) throw new Error('The process changed, so Hub did not stop it.')
  // macOS has no way to signal a verified process atomically. The PID can be reused between the ps read above and this
  // signal, which was 1.2 ms apart (median of 20) on a development Mac. The design accepts this limit.
  process.kill(target.pid, 'SIGTERM')
}

/** True once the PID no longer has the same start time. A failed ps proves nothing. */
export async function exited(target: Supervisor): Promise<boolean> {
  return (await processOf(target.pid))?.start !== target.start
}

export function launchPath(loginPath: string | null, nodeFolder: string, hubPath: string | undefined): string {
  if (loginPath === null) return [nodeFolder, hubPath].filter(Boolean).join(':')
  return loginPath.split(':').includes(nodeFolder) ? loginPath : `${loginPath}:${nodeFolder}`
}

let loginPath: Promise<string | null> | undefined

/** Runs the login shell once, only to read its PATH for the Ultimates that the app starts. An app opened from Finder has `/usr/bin:/bin:/usr/sbin:/sbin`. */
function readLoginPath(log: Log): Promise<string | null> {
  loginPath ??= new Promise((done) => {
    const shell = process.env.SHELL || userInfo().shell
    if (!shell) {
      log('login shell PATH: no shell, so Hub uses its own PATH')
      return done(null)
    }
    execFile(shell, ['-l', '-c', 'printf %s "$PATH"'], { timeout: LOGIN_SHELL_TIMEOUT_MS }, (error, stdout) => {
      const path = stdout.split('\n').at(-1)!.trim()
      if (error || !path.startsWith('/')) {
        log(`login shell PATH: ${shell} ${error ? String(error).split('\n')[0] : 'gave no absolute PATH'}, so Hub uses its own PATH`)
        done(null)
      } else done(path)
    })
  })
  return loginPath
}

/** Detached, with no pipe to Hub, so that it outlives Hub. Its stderr goes to a file, never a pipe. */
export async function startSupervisor(launcher: Launcher, root: string, stderrPath: string, log: Log): Promise<ChildProcess> {
  const { ULTIMATE_HOME: _home, ULTIMATE_PORT: _port, ...env } = process.env
  const login = await readLoginPath(log)
  env.PATH = 'command' in launcher ? (login ?? process.env.PATH) : launchPath(login, dirname(launcher.node), process.env.PATH)
  const [program, ...args] = 'command' in launcher ? launcher.command : [launcher.node, launcher.entry, root, '--no-open']
  const stderr = openSync(stderrPath, 'w')
  try {
    const child = spawn(program, args, { cwd: root, detached: true, stdio: ['ignore', 'ignore', stderr], env })
    child.unref()
    return child
  } finally {
    closeSync(stderr)
  }
}
