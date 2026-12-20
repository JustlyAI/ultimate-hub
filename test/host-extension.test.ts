import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import uhHost from '../src/host/extension/server.ts'
import { install } from '../src/host/install.ts'
import { GRANT_FILE } from '../src/host/proxy.ts'

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'host-extension-test-')))
after(() => rmSync(temp, { recursive: true, force: true }))

type Rule = { origin: string; verify(request: { headers: Record<string, string | string[] | undefined> }): { login: string } | undefined }

/** The part of Ultimate's extension host that the extension uses, with the rules it registered. */
function fakeUltimate(home: string) {
  const rules = new Set<Rule>()
  const closers: (() => Promise<void>)[] = []
  const host = {
    home,
    access: {
      allow(rule: Rule) {
        // Ultimate's createAccess refuses anything but a full HTTP origin.
        if (new URL(rule.origin).origin !== rule.origin) throw new Error('Access requires a full HTTP origin')
        rules.add(rule)
        return () => rules.delete(rule)
      },
    },
    onClose: (cleanup: () => Promise<void>) => closers.push(cleanup),
  }
  return { host, rules, close: () => Promise.all(closers.map((close) => close())) }
}

const admits = (rules: Set<Rule>, secret: string | undefined) => [...rules].some((rule) => rule.verify({ headers: { 'x-uh-host-grant': secret } })?.login)

async function until(what: string, read: () => boolean, timeout = 5000) {
  const started = performance.now()
  while (!read()) {
    if (performance.now() - started > timeout) assert.fail(`timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 25))
  }
}

function writeGrant(home: string, grant: object, mode = 0o600) {
  const temporary = join(home, `.grant-${Math.random()}`)
  writeFileSync(temporary, JSON.stringify(grant), { mode })
  chmodSync(temporary, mode)
  renameSync(temporary, join(home, GRANT_FILE))
}

const ORIGIN = 'https://host.test:4781'
const FIRST = `uhg_${'a'.repeat(32)}`
const SECOND = `uhg_${'b'.repeat(32)}`

test('the extension admits only the secret of the grant file, for its origin, and follows the file', async () => {
  const home = join(temp, 'project-home')
  mkdirSync(home)
  writeGrant(home, { origin: ORIGIN, secret: FIRST })
  const ultimate = fakeUltimate(home)
  assert.deepEqual(uhHost(ultimate.host), { name: 'uh-host' })
  assert.deepEqual([...ultimate.rules].map(({ origin }) => origin), [ORIGIN])
  assert.ok(admits(ultimate.rules, FIRST))
  assert.ok(!admits(ultimate.rules, SECOND))
  assert.ok(!admits(ultimate.rules, undefined))
  assert.ok(!admits(ultimate.rules, `${FIRST}x`))

  writeGrant(home, { origin: ORIGIN, secret: SECOND })
  await until('the new secret', () => admits(ultimate.rules, SECOND))
  assert.ok(!admits(ultimate.rules, FIRST))
  assert.equal(ultimate.rules.size, 1)

  rmSync(join(home, GRANT_FILE))
  await until('the rule to go', () => ultimate.rules.size === 0)

  writeGrant(home, { origin: ORIGIN, secret: FIRST })
  await until('the rule to return', () => ultimate.rules.size === 1)
  await ultimate.close()
  assert.equal(ultimate.rules.size, 0, 'closing the extension removes its rule')
})

test('the extension refuses a grant file that others can read, a short secret, and an origin that is not one', () => {
  const cases: [string, object, number][] = [
    ['readable by others', { origin: ORIGIN, secret: FIRST }, 0o644],
    ['short secret', { origin: ORIGIN, secret: 'short' }, 0o600],
    ['not an origin', { origin: `${ORIGIN}/path`, secret: FIRST }, 0o600],
  ]
  for (const [name, grant, mode] of cases) {
    const home = join(temp, name.replace(/ /g, '-'))
    mkdirSync(home)
    writeGrant(home, grant, mode)
    const ultimate = fakeUltimate(home)
    uhHost(ultimate.host)
    assert.equal(ultimate.rules.size, 0, name)
    void ultimate.close()
  }
})

test('install copies the extension and writes a user service for macOS and for Linux', () => {
  const bin = join(temp, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\n', { mode: 0o755 })
  const options = { state: join(temp, 'state'), node: '/opt/node/bin/node', entry: '/opt/hub/bin/uh-host.ts', path: `/nowhere:${bin}` }

  const mac = install({ ...options, home: join(temp, 'mac'), platform: 'darwin' })
  assert.equal(readFileSync(join(mac.extension, 'server.ts'), 'utf8'), readFileSync(new URL('../src/host/extension/server.ts', import.meta.url), 'utf8'))
  assert.ok(existsSync(join(mac.extension, 'README.md')))
  assert.equal(mac.extension, join(temp, 'mac', '.ultimate', 'extensions', 'uh-host'))
  const plist = readFileSync(mac.service, 'utf8')
  for (const part of ['<string>/opt/node/bin/node</string>', '<string>/opt/hub/bin/uh-host.ts</string>', '<string>serve</string>', `<string>${join(bin, 'tailscale')}</string>`])
    assert.ok(plist.includes(part), part)
  assert.match(mac.load, /^launchctl bootstrap gui\/\d+ '/)

  const linux = install({ ...options, home: join(temp, 'linux'), platform: 'linux' })
  const unit = readFileSync(linux.service, 'utf8')
  assert.equal(linux.service, join(temp, 'linux', '.config', 'systemd', 'user', 'uh-host.service'))
  assert.ok(unit.includes('ExecStart="/opt/node/bin/node" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "/opt/hub/bin/uh-host.ts" serve'))
  assert.ok(unit.includes(`Environment="UH_HOST_TAILSCALE=${join(bin, 'tailscale')}"`))

  assert.throws(() => install({ ...options, home: join(temp, 'none'), platform: 'linux', path: '/nowhere' }), /Tailscale/)
})
