// The wire types of docs/host-v1.md. The fixtures in test/fixtures/host-v1 are examples of them.

import type { StatusKind } from '../shared/tabs.ts'

export const PROTOCOL = 1
export const STATUS_MAX_AGE_MS = 60000

export type Capability = 'inventory' | 'page' | 'alerts'

export type ErrorCode =
  | 'invalid'
  | 'unauthenticated'
  | 'denied'
  | 'not_found'
  | 'stale'
  | 'conflict'
  | 'expired'
  | 'unsupported'
  | 'unreachable'
  | 'uncertain'

export const ERROR_STATUS: Record<ErrorCode, number> = {
  invalid: 400,
  unauthenticated: 401,
  denied: 403,
  not_found: 404,
  stale: 409,
  conflict: 409,
  expired: 410,
  unsupported: 501,
  unreachable: 502,
  uncertain: 504,
}

export type ErrorBody = { error: { code: ErrorCode; message: string } }

export type PairRequest = { code: string; deviceName: string; sessionKey: string; alertsKey: string }
export type PairAccepted = { pairingId: string; hostId: string; hostName: string; expiresAt: number }
export type PairState =
  | { state: 'pending' }
  | { state: 'approved'; deviceId: string; capabilities: Capability[] }
  | { state: 'denied' }
  | { state: 'expired' }

export type SessionPurpose = 'session' | 'alerts'
export type Challenge = { nonce: string; expiresAt: number }
export type SessionRequest = { deviceId: string; purpose: SessionPurpose; nonce: string; signature: string }
export type Session = { token: string; purpose: SessionPurpose; expiresAt: number }

/** The bytes that a device signs to open a session. */
export const signedText = (purpose: SessionPurpose, hostId: string, deviceId: string, nonce: string) =>
  ['uh-host-v1', purpose, hostId, deviceId, nonce].join('\n')

export type RemoteStatus = {
  questions: number
  busy: number
  failures: number
  lastFailureAt: number | null
  lastFinishedAt: number | null
  observedAt: number
}

export type QuestionRef = { questionId: number; conversationId: number; at: number }

export type Project = {
  projectId: string
  name: string
  folder: string
  group: string | null
  generation: string | null
  runtime: 'running' | 'stopped'
  page: boolean
  status: RemoteStatus | null
  questions: QuestionRef[]
}

export type Snapshot = {
  protocol: typeof PROTOCOL
  hostId: string
  hostName: string
  boot: string
  revision: number
  fresh: boolean
  observedAt: number
  projects: Project[]
}

export type Questions = {
  hostId: string
  revision: number
  projects: { projectId: string; available: boolean; questions: QuestionRef[] }[]
}

export type PageTarget =
  | { kind: 'project' }
  | { kind: 'conversation'; conversationId: number }
  | { kind: 'question'; conversationId: number; questionId: number }

export type PageRequest = { generation: string; target: PageTarget }
export type PageSession = {
  origin: string
  path: string
  generation: string
  cookie: { name: string; value: string; expiresAt: number }
}

export type AlertType = 'question' | 'failure'
export type Alert = { id: string; type: AlertType; at: number }
export type AlertTarget = { id: string; type: AlertType; projectId: string; generation: string; target: PageTarget }

/** The path of a page target in Ultimate. The Host makes it, so a client never supplies a URL. */
export function pathOf(target: PageTarget): string {
  switch (target.kind) {
    case 'project':
      return '/'
    case 'conversation':
      return `/?conversation=${target.conversationId}`
    case 'question':
      return `/?conversation=${target.conversationId}&message=${target.questionId}`
  }
}

/** The client's rule for a row. `seenAt` is when this client last showed the project. */
export function statusKind(status: RemoteStatus | null, seenAt: number, now: number): StatusKind {
  if (!status || now - status.observedAt > STATUS_MAX_AGE_MS) return 'unknown'
  if (status.questions > 0) return 'needs-you'
  if (status.lastFailureAt !== null && status.lastFailureAt > seenAt) return 'failed'
  if (status.busy > 0) return 'working'
  if (status.lastFinishedAt !== null && status.lastFinishedAt > seenAt) return 'done'
  return 'idle'
}
