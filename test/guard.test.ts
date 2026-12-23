import assert from 'node:assert/strict'
import { test } from 'node:test'
import { idleOf, lockedOf, type Reading, stopReason, watchInput } from './support/guard.ts'

const at = (idleMs: number, at: number, locked = false): Reading => ({ idleMs, at, locked })
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

test('ioreg output gives the idle time in milliseconds and the lock state', () => {
  assert.equal(idleOf('    | |     "HIDIdleTime" = 123884022666\n'), 123884)
  assert.throws(() => idleOf('nothing'), /no HIDIdleTime/)
  assert.equal(lockedOf('"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes,"kCGSSessionOnConsoleKey"=Yes})'), true)
  assert.equal(lockedOf('      "IOConsoleLocked" = Yes'), true)
  assert.equal(lockedOf('      "IOConsoleLocked" = No\n"kCGSSessionOnConsoleKey"=Yes'), false)
})

test('idle time that grows with the clock is no input, and any reset is', () => {
  assert.equal(stopReason(at(300_000, 0), at(301_000, 1000)), null)
  assert.equal(stopReason(at(300_000, 0), at(300_900, 1000)), null, 'reads can be some milliseconds apart')
  assert.equal(stopReason(at(300_000, 0), at(200, 1000)), 'the Mac is in use')
  assert.equal(stopReason(at(300, 0), at(900, 1000)), 'the Mac is in use', 'input soon after the last one')
  assert.equal(stopReason(at(300_000, 0), at(301_000, 1000, true)), 'the screen locked')
})

test('the watcher stops once, at the first input, and reads no more', async () => {
  const readings = [at(300_000, 0), at(301_000, 1000), at(302_000, 2000), at(50, 3000), at(1050, 4000)]
  const reasons: string[] = []
  let reads = 0
  const watch = watchInput((reason) => reasons.push(reason), async () => readings[reads++], 1)
  await watch.started
  await settle()
  assert.deepEqual(reasons, ['the Mac is in use'])
  assert.equal(reads, 4)
})

test('a locked screen at the start, or a reading that fails, stops the run', async () => {
  const locked: string[] = []
  await watchInput((reason) => locked.push(reason), async () => at(300_000, 0, true), 1).started
  assert.deepEqual(locked, ['the screen locked'])
  const failed: string[] = []
  await watchInput((reason) => failed.push(reason), async () => Promise.reject(new Error('ioreg timed out')), 1).started
  assert.deepEqual(failed, ['the input check failed (ioreg timed out)'])
})

test('a run that ends stops the watcher', async () => {
  let reads = 0
  const watch = watchInput(() => assert.fail('no stop'), async () => at(300_000 + reads * 1000, reads++ * 1000), 1)
  await watch.started
  watch.end()
  const after = reads
  await settle()
  assert.ok(reads <= after + 1)
})
