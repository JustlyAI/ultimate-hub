import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { parseSandboxLock } from '../src/main/ultimate.ts'
import { projectHome, startOf, tempDir, until } from './support/fixtures.ts'

const LAUNCHER = join(import.meta.dirname, '../bin/remote-ultimate')
const home = tempDir('remote-home')
const project = join(tempDir('remote-projects'), 'website')
mkdirSync(project)
const lockFile = `${projectHome(home, project)}.sandbox.lock`

// A fake ssh records its arguments and its pid, then holds the link until a signal ends it.
const bin = tempDir('remote-bin')
const calls = join(bin, 'calls')
writeFileSync(join(bin, 'ssh'), `#!/bin/sh\necho "$$ $*" >>"${calls}"\nexec sleep 600\n`)
chmodSync(join(bin, 'ssh'), 0o755)
const links = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []).map((line) => ({ pid: Number(line.split(' ')[0]), args: line.slice(line.indexOf(' ') + 1) }))
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const launchers: ChildProcess[] = []
const launch = () => {
  const child = spawn(LAUNCHER, ['box', '4799', project], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' })
  launchers.push(child)
  return child
}
after(() => {
  for (const child of launchers) child.kill('SIGKILL')
  for (const { pid } of links()) if (runs(pid)) process.kill(pid, 'SIGKILL')
})

test('the launcher keeps a sandbox lock and one SSH forward of the same port, and removes both on SIGTERM', async () => {
  const launcher = launch()
  const lock = parseSandboxLock(await until('the lock', () => (existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : null)))
  assert.deepEqual(lock, { pid: launcher.pid, start: startOf(launcher.pid!).split(/\s+/).join(' '), port: 4799, project, restart: [LAUNCHER, 'box', '4799', project], forwarder: null })

  const [first] = await until('the first link', () => (links().length === 1 ? links() : null))
  assert.match(first.args, / -L 127\.0\.0\.1:4799:127\.0\.0\.1:4799 -- box$/)

  process.kill(first.pid)
  const [, second] = await until('a new link after the first one drops', () => (links().length === 2 ? links() : null))

  const twin = launch()
  assert.deepEqual(await once(twin, 'exit'), [0, null], 'a second launcher of the project stops')
  assert.equal(parseSandboxLock(readFileSync(lockFile, 'utf8')).pid, launcher.pid, 'and leaves the lock')
  assert.equal(links().length, 2, 'and opens no link')

  launcher.kill('SIGTERM')
  assert.deepEqual(await once(launcher, 'exit'), [0, null])
  assert.equal(existsSync(lockFile), false, 'the lock goes with the launcher')
  await until('the link to close', () => !runs(second.pid))
})
