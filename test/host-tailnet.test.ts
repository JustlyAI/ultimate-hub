import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createTailnet, isTailnetAddress } from '../src/host/tailnet.ts'

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'host-tailnet-test-')))
after(() => rmSync(temp, { recursive: true, force: true }))

/** A fake `tailscale` that answers from the files of its folder, as the real CLI answers with JSON. */
function fakeCli(name: string, answers: { status?: object; whois?: object | null; backend?: string }) {
  const folder = join(temp, name)
  const write = (file: string, value: unknown) => writeFileSync(join(temp, `${name}.${file}`), JSON.stringify(value))
  write('status', answers.status ?? {})
  if (answers.whois) write('whois', answers.whois)
  const cli = join(temp, `${name}.sh`)
  writeFileSync(
    cli,
    `#!/bin/sh
case "$1" in
  status) cat "${temp}/${name}.status" ;;
  whois) [ -f "${temp}/${name}.whois" ] || { echo "peer not found" >&2; exit 1; }; cat "${temp}/${name}.whois" ;;
  cert) printf 'CERT %s' "$6" > "$3"; printf 'KEY %s' "$6" > "$5" ;;
esac
`,
    { mode: 0o755 },
  )
  return createTailnet(cli, folder)
}

const SELF = { BackendState: 'Running', Self: { DNSName: 'mac-a.tail1234.ts.net.', HostName: 'Mac A', TailscaleIPs: ['100.101.102.103', 'fd7a:115c:a1e0::1234', '192.168.1.20'] } }

test('self is the MagicDNS name and the tailnet addresses only', async () => {
  assert.deepEqual(await fakeCli('self', { status: SELF }).self(), { dns: 'mac-a.tail1234.ts.net', name: 'mac-a', addresses: ['100.101.102.103', 'fd7a:115c:a1e0::1234'] })
  await assert.rejects(fakeCli('stopped', { status: { ...SELF, BackendState: 'Stopped' } }).self(), /not running/)
  await assert.rejects(fakeCli('lan', { status: { ...SELF, Self: { ...SELF.Self, TailscaleIPs: ['192.168.1.20'] } } }).self(), /no tailnet address/)
})

test('whois names the stable node and its user, and an unknown address throws', async () => {
  const whois = { Node: { ID: 7, StableID: 'nXYZ123CNTRL', Name: 'pixel-fold.tail1234.ts.net.', ComputedName: 'pixel-fold' }, UserProfile: { LoginName: 'owner@example.com' } }
  assert.deepEqual(await fakeCli('known', { status: SELF, whois }).whois('100.64.0.9'), { node: 'nXYZ123CNTRL', name: 'pixel-fold', user: 'owner@example.com' })
  await assert.rejects(fakeCli('unknown', { status: SELF }).whois('100.64.0.10'))
  await assert.rejects(fakeCli('nameless', { status: SELF, whois: { Node: {}, UserProfile: {} } }).whois('100.64.0.11'))
})

test('the certificate is written to the owner-only folder and read back', async () => {
  const tailnet = fakeCli('cert', { status: SELF })
  assert.deepEqual(await tailnet.cert('mac-a.tail1234.ts.net'), { cert: 'CERT mac-a.tail1234.ts.net', key: 'KEY mac-a.tail1234.ts.net' })
  assert.equal(statSync(join(temp, 'cert')).mode & 0o777, 0o700)
  assert.equal(readFileSync(join(temp, 'cert', 'mac-a.tail1234.ts.net.crt'), 'utf8'), 'CERT mac-a.tail1234.ts.net')
})

test('only the tailnet ranges count as tailnet addresses', () => {
  for (const address of ['100.64.0.1', '100.127.255.254', 'fd7a:115c:a1e0::1']) assert.ok(isTailnetAddress(address), address)
  for (const address of ['100.63.255.255', '100.128.0.1', '192.168.1.20', '127.0.0.1', '::1', 'fd7a:115c:a1e1::1', 'localhost']) assert.ok(!isTailnetAddress(address), address)
})
