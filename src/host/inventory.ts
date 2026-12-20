import { basename } from 'node:path'
import { type Direct, type OpenQuestion, type Scan, createDirectScanner, readLive, readStatus, readUhToken } from '../main/ultimate.ts'
import type { InstanceStatus, Suggestion } from '../shared/tabs.ts'
import { type AlertSource, type OpenAlert, alertsOf } from './alerts.ts'
import type { Project, QuestionRef, RemoteStatus } from './contract.ts'
import { keyedId, randomId } from './ids.ts'
import type { Store } from './store.ts'

type Log = (line: string) => void

/** What the page proxy needs of a running project. Never sent to a client. */
export type Run = { generation: string; port: number; home: string }

/** One process of a project, from the first scan that proved it until it is gone. */
type Running = Run & {
  root: string
  /** When the Host first saw this process. Failures count from here. */
  since: number
  status: RemoteStatus | null
  failures: number
  busy: number | null
  lastFailureAt: number | null
  lastFinishedAt: number | null
  /** The last list that the Host could read, kept while Ultimate does not answer. */
  questions: QuestionRef[]
  available: boolean
  askedAt: number
  asking: boolean
}

/** A project as every device sees it. `page` depends on the device, so the API adds it. */
export type Seen = Omit<Project, 'page'> & { available: boolean }

export type View = { boot: string; revision: number; fresh: boolean; observedAt: number; projects: Seen[] }

export type Ultimate = {
  status(root: string, port: number, since: number): Promise<InstanceStatus>
  questions(root: string, port: number): Promise<OpenQuestion[]>
}

/** A guarded Ultimate answers only with its token, proven on each connection, as for `uh`. */
export const realUltimate = (log: Log): Ultimate => ({
  status: async (root, port, since) => readStatus(port, since, await readUhToken(root, port, log)),
  questions: async (root, port) => (await readLive(port, true, await readUhToken(root, port, log))).questions,
})

/** A status that only got older is sent again after this long, so that a client never sees it as older than 60 seconds. */
const REFRESH_MS = 20000

export type InventoryOptions = {
  store: Store
  key: Buffer
  now: () => number
  log: Log
  scan?: () => Promise<Scan<Direct>>
  ultimate?: Ultimate
  scanMs?: number
  statusMs?: number
  /** A process of a project started, ended, or was replaced. */
  onRun(projectId: string, run: Run | null): void
  /** The view got a new revision. */
  onChange(view: View, alerts: Map<string, OpenAlert>): void
}

export function createInventory({ store, key, now, log, scan = createDirectScanner(log), ultimate = realUltimate(log), scanMs = 2000, statusMs = 5000, onRun, onChange }: InventoryOptions) {
  const runs = new Map<string, Running>()
  const labels = new Map<string, Suggestion>()
  let view: View = { boot: randomId(10), revision: 0, fresh: false, observedAt: now(), projects: [] }
  let alerts = new Map<string, OpenAlert>()
  let significant = ''
  let publishedAt = -Infinity
  let queue = Promise.resolve()
  let timer: NodeJS.Timeout | undefined
  let stopped = false

  const generationOf = ({ root, pid, start }: Direct) => `g_${keyedId(key, `${root}\n${pid}\n${start}`, 16)}`

  function seen(): Seen[] {
    return store
      .read()
      .projects.filter(({ allowed }) => allowed)
      .map(({ projectId, root }) => {
        const run = runs.get(projectId)
        const label = labels.get(root)
        const folder = basename(root)
        return {
          projectId,
          name: label?.name ?? folder,
          folder,
          group: label?.group ?? null,
          generation: run?.generation ?? null,
          runtime: run ? ('running' as const) : ('stopped' as const),
          status: run?.status ?? null,
          questions: run?.questions ?? [],
          available: run?.available ?? false,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId))
  }

  function publish() {
    const projects = seen()
    const next = JSON.stringify([view.fresh, projects.map((project) => ({ ...project, status: project.status && { ...project.status, observedAt: 0 } }))])
    if (next === significant && performance.now() - publishedAt < REFRESH_MS) return
    significant = next
    publishedAt = performance.now()
    view = { ...view, revision: view.revision + 1, projects }
    const sources: AlertSource[] = [...runs].map(([projectId, run]) => ({ projectId, ...run }))
    alerts = alertsOf(sources, key)
    onChange(view, alerts)
  }

  async function ask(projectId: string, run: Running) {
    run.asking = true
    run.askedAt = performance.now()
    let status: InstanceStatus | null = null
    let questions: QuestionRef[] | null = null
    try {
      status = await ultimate.status(run.root, run.port, run.since)
      questions = status.questions === 0 ? [] : (await ultimate.questions(run.root, run.port)).map(({ id, conversation, at }) => ({ questionId: id, conversationId: conversation, at }))
    } catch (error) {
      log(`status of ${projectId}: ${String(error)}`)
    } finally {
      run.asking = false
    }
    if (runs.get(projectId) !== run) return
    const at = now()
    if (status) {
      if (status.failures > run.failures) run.lastFailureAt = at
      if (run.busy !== null && run.busy > 0 && status.busy === 0) run.lastFinishedAt = at
      run.failures = status.failures
      run.busy = status.busy
    }
    run.status = status && {
      questions: status.questions,
      busy: status.busy,
      failures: status.failures,
      lastFailureAt: run.lastFailureAt,
      lastFinishedAt: run.lastFinishedAt,
      observedAt: at,
    }
    run.available = questions !== null
    if (questions) run.questions = questions
    publish()
  }

  async function tick() {
    const { instances, fresh } = await scan()
    const found = new Map(instances.map((instance) => [instance.root, instance]))
    const allowed = store.read().projects.filter((record) => record.allowed)
    view = { ...view, fresh, observedAt: now() }
    for (const { projectId, root } of allowed) {
      const direct = found.get(root)
      if (direct?.suggested) labels.set(root, direct.suggested)
      const generation = direct ? generationOf(direct) : null
      const current = runs.get(projectId)
      if ((current?.generation ?? null) === generation) continue
      runs.delete(projectId)
      if (direct && generation) {
        const run = { generation, port: direct.port, home: direct.home }
        runs.set(projectId, {
          ...run,
          root,
          since: now(),
          status: null,
          failures: 0,
          busy: null,
          lastFailureAt: null,
          lastFinishedAt: null,
          questions: [],
          available: false,
          askedAt: -Infinity,
          asking: false,
        })
        onRun(projectId, run)
      } else onRun(projectId, null)
    }
    for (const projectId of runs.keys())
      if (!allowed.some((record) => record.projectId === projectId)) {
        runs.delete(projectId)
        onRun(projectId, null)
      }
    // Each project on its own clock, never awaited, so that a slow Ultimate cannot hold a scan.
    for (const [projectId, run] of runs) if (!run.asking && performance.now() - run.askedAt >= statusMs) void ask(projectId, run)
    publish()
  }

  /** Scans run one at a time: the loop's and those that an owner command asks for. */
  const scanNow = () => (queue = queue.then(tick).catch((error) => log(`scan: ${String(error)}`)))

  async function loop() {
    await scanNow()
    if (!stopped) timer = setTimeout(loop, scanMs)
  }

  return {
    start: loop,
    scanNow,
    stop() {
      stopped = true
      clearTimeout(timer)
    },
    view: () => view,
    alerts: () => alerts,
    running(projectId: string): Run | null {
      const run = runs.get(projectId)
      return run ? { generation: run.generation, port: run.port, home: run.home } : null
    },
  }
}

export type Inventory = ReturnType<typeof createInventory>
