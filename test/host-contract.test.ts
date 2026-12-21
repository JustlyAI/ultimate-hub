import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathOf, statusKind, type PageSession, type RemoteStatus, type Snapshot } from '../src/host/contract.ts'
import type { StatusKind } from '../src/shared/tabs.ts'

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`fixtures/host-v1/${name}.json`, import.meta.url), 'utf8'))

test('status kind matches every shared case', () => {
  const { now, cases } = fixture<{ now: number; cases: { name: string; status: RemoteStatus | null; seenAt: number; kind: StatusKind }[] }>('status-kind')
  for (const { name, status, seenAt, kind } of cases) assert.equal(statusKind(status, seenAt, now), kind, name)
})

test('a page session path is the path of its target', () => {
  const session = fixture<PageSession>('page-session')
  const { target } = fixture<{ target: Parameters<typeof pathOf>[0] }>('page-request')
  assert.equal(pathOf(target), session.path)
  assert.equal(pathOf({ kind: 'project' }), '/')
  assert.equal(pathOf({ kind: 'conversation', conversationId: 7 }), '/?conversation=7')
})

test('the snapshot fixture gives no path, port of Ultimate, or process data', () => {
  const text = JSON.stringify(fixture<Snapshot>('snapshot'))
  for (const word of ['root', 'port', 'pid', 'token', '/Users/']) assert.ok(!text.includes(word), word)
})
