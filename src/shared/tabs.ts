/** Wide enough for the name in the top row beside its three buttons. */
export const SIDEBAR_WIDTH = 308
/** The hidden sidebar leaves this strip, with the window buttons and the one button that shows the sidebar again. */
export const RAIL_WIDTH = 80
/** The gap between a page and the terminal panel. The sidebar view shows through it, and it is the drag handle. */
export const PANEL_GAP = 6
/** The height of the title bar: the sidebar's top row, and the bar above the pages. It moves the window. A page is Ultimate's own, so it cannot hold a drag region. */
export const TITLE_BAR = 46

// A running project, read from disk and proven. Never saved by the app.
export type Instance = {
  root: string // Absolute project path. This is the identity.
  port: number
  suggested?: Suggestion // From the launcher's label file (docs/labels.md). A tab takes it once, when it first appears.
}

/** The name and group that the process that started an Ultimate suggests for its tab. */
export type Suggestion = { name: string | null; group: string | null }

declare const groupIdBrand: unique symbol
/** The renderer makes it, so that the reducer stays pure. */
export type GroupId = string & { readonly [groupIdBrand]: true }

export const UNGROUPED = 'Ungrouped'
const GROUP_NAME_MAX = 60

export type UserGroup = {
  id: GroupId
  name: string
  collapsed: boolean
}

/**
 * How to start Ultimate again. For a local Ultimate, both paths are absolute and real, and `entry` is
 * `<clone>/bin/ultimate.ts`. For a sandbox, `command` is the `restart` of its lock (docs/sandbox.md).
 */
export type Launcher = { node: string; entry: string } | { command: string[] }

/** A command that Hub can run with no shell: an absolute program, then its arguments. */
export const isCommand = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((part) => typeof part === 'string') && typeof value[0] === 'string' && value[0].startsWith('/')

/** Saved before any signal. It records a request, never permission to signal. */
export type Lifecycle = { kind: 'paused'; launcher: Launcher } | { kind: 'closing' }

// Keyed by root, never by port.
export type SavedTab = {
  root: string
  name: string | null // null means use the folder name.
  groupId: GroupId | null // null means Ungrouped.
  lifecycle: Lifecycle | null
  favorite: boolean // A favorite shows in its own place and again in Favorites.
  approvedOrigin: string | null // Only the user's approval sets it. The tab then shows this Ultimate instead of a local one.
}

/** tabs.json. One file, so that a group removal and the moves of its tabs save together. */
export type Saved = {
  groups: UserGroup[]
  tabs: SavedTab[] // Every known project, including hidden ones. The order inside each group is this order.
  zoom: number // The zoom factor of every Ultimate page. 1 is actual size.
  sidebar: SidebarForm
  favoritesCollapsed: boolean
}

export type SidebarForm = 'full' | 'rail'

export const sidebarWidth = (form: SidebarForm) => (form === 'rail' ? RAIL_WIDTH : SIDEBAR_WIDTH)

/** Chrome's zoom steps. */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const
export type ZoomStep = 'in' | 'out' | 'reset'

export function zoomed(zoom: number, step: ZoomStep): number {
  if (step === 'reset') return 1
  if (step === 'in') return ZOOM_STEPS.find((factor) => factor > zoom) ?? zoom
  return ZOOM_STEPS.findLast((factor) => factor < zoom) ?? zoom
}

// One answer of Ultimate's status action. It reports per instance, not per agent.
export type InstanceStatus = {
  questions: number
  failures: number // Only those since the time the app asked about.
  busy: number
}

export type StatusKind = 'needs-you' | 'failed' | 'working' | 'done' | 'idle' | 'unknown'

export const STATUS_ORDER: readonly { kind: StatusKind; label: string }[] = [
  { kind: 'needs-you', label: 'Needs You' },
  { kind: 'failed', label: 'Failed' },
  { kind: 'working', label: 'Working' },
  { kind: 'done', label: 'Done' },
  { kind: 'idle', label: 'Idle' },
  { kind: 'unknown', label: 'Unknown' },
]

const STATUS_MAX_AGE_MS = 60000

// Ultimate has no Done state, so the app derives it.
type LastStatus = InstanceStatus & { done: boolean; answeredAt: number }

const isFresh = (status: LastStatus, now: number) => now - status.answeredAt <= STATUS_MAX_AGE_MS

declare const operationIdBrand: unique symbol
/** The main process makes it, so that a result for an old operation cannot change a newer one. */
export type OperationId = string & { readonly [operationIdBrand]: true }
export type LifecycleAction = 'pause' | 'close' | 'play'

/** In memory only. At most one for each root. `checking` comes before the confirmation and is never shown. */
export type Operation = { id: OperationId; action: LifecycleAction; phase: 'checking' | 'acting'; late: boolean }

export type TabsState = {
  saved: Saved
  instances: Instance[]
  selected: string | null
  watched: Record<string, LastStatus>
  seenAt: Record<string, number> // When the user last selected each tab, in this run of the app.
  operations: Record<string, Operation>
  remotes: Record<string, Remote> // For tabs with an approved origin. Absent until the first answer or failure.
  errors: Record<string, string> // The last failed action of each root. The next action on that root clears it.
}

/** A page opens only after its origin has answered, so a certificate or a redirect that Hub refuses never loads one. `error` is why it has not. */
type Remote = { reached: boolean; error: string | null; pageFailedAt: number | null }

// An origin can answer its status while its page never loads, so each answer must not open the page again.
const PAGE_RETRY_MS = 30000

/** `unreached` is only for a tab with an approved origin. */
export type RowLifecycle = 'running' | 'stopping' | 'closing' | 'paused' | 'starting' | 'stopped' | 'unreached'

/** Nothing runs in the tab, and Hub is not starting or stopping it, so its row is dimmed. */
export const isDown = (lifecycle: RowLifecycle) => lifecycle === 'paused' || lifecycle === 'stopped' || lifecycle === 'unreached'

export type Row = {
  root: string
  label: string
  port: number | null // null also when the tab has an approved origin.
  approvedOrigin: string | null
  selected: boolean
  lifecycle: RowLifecycle
  status: StatusKind | null // null while the project is not running.
  error: string | null
  favorite: boolean
}

export type StatusSection = { kind: StatusKind; label: string; rows: Row[] }

export type GroupView = {
  id: GroupId
  name: string
  collapsed: boolean
  count: number
  hidesSelected: boolean
  status: StatusKind | null // The most urgent status of its rows, or null when each is idle or not running.
  rows: Row[] // Also when collapsed. The renderer hides them.
}

/** The favorite rows, in sidebar order. Each row also shows in its group or in Ungrouped. */
export type FavoritesView = {
  collapsed: boolean
  status: StatusKind | null
  rows: Row[]
}

export type Sidebar = {
  form: SidebarForm
  favorites: FavoritesView
  groups: GroupView[]
  ungrouped: Row[]
  status: StatusSection[]
}

export type MainArea =
  | { kind: 'page'; root: string; origin: string }
  | { kind: 'message'; root: string; label: string; lifecycle: Exclude<RowLifecycle, 'running'>; error: string | null }
  | { kind: 'empty' }

export type Command =
  | { type: 'scan'; instances: Instance[]; fresh: boolean } // fresh is false when lsof failed.
  | { type: 'select'; root: string }
  | { type: 'add'; root: string; launcher: Launcher | null } // From + > Ultimate. The launcher lets a stopped project start.
  | { type: 'rename'; root: string; name: string }
  | { type: 'move'; root: string; target: string; place: 'before' | 'after' }
  | { type: 'remove'; root: string }
  | { type: 'favorite'; root: string; favorite: boolean }
  | { type: 'collapse-favorites'; collapsed: boolean }
  | { type: 'cycle'; by: 1 | -1 }
  | { type: 'approve-origin'; root: string; origin: string | null } // null takes the approval back.
  | { type: 'remote-refused'; root: string; origin: string } // It answered, but gives Hub no status. Its page can still sign in.
  | { type: 'remote-failed'; root: string; origin: string; error: string; page: boolean } // page: the page did not load, else only a status call failed.
  | { type: 'status'; root: string; origin: string; since: number | undefined; status: InstanceStatus }
  | { type: 'create-group'; id: GroupId; name: string }
  | { type: 'rename-group'; id: GroupId; name: string }
  | { type: 'remove-group'; id: GroupId }
  | { type: 'move-group'; id: GroupId; target: GroupId; place: 'before' | 'after' }
  | { type: 'collapse-group'; id: GroupId; collapsed: boolean }
  | { type: 'move-to-group'; root: string; groupId: GroupId | null }
  | { type: 'zoom'; step: ZoomStep }
  | { type: 'toggle-sidebar' }
  | { type: 'lifecycle'; root: string; id: OperationId; action: LifecycleAction }
  | { type: 'lifecycle-confirmed'; root: string; id: OperationId; launcher: Launcher | null }
  | { type: 'lifecycle-stopped'; root: string; id: OperationId; replaced: boolean }
  | { type: 'lifecycle-started'; root: string; id: OperationId }
  | { type: 'lifecycle-failed'; root: string; id: OperationId; error: string | null; before: boolean } // before: no signal was sent.
  | { type: 'lifecycle-late'; root: string; id: OperationId; error: string }

type LifecycleResult = Extract<Command, { type: `lifecycle-${string}` }>

export const INSTANCE_CHANGED = 'Another Ultimate started for this project, so Hub did not close it.'

export type NameRefusal = 'empty' | 'too-long' | 'taken'

export function groupNameRefusal(groups: readonly UserGroup[], name: string, renaming?: GroupId): NameRefusal | null {
  const trimmed = name.trim()
  if (trimmed === '') return 'empty'
  if ([...trimmed].length > GROUP_NAME_MAX) return 'too-long'
  const lower = trimmed.toLowerCase()
  if (lower === UNGROUPED.toLowerCase() || groups.some((group) => group.id !== renaming && group.name.toLowerCase() === lower)) return 'taken'
  return null
}

const groupNamed = (groups: readonly UserGroup[], name: string | null | undefined) =>
  name ? groups.find((group) => group.name.toLowerCase() === name.trim().toLowerCase()) : undefined

/**
 * A suggested group joins the user's group of that name, or is made at the end of the list. Its id comes from its name
 * and the ids in use, so that the pure reducer can make it.
 */
function withSuggestedGroups(groups: UserGroup[], fresh: readonly Instance[]): UserGroup[] {
  let next = groups
  for (const { suggested } of fresh) {
    const name = suggested?.group?.trim()
    if (!name || groupNamed(next, name) || groupNameRefusal(next, name) !== null) continue
    let id = `suggested:${name.toLowerCase()}`
    for (let n = 2; next.some((group) => group.id === id); n++) id = `suggested:${name.toLowerCase()}:${n}`
    next = [...next, { id: id as GroupId, name, collapsed: false }]
  }
  return next
}

export const initialState = (saved: Saved): TabsState => ({
  saved,
  instances: [],
  selected: null,
  watched: {},
  seenAt: {},
  operations: {},
  remotes: {},
  errors: {},
})

/** The port of the project's local Ultimate, also when the tab shows an approved origin instead. */
export function portOf(state: TabsState, root: string): number | null {
  return state.instances.find((instance) => instance.root === root)?.port ?? null
}

export const localOrigin = (port: number) => `http://127.0.0.1:${port}`

export const approvedOf = (state: TabsState, root: string) => state.saved.tabs.find((tab) => tab.root === root)?.approvedOrigin ?? null

/** The one origin that Hub asks for a tab's status. An approved origin replaces a local Ultimate, so no lock can move the tab. */
function originOf(state: TabsState, root: string): string | null {
  const port = portOf(state, root)
  return approvedOf(state, root) ?? (port === null ? null : localOrigin(port))
}

/** The one origin that a tab's page may show now, or null when it may show none. */
export function pageOriginOf(state: TabsState, root: string): string | null {
  return approvedOf(state, root) !== null && !state.remotes[root]?.reached ? null : originOf(state, root)
}

export type StatusTarget = { root: string; port: number } | { root: string; approvedOrigin: string }

export function statusTargets(state: TabsState): StatusTarget[] {
  return [
    ...state.instances.filter(({ root }) => approvedOf(state, root) === null).map(({ root, port }) => ({ root, port })),
    ...state.saved.tabs.flatMap(({ root, approvedOrigin }) => (approvedOrigin === null ? [] : [{ root, approvedOrigin }])),
  ]
}

/**
 * The origin in this text if a user may approve it: HTTPS on a machine's full MagicDNS name, the only names that
 * `tailscale cert` gives a certificate for. Anything beyond the origin is refused, never dropped.
 */
export function tailnetOrigin(text: unknown): string | null {
  const url = typeof text === 'string' ? URL.parse(text.trim()) : null
  if (url?.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname)) return null
  return url.href === `${url.origin}/` ? url.origin : null
}

export type OriginRefusal = 'not-tailnet' | 'other-project'

/** One origin serves one project, so two tabs can never share one. */
export function originRefusal(tabs: readonly Pick<SavedTab, 'root' | 'approvedOrigin'>[], root: string, text: string): OriginRefusal | null {
  const origin = tailnetOrigin(text)
  if (origin === null) return 'not-tailnet'
  return tabs.some((tab) => tab.root !== root && tab.approvedOrigin === origin) ? 'other-project' : null
}

/** The conversation that a page shows, as Ultimate writes it in the address, or null for any other address or origin. */
export function conversationAt(url: string, origin: string): number | null {
  const address = URL.parse(url)
  const value = address?.origin === origin ? address.searchParams.get('conversation') : null
  const id = value !== null && /^\d+$/.test(value) ? Number(value) : 0
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The project that a link goes to, so that a link from one Ultimate to another opens its tab. */
export function rootAtUrl(state: TabsState, url: string): string | null {
  const address = URL.parse(url)
  if (address?.protocol === 'https:') return state.saved.tabs.find((tab) => tab.approvedOrigin === address.origin)?.root ?? null
  if (address?.protocol !== 'http:' || !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(address.hostname)) return null
  const port = Number(address.port || 80)
  return state.instances.find((instance) => instance.port === port && approvedOf(state, instance.root) === null)?.root ?? null
}

export const folderName = (root: string) => root.split('/').pop() ?? root

const labelOf = (tab: SavedTab) => tab.name ?? folderName(tab.root)

const ACTING: Record<LifecycleAction, RowLifecycle> = { pause: 'stopping', close: 'closing', play: 'starting' }

export function rowLifecycle(running: boolean, record: Lifecycle | null, operation: Operation | undefined): RowLifecycle {
  // A start asks nothing, so it shows from the click. A stop shows only after its question.
  if (operation?.phase === 'acting' || operation?.action === 'play') return ACTING[operation.action]
  if (running) return 'running'
  return record?.kind === 'paused' ? 'paused' : 'stopped'
}

const lifecycleOf = (state: TabsState, tab: SavedTab): RowLifecycle =>
  tab.approvedOrigin !== null
    ? state.remotes[tab.root]?.reached
      ? 'running'
      : 'unreached'
    : rowLifecycle(portOf(state, tab.root) !== null, tab.lifecycle, state.operations[tab.root])

function statusOf(watched: LastStatus | undefined): StatusKind {
  if (!watched) return 'unknown'
  if (watched.questions > 0) return 'needs-you'
  if (watched.failures > 0) return 'failed'
  if (watched.busy > 0) return 'working'
  return watched.done ? 'done' : 'idle'
}

const isShown = (state: TabsState, tab: SavedTab) =>
  tab.favorite ||
  tab.approvedOrigin !== null ||
  tab.groupId !== null ||
  tab.name !== null ||
  tab.lifecycle !== null ||
  tab.root in state.operations ||
  tab.root === state.selected ||
  portOf(state, tab.root) !== null

export function sidebarOf(state: TabsState): Sidebar {
  const rowsIn = (groupId: GroupId | null) =>
    state.saved.tabs
      .filter((tab) => tab.groupId === groupId && isShown(state, tab))
      .map((tab) => {
        const lifecycle = lifecycleOf(state, tab)
        return {
          root: tab.root,
          label: labelOf(tab),
          port: tab.approvedOrigin === null ? portOf(state, tab.root) : null,
          approvedOrigin: tab.approvedOrigin,
          selected: tab.root === state.selected,
          lifecycle,
          status: lifecycle === 'running' ? statusOf(state.watched[tab.root]) : null,
          error: state.errors[tab.root] ?? null,
          favorite: tab.favorite,
        }
      })
  const urgentOf = (rows: Row[]) => STATUS_ORDER.find(({ kind }) => kind !== 'idle' && rows.some((row) => row.status === kind))?.kind ?? null
  const groups = state.saved.groups.map(({ id, name, collapsed }) => {
    const rows = rowsIn(id)
    return { id, name, collapsed, count: rows.length, hidesSelected: collapsed && rows.some((row) => row.selected), status: urgentOf(rows), rows }
  })
  const ungrouped = rowsIn(null)
  const rows = [...groups.flatMap((group) => group.rows), ...ungrouped]
  const favoriteRows = rows.filter((row) => row.favorite)
  const favorites = { collapsed: state.saved.favoritesCollapsed, status: urgentOf(favoriteRows), rows: favoriteRows }
  const status = STATUS_ORDER.map(({ kind, label }) => ({
    kind,
    label,
    rows: rows.filter((row) => row.status === kind),
  })).filter((section) => section.rows.length > 0)
  return { form: state.saved.sidebar, favorites, groups, ungrouped, status }
}

const visibleRows = ({ groups, ungrouped }: Sidebar) => [...groups.flatMap((group) => (group.collapsed ? [] : group.rows)), ...ungrouped]

export function mainOf(state: TabsState): MainArea {
  const tab = state.saved.tabs.find(({ root }) => root === state.selected)
  if (!tab) return { kind: 'empty' }
  const origin = pageOriginOf(state, tab.root)
  const lifecycle = lifecycleOf(state, tab)
  if (lifecycle === 'running' && origin !== null) return { kind: 'page', root: tab.root, origin }
  const error = (lifecycle === 'unreached' ? state.remotes[tab.root]?.error : state.errors[tab.root]) ?? null
  return { kind: 'message', root: tab.root, label: labelOf(tab), lifecycle: lifecycle === 'running' ? 'stopped' : lifecycle, error }
}

export function selectedRoot(state: TabsState): string | null {
  return state.saved.tabs.some(({ root }) => root === state.selected) ? state.selected : null
}

export function reduce(state: TabsState, command: Command, now: number): TabsState {
  const next = withDefaultSelection(transition(state, command, now))
  const seen = next.selected !== null && (command.type === 'select' || next.selected !== state.selected)
  return seen ? markSeen(next, next.selected!, now) : next
}

/** The user has seen this tab, so what it reported until now no longer needs them. */
function markSeen(state: TabsState, root: string, now: number): TabsState {
  const watched = state.watched[root]
  return {
    ...state,
    seenAt: { ...state.seenAt, [root]: now },
    watched: watched ? { ...state.watched, [root]: { ...watched, failures: 0, done: false } } : state.watched,
  }
}

function withReached({ remotes }: TabsState, root: string, now: number): TabsState['remotes'] {
  const failedAt = remotes[root]?.pageFailedAt ?? null
  if (failedAt !== null && now - failedAt < PAGE_RETRY_MS) return remotes
  return { ...remotes, [root]: { reached: true, error: null, pageFailedAt: null } }
}

function withStatus(state: TabsState, { root, origin, since, status }: Extract<Command, { type: 'status' }>, now: number): TabsState {
  // A slow answer can come from a port that the project has left, or from an origin that is no longer approved.
  if (originOf(state, root) !== origin) return state
  const before = state.watched[root]
  // An answer that was asked before the user last selected the tab counts failures that the user has seen.
  const failures = (since ?? 0) < (state.seenAt[root] ?? 0) ? (before?.failures ?? 0) : status.failures
  const finished = before !== undefined && before.busy > 0 && status.busy === 0 && root !== state.selected
  const remotes = approvedOf(state, root) === null ? state.remotes : withReached(state, root, now)
  return { ...state, remotes, watched: { ...state.watched, [root]: { ...status, failures, done: finished || before?.done === true, answeredAt: now } } }
}

function transition(state: TabsState, command: Command, now: number): TabsState {
  const { groups, tabs } = state.saved
  const withTabs = (next: SavedTab[]) => ({ ...state, saved: { ...state.saved, tabs: next } })
  const withGroups = (next: UserGroup[]) => ({ ...state, saved: { ...state.saved, groups: next } })
  const groupExists = (id: GroupId) => groups.some((group) => group.id === id)
  switch (command.type) {
    case 'scan': {
      const fresh = command.instances.filter(({ root }) => !tabs.some((tab) => tab.root === root))
      const suggestedGroups = withSuggestedGroups(groups, fresh)
      const added = fresh.map(({ root, suggested }) => ({
        root,
        name: suggested?.name ?? null,
        groupId: groupNamed(suggestedGroups, suggested?.group)?.id ?? null,
        lifecycle: null,
        favorite: false,
        approvedOrigin: null,
      }))
      const kept = command.fresh ? recovered(state, new Set(command.instances.map(({ root }) => root))) : tabs
      const next = { ...state, saved: { ...state.saved, groups: suggestedGroups, tabs: [...kept, ...added] }, instances: command.instances }
      // A status belongs to one process. A stopped tab has none, and a new port is a new process.
      const watched = Object.fromEntries(
        Object.entries(state.watched).filter(([root, status]) => {
          const origin = originOf(next, root)
          return origin !== null && origin === originOf(state, root) && isFresh(status, now)
        }),
      )
      return { ...next, watched }
    }
    case 'select':
      // A native menu can answer after its tab has left the list.
      return tabs.some((tab) => tab.root === command.root) ? selected(state, command.root) : state
    case 'add': {
      const { root, launcher } = command
      const tab = tabs.find((candidate) => candidate.root === root)
      // A stopped project gets the record that Play starts from. A running or busy one keeps what it has.
      const startable = launcher !== null && tab?.lifecycle == null && tab?.approvedOrigin == null && portOf(state, root) === null && !(root in state.operations)
      const lifecycle: Lifecycle | null = startable ? { kind: 'paused', launcher } : (tab?.lifecycle ?? null)
      const next = tab
        ? tabs.map((candidate) => (candidate.root === root ? { ...candidate, lifecycle } : candidate))
        : [...tabs, { root, name: null, groupId: null, lifecycle, favorite: false, approvedOrigin: null }]
      return selected(withTabs(next), root)
    }
    case 'rename': {
      const name = command.name.trim() || null
      return withTabs(tabs.map((tab) => (tab.root === command.root ? { ...tab, name } : tab)))
    }
    case 'favorite':
      return withTabs(tabs.map((tab) => (tab.root === command.root ? { ...tab, favorite: command.favorite } : tab)))
    case 'collapse-favorites':
      return { ...state, saved: { ...state.saved, favoritesCollapsed: command.collapsed } }
    case 'move': {
      const moved = tabs.find(({ root }) => root === command.root)
      if (!moved || command.root === command.target) return state
      const rest = tabs.filter(({ root }) => root !== command.root)
      const at = rest.findIndex(({ root }) => root === command.target)
      if (at === -1) return state
      return withTabs(rest.toSpliced(command.place === 'before' ? at : at + 1, 0, { ...moved, groupId: rest[at].groupId }))
    }
    case 'move-to-group': {
      const { root, groupId } = command
      const at = tabs.findIndex((tab) => tab.root === root)
      if (at === -1 || (groupId !== null && !groupExists(groupId))) return state
      // The end of the array is the end of every group.
      if (tabs[at].groupId === groupId && !tabs.slice(at + 1).some((tab) => tab.groupId === groupId)) return state
      return withTabs([...tabs.toSpliced(at, 1), { ...tabs[at], groupId }])
    }
    case 'approve-origin':
      return withApproval(state, command)
    case 'remote-refused':
      if (approvedOf(state, command.root) !== command.origin) return state
      return { ...state, remotes: withReached(state, command.root, now) }
    case 'remote-failed': {
      const { root, origin, error, page } = command
      // A page that has loaded connects again on its own, so a failed status call does not close it.
      if (approvedOf(state, root) !== origin || (state.remotes[root]?.reached && !page)) return state
      const pageFailedAt = page ? now : (state.remotes[root]?.pageFailedAt ?? null)
      return { ...state, remotes: { ...state.remotes, [root]: { reached: false, error, pageFailedAt } } }
    }
    case 'remove':
      // A local Ultimate behind an approved origin returns as a new tab at the next scan.
      if ((approvedOf(state, command.root) === null && portOf(state, command.root) !== null) || command.root in state.operations) return state
      return {
        ...withTabs(tabs.filter(({ root }) => root !== command.root)),
        selected: state.selected === command.root ? null : state.selected,
      }
    case 'create-group':
      if (groupExists(command.id) || groupNameRefusal(groups, command.name) !== null) return state
      return withGroups([...groups, { id: command.id, name: command.name.trim(), collapsed: false }])
    case 'rename-group':
      if (!groupExists(command.id) || groupNameRefusal(groups, command.name, command.id) !== null) return state
      return withGroups(groups.map((group) => (group.id === command.id ? { ...group, name: command.name.trim() } : group)))
    case 'move-group': {
      const moved = groups.find((group) => group.id === command.id)
      const rest = groups.filter((group) => group.id !== command.id)
      const at = rest.findIndex((group) => group.id === command.target)
      if (!moved || at === -1) return state
      return withGroups(rest.toSpliced(command.place === 'before' ? at : at + 1, 0, moved))
    }
    case 'collapse-group':
      return withGroups(groups.map((group) => (group.id === command.id ? { ...group, collapsed: command.collapsed } : group)))
    case 'remove-group': {
      if (!groupExists(command.id)) return state
      const leaving = tabs.filter((tab) => tab.groupId === command.id).map((tab) => ({ ...tab, groupId: null }))
      return {
        ...state,
        saved: {
          ...state.saved,
          groups: groups.filter((group) => group.id !== command.id),
          tabs: [...tabs.filter((tab) => tab.groupId !== command.id), ...leaving],
        },
      }
    }
    case 'cycle': {
      const rows = visibleRows(sidebarOf(state))
      if (rows.length === 0) return state
      const at = rows.findIndex(({ selected }) => selected)
      // A selected tab in a collapsed group has no place among the visible rows.
      const next = at === -1 ? (command.by === 1 ? 0 : rows.length - 1) : (at + command.by + rows.length) % rows.length
      return { ...state, selected: rows[next].root }
    }
    case 'status':
      return withStatus(state, command, now)
    case 'zoom':
      return { ...state, saved: { ...state.saved, zoom: zoomed(state.saved.zoom, command.step) } }
    case 'toggle-sidebar':
      return { ...state, saved: { ...state.saved, sidebar: state.saved.sidebar === 'rail' ? 'full' : 'rail' } }
    case 'lifecycle':
      return withOperation(state, command)
    default:
      return withResult(state, command)
  }
}

/** What Hub knew of the tab belonged to the Ultimate it showed before, so nothing of it stays. */
function withApproval(state: TabsState, { root, origin }: Extract<Command, { type: 'approve-origin' }>): TabsState {
  const { tabs } = state.saved
  if (root in state.operations || (origin !== null && originRefusal(tabs, root, origin) !== null)) return state
  const approvedOrigin = tailnetOrigin(origin)
  if (!tabs.some((tab) => tab.root === root) || approvedOf(state, root) === approvedOrigin) return state
  const { [root]: _status, ...watched } = state.watched
  const { [root]: _remote, ...remotes } = state.remotes
  const { [root]: _error, ...errors } = state.errors
  return { ...state, saved: { ...state.saved, tabs: tabs.map((tab) => (tab.root === root ? { ...tab, approvedOrigin } : tab)) }, watched, remotes, errors }
}

/** Selecting a tab reveals its top row. Scans and the first selection do not select, so they never expand a group. */
function selected(state: TabsState, root: string): TabsState {
  const groupId = state.saved.tabs.find((tab) => tab.root === root)?.groupId
  const groups = state.saved.groups.map((group) => (group.id === groupId && group.collapsed ? { ...group, collapsed: false } : group))
  return { ...state, saved: { ...state.saved, groups }, selected: root }
}

/**
 * Saved records are evidence, not instructions, and a running instance wins. A tab with an operation is left to that
 * operation, so this never races it.
 */
function recovered(state: TabsState, running: ReadonlySet<string>): SavedTab[] {
  return state.saved.tabs.flatMap((tab) => {
    if (tab.lifecycle === null || tab.root in state.operations) return [tab]
    if (running.has(tab.root)) return [{ ...tab, lifecycle: null }]
    return tab.lifecycle.kind === 'closing' ? [] : [tab]
  })
}

function withOperation(state: TabsState, { root, id, action }: Extract<Command, { type: 'lifecycle' }>): TabsState {
  const tab = state.saved.tabs.find((candidate) => candidate.root === root)
  // Hub never controls the process behind an approved origin, and must not stop a local Ultimate that the tab does not show.
  if (!tab || tab.approvedOrigin !== null || root in state.operations) return state
  const now = lifecycleOf(state, tab)
  if (action === 'play' ? now !== 'paused' : now !== 'running') return state
  const { [root]: _cleared, ...errors } = state.errors
  return { ...state, operations: { ...state.operations, [root]: { id, action, phase: 'checking', late: false } }, errors }
}

function withResult(state: TabsState, command: LifecycleResult): TabsState {
  const { root } = command
  const operation = state.operations[root]
  if (operation?.id !== command.id) return state
  const { [root]: _ended, ...operations } = state.operations
  const ended = { ...state, operations }
  const withRecord = (next: TabsState, lifecycle: Lifecycle | null): TabsState => ({
    ...next,
    saved: { ...next.saved, tabs: next.saved.tabs.map((tab) => (tab.root === root ? { ...tab, lifecycle } : tab)) },
  })
  const withError = (next: TabsState, error: string | null): TabsState =>
    error === null ? next : { ...next, errors: { ...next.errors, [root]: error } }
  switch (command.type) {
    case 'lifecycle-confirmed': {
      if (operation.phase !== 'checking') return state
      const acting = { ...state, operations: { ...state.operations, [root]: { ...operation, phase: 'acting' as const } } }
      if (operation.action === 'play') return acting
      if (operation.action === 'close') return withRecord(acting, { kind: 'closing' })
      return command.launcher ? withRecord(acting, { kind: 'paused', launcher: command.launcher }) : state
    }
    case 'lifecycle-late':
      return withError({ ...state, operations: { ...state.operations, [root]: { ...operation, late: true } } }, command.error)
    case 'lifecycle-started':
      return withRecord(ended, null)
    case 'lifecycle-failed': {
      // With no signal sent, the record that the confirmation saved must not pause or close the row. A failed start keeps it.
      const unsent = command.before && operation.action !== 'play' && operation.phase === 'acting'
      return withError(unsent ? withRecord(ended, null) : ended, command.error)
    }
    case 'lifecycle-stopped': {
      if (command.replaced) return withError(withRecord(ended, null), operation.action === 'close' ? INSTANCE_CHANGED : null)
      if (operation.action !== 'close') return ended
      return {
        ...ended,
        saved: { ...state.saved, tabs: state.saved.tabs.filter((tab) => tab.root !== root) },
        selected: state.selected === root ? neighbourOf(state, root) : state.selected,
      }
    }
  }
}

/** The next visible row, then the previous one. */
function neighbourOf(state: TabsState, root: string): string | null {
  const rows = visibleRows(sidebarOf(state))
  const at = rows.findIndex((row) => row.root === root)
  if (at === -1) return null
  return (rows[at + 1] ?? rows[at - 1])?.root ?? null
}

export type SearchField = 'name' | 'group' | 'path'

/** A matched part of a field's text, from `start` up to but not including `end`. */
export type Span = { start: number; end: number }

export type SearchResult = {
  root: string // Also the text of the path field.
  name: string
  group: string // The user group name, or UNGROUPED.
  marks: Record<SearchField, Span[]>
}

function spansOf(text: string, terms: readonly string[]): Span[] {
  const lower = text.toLowerCase()
  const found: Span[] = []
  for (const term of terms)
    for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + 1)) found.push({ start: at, end: at + term.length })
  const merged: Span[] = []
  for (const span of found.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1)
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else merged.push({ ...span })
  }
  return merged
}

/** The live tabs that match every term of the query, in rank order, then in sidebar order. Collapse changes nothing. */
export function searchOf({ groups, ungrouped }: Sidebar, query: string): SearchResult[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const phrase = terms.join(' ')
  const live = [...groups.flatMap(({ name, rows }) => rows.map((row) => ({ row, group: name }))), ...ungrouped.map((row) => ({ row, group: UNGROUPED }))]
  const ranked = live.flatMap(({ row, group }) => {
    if (row.lifecycle !== 'running') return []
    const texts = [row.label, group, row.root].map((text) => text.toLowerCase())
    if (!terms.every((term) => texts.some((text) => text.includes(term)))) return []
    const name = texts[0]
    const rank = phrase !== '' && name === phrase ? 0 : phrase !== '' && name.startsWith(phrase) ? 1 : 2
    const marks = { name: spansOf(row.label, terms), group: spansOf(group, terms), path: spansOf(row.root, terms) }
    return [{ rank, result: { root: row.root, name: row.label, group, marks } }]
  })
  return ranked.toSorted((a, b) => a.rank - b.rank).map(({ result }) => result)
}

/** The active result after the results change: the same root, else the result now at its old place, else the last. */
export function activeAfter(before: readonly SearchResult[], after: readonly SearchResult[], active: string | null): string | null {
  if (after.length === 0) return null
  if (after.some(({ root }) => root === active)) return active
  const at = Math.max(0, before.findIndex(({ root }) => root === active))
  return after[Math.min(at, after.length - 1)].root
}

function withDefaultSelection(state: TabsState): TabsState {
  if (state.selected !== null) return state
  const sidebar = sidebarOf(state)
  const isLive = (row: Row) => row.port !== null || (row.approvedOrigin !== null && row.lifecycle === 'running')
  const visibleLive = visibleRows(sidebar).find(isLive)
  const collapsedLive = sidebar.groups.flatMap(({ rows }) => rows).find(isLive)
  const live = visibleLive ?? collapsedLive
  return live ? { ...state, selected: live.root } : state
}
