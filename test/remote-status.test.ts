import assert from 'node:assert/strict'
import dns from 'node:dns'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import tls from 'node:tls'
import { createStatusPoller, readRemoteStatus } from '../src/main/ultimate.ts'
import type { Command } from '../src/shared/tabs.ts'
import { startRemotes } from './support/remote.ts'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'remote-status-')))
process.env.HOME = folder
const remotes = await startRemotes(folder, { good: 'trusted', other: 'trusted', bad: 'untrusted', misnamed: 'misnamed' })
tls.setDefaultCACertificates([readFileSync(remotes.ca, 'utf8')])
const lookup = dns.lookup
dns.lookup = ((_name: string, ...rest: unknown[]) => (lookup as (...args: unknown[]) => void)('127.0.0.1', ...rest)) as typeof dns.lookup
after(() => {
  remotes.close()
  rmSync(folder, { recursive: true, force: true })
})

const [good, other, bad] = ['good', 'other', 'bad'].map(remotes.at)

test('an approved origin gives its status, and the call carries its own Origin and no token', async () => {
  good.status = { code: 200, body: { result: { waiting: 2, busy: 1 } } }
  assert.deepEqual(await readRemoteStatus(good.origin, 7), { questions: 2, failures: 0, busy: 1 })
  const { method, headers } = good.seen.at(-1)!
  assert.equal(method, 'POST')
  assert.equal(headers.origin, good.origin)
  assert.deepEqual(Object.keys(headers).sort(), ['connection', 'content-length', 'content-type', 'host', 'origin'])
})

test('a status call follows no redirect', async () => {
  good.status = { code: 307, location: `${other.origin}/api/extensions/status/actions/status`, body: {} }
  await assert.rejects(readRemoteStatus(good.origin), /answered 307/)
  assert.equal(other.seen.length, 0)
})

test('a certificate that does not verify, or is for another name, gets no request, whatever the environment says', async () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  try {
    await assert.rejects(readRemoteStatus(bad.origin), /self-signed certificate/)
  } finally {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
  }
  assert.equal(bad.seen.length, 0)
  const misnamed = remotes.at('misnamed')
  await assert.rejects(readRemoteStatus(misnamed.origin), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  assert.equal(misnamed.seen.length, 0)
})

const logged: string[] = []
const ask = (origin: string) =>
  new Promise<Command>((done) => createStatusPoller((line) => logged.push(line), done)([{ root: '/p/alpha', approvedOrigin: origin }], () => undefined))

test("a failure shows Hub's own words, never text of the origin, from its answer or its certificate", async () => {
  const errorOf = async (origin: string) => {
    const command = await ask(origin)
    assert.equal(command.type, 'remote-failed')
    return (command as Extract<Command, { type: 'remote-failed' }>).error
  }
  good.status = { code: 200, body: {}, raw: '<h1>text of the origin</h1>' }
  assert.equal(await errorOf(good.origin), `${good.origin} gave no valid status`)
  const { origin } = remotes.at('misnamed')
  assert.equal(await errorOf(origin), `${origin} did not answer (ERR_TLS_CERT_ALTNAME_INVALID)`)
  assert.equal(await errorOf(bad.origin), `${bad.origin} did not answer (DEPTH_ZERO_SELF_SIGNED_CERT)`)
  assert.ok(logged.length >= 3 && !/text.of.the.origin/.test(logged.join()), logged.join())
})

test('the poll tells an answer, a refusal by the receiver, and a failure apart', async () => {
  good.status = { code: 200, body: { result: { busy: 1 } } }
  assert.deepEqual(await ask(good.origin), { type: 'status', root: '/p/alpha', origin: good.origin, since: undefined, status: { questions: 0, failures: 0, busy: 1 } })
  good.status = { code: 403, body: {} }
  assert.deepEqual(await ask(good.origin), { type: 'remote-refused', root: '/p/alpha', origin: good.origin })
  good.status = { code: 500, body: {} }
  const failed = await ask(good.origin)
  assert.ok(failed.type === 'remote-failed' && !failed.page && /answered 500/.test(failed.error))
})
