import type { Alert, AlertTarget, QuestionRef } from './contract.ts'
import { keyedId } from './ids.ts'

export type AlertSource = { projectId: string; generation: string; questions: QuestionRef[]; lastFailureAt: number | null }
export type OpenAlert = AlertTarget & { at: number }

/**
 * The open alerts are a function of the inventory: each open question, and the newest failure of each process. An id is
 * the same on every connection and after a Host restart, and tells nothing about its project.
 */
export function alertsOf(sources: AlertSource[], key: Buffer): Map<string, OpenAlert> {
  const alerts = new Map<string, OpenAlert>()
  const add = (alert: Omit<OpenAlert, 'id'>, identity: string) => {
    const id = `a_${keyedId(key, identity)}`
    alerts.set(id, { id, ...alert })
  }
  for (const { projectId, generation, questions, lastFailureAt } of sources) {
    for (const { questionId, conversationId, at } of questions)
      add({ type: 'question', projectId, generation, target: { kind: 'question', conversationId, questionId }, at }, `question\n${projectId}\n${generation}\n${questionId}`)
    if (lastFailureAt !== null)
      add({ type: 'failure', projectId, generation, target: { kind: 'project' }, at: lastFailureAt }, `failure\n${projectId}\n${generation}\n${lastFailureAt}`)
  }
  return alerts
}

/** The events that take a client from the alerts it was sent to the current ones. */
export function alertEvents(sent: Map<string, OpenAlert>, current: Map<string, OpenAlert>): { event: 'alert' | 'resolved'; alert: Alert }[] {
  const wire = ({ id, type, at }: OpenAlert): Alert => ({ id, type, at })
  return [
    ...[...sent.values()].filter(({ id }) => !current.has(id)).map((alert) => ({ event: 'resolved' as const, alert: wire(alert) })),
    ...[...current.values()].filter(({ id }) => !sent.has(id)).map((alert) => ({ event: 'alert' as const, alert: wire(alert) })),
  ]
}
