import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { makeProject, projectHome, sleep, startOf, startScriptedModel, startStub, startUltimate, tempDir, until, writeSandboxLock } from '../support/fixtures.ts'
import { Hub } from '../support/hub.ts'
import { LOGIN, resolveRemotes, startRemotes, type Remote } from '../support/remote.ts'
import { EVIDENCE, type Check } from '../support/report.ts'
import { send, settled } from './real.ts'

const section = 'remote'
const NEXT_SCAN_MS = 3000
// The poll's interval, its timeout, one scan, and time to render.
const NEXT_STATUS_MS = 13000

const shownUrl = async (hub: Hub) => (await hub.shown()).visible[0]?.url
const urlIs = (hub: Hub, url: string, timeout = NEXT_SCAN_MS) => until(`the page at ${url}`, async () => (await shownUrl(hub)) === url, timeout)
const local = (port: number, conversation?: number) => `http://127.0.0.1:${port}/${conversation ? `?conversation=${conversation}` : ''}`

/** As Ultimate does when the user selects a conversation. */
const showConversation = async (hub: Hub, conversation: number | string) =>
  (await hub.shownPage()).evaluate((id) => history.pushState(null, '', `/?conversation=${id}`), conversation)

async function openApproval(hub: Hub, label: string, item: string) {
  await hub.planMenus([item])
  await hub.topRow(label).locator('.row-menu').click()
  await hub.shell().locator('#name-dialog[open]').waitFor({ timeout: 3000 })
}

async function approve(hub: Hub, label: string, origin: string) {
  await openApproval(hub, label, 'Use an HTTPS origin…')
  await hub.shell().locator('#name-input').fill(origin)
  await hub.shell().locator('#name-ok').click()
}

async function stopUsing(hub: Hub, label: string) {
  await hub.planMenus(['Stop using HTTPS origin'])
  await hub.topRow(label).locator('.row-menu').click()
  // The row can wait for a double-click to pass before it redraws, and its menu belongs to the row on screen.
  await until('the row of a local tab', async () => (await hub.topRow(label).locator('.port').count()) === 1, 3000)
}

const pageHits = (remote: Remote) => remote.seen.filter(({ method }) => method === 'GET').length

export async function runRemoteChecks(check: Check) {
  await conversationChecks(check)
  await originChecks(check)
  await realChecks(check)
}

async function conversationChecks(check: Check) {
  const home = tempDir('home')
  const projects = tempDir('projects')
  const [alpha, beta] = ['alpha', 'beta'].map((name) => join(projects, name))
  let a = await startStub(home, alpha)
  let b = await startStub(home, beta)
  const hub = await Hub.launch(home, tempDir('data'))
  try {
    await until('alpha', async () => (await hub.tab('alpha'))?.selected)
    await urlIs(hub, local(a.port))

    await check(section, 'a project on a new port opens the conversation that its page last showed', async () => {
      await showConversation(hub, 43)
      await sleep(2500)
      const old = a.port
      await a.stop()
      a = await startStub(home, alpha)
      await urlIs(hub, local(a.port, 43))
      return `${local(old, 43)} became ${await shownUrl(hub)}`
    })

    await check(section, 'a page that closed opens its last conversation again, on a new port too', async () => {
      await a.stop()
      await until('no page', async () => (await hub.shown()).pages === 0, NEXT_SCAN_MS)
      a = await startStub(home, alpha)
      await urlIs(hub, local(a.port, 43))
      const pid = await hub.evaluate(({ BaseWindow }) => {
        const views = BaseWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
        return views.find((view) => view.webContents.getURL().startsWith('http'))!.webContents.getOSProcessId()
      }, null)
      process.kill(pid, 'SIGKILL')
      await until('a page of another process', () =>
        hub.evaluate(({ BaseWindow }, pid) => {
          const views = BaseWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
          // A dead renderer has the pid 0.
          return views.some((view) => view.getVisible() && view.webContents.getURL().includes('conversation=43') && ![0, pid].includes(view.webContents.getOSProcessId()))
        }, pid), NEXT_SCAN_MS)
      return `after a stop and a start, and after its renderer ${pid} was killed, the page came back at ${await shownUrl(hub)}`
    })

    await check(section, 'a conversation id that is not valid, or that only an iframe shows, is not kept', async () => {
      const page = await hub.shownPage()
      await page.evaluate((src) => {
        const frame = document.createElement('iframe')
        frame.src = src
        document.body.append(frame)
      }, local(a.port, 77))
      await until('the iframe', () => page.frames().some((frame) => frame.url().includes('conversation=77')))
      await showConversation(hub, '9x')
      await sleep(2500)
      await a.stop()
      a = await startStub(home, alpha)
      await urlIs(hub, local(a.port, 43))
      return `with an iframe at conversation 77 and the page at conversation 9x, the new port opened 43, the last valid one`
    })

    await check(section, 'a project that takes the port of another gets none of its conversation, and gives it none', async () => {
      const port = a.port
      await b.stop()
      await a.stop()
      b = await startStub(home, beta, port)
      // The page of alpha at this address is now one that beta serves, until the next scan.
      await hub.shownPage().then((page) => page.evaluate(() => history.pushState(null, '', '/?conversation=88'))).catch(() => {})
      await until('beta on the port', async () => (await hub.tab('beta'))?.port === port, NEXT_SCAN_MS)
      await hub.select('beta')
      await urlIs(hub, local(port))
      a = await startStub(home, alpha)
      await until('alpha back', async () => (await hub.tab('alpha'))?.port === a.port, NEXT_SCAN_MS)
      await hub.select('alpha')
      await urlIs(hub, local(a.port, 43))
      return `beta on alpha's old port ${port} opened with no conversation. Alpha, on ${a.port}, opened 43 and not 88, which its page showed while beta owned the port.`
    })
  } finally {
    await hub.quit()
    await a.stop()
    await b.stop()
  }
}

async function originChecks(check: Check) {
  const home = tempDir('home')
  const projects = tempDir('projects')
  const userData = tempDir('data')
  const remotes = await startRemotes(tempDir('tls'), { 'mac-b': 'trusted', 'mac-c': 'trusted', 'mac-d': 'untrusted', 'mac-e': 'node-only' })
  const [b, c, d, e] = ['mac-b', 'mac-c', 'mac-d', 'mac-e'].map(remotes.at)
  b.status.body = { result: { waiting: 1, busy: 0, failures: [] } }
  let a = await startStub(home, join(projects, 'alpha'))
  const other = await startStub(home, join(projects, 'beta'))
  // A guarded local Ultimate: its token must stay on this machine.
  const token = 'ab'.repeat(32)
  writeFileSync(join(projectHome(home, a.root), 'uh.token'), token, { mode: 0o600 })
  const launch = async () => {
    const started = await Hub.launch(home, userData, remotes.env, remotes.args)
    await resolveRemotes(started)
    return started
  }
  let hub = await launch()
  const approvedOf = (root: string) => hub.savedTabs().find((tab) => tab.root === root)?.approvedOrigin
  try {
    await until('both tabs', async () => (await hub.topRows()).length === 2)
    await urlIs(hub, local(a.port))
    await hub.spyOnExternal()
    await hub.spyOnProcesses()

    await check(section, 'the approval dialog names the project, and refuses anything but a tailnet HTTPS origin', async () => {
      await openApproval(hub, 'alpha', 'Use an HTTPS origin…')
      const dialog = hub.shell().locator('#name-dialog')
      assert.ok((await dialog.innerText()).includes(a.root))
      const refused = [b.origin.replace('https', 'http'), 'https://example.com', `${b.origin}/path`, 'https://100.64.0.7:4747', '']
      for (const text of refused) {
        await hub.shell().locator('#name-input').fill(text)
        await hub.shell().locator('#name-ok').click()
        assert.ok(await hub.shell().locator('#name-refusal').isVisible(), text)
      }
      await hub.shell().locator('#name-input').fill(b.origin)
      await hub.screenshot(join(EVIDENCE, 'remote-1-approve.png'))
      await hub.shell().locator('#name-cancel').click()
      await sleep(1500)
      assert.equal(approvedOf(a.root), null)
      assert.equal(b.seen.length, 0)
      return `refused ${refused.map((text) => JSON.stringify(text)).join(', ')}. After Cancel, nothing was saved and ${b.origin} got no request. Screenshot remote-1-approve.png`
    })

    await check(section, 'no lock, label, page, link, or redirect gives a tab an origin', async () => {
      const lock = join(projectHome(home, a.root), 'ultimate.lock')
      const planted = { approvedOrigin: b.origin, origin: b.origin, url: b.origin }
      writeFileSync(lock, JSON.stringify({ ...JSON.parse(readFileSync(lock, 'utf8')), ...planted }))
      writeFileSync(`${projectHome(home, a.root)}.hub.json`, JSON.stringify({ name: 'x', ...planted }))
      const boxed = join(projects, 'boxed')
      mkdirSync(boxed, { recursive: true })
      const box = await startStub(tempDir('box'), boxed)
      writeSandboxLock(home, 'boxed', { pid: process.pid, start: startOf(process.pid), port: box.port, project: boxed, ...planted })
      await until('the sandbox tab', async () => (await hub.tab('boxed'))?.port === box.port, NEXT_SCAN_MS)
      const page = await hub.shownPage()
      await page.evaluate((to) => void setTimeout(() => (location.href = to)), b.origin)
      await page.evaluate((to) => void setTimeout(() => (location.href = `/redirect?to=${encodeURIComponent(to)}`)), `${b.origin}/?conversation=5`)
      await until('both links refused', async () => (await hub.externals()).length === 2, 5000)
      await sleep(1500)
      assert.equal(await shownUrl(hub), local(a.port))
      assert.ok(hub.savedTabs().every(({ approvedOrigin }) => approvedOrigin === null))
      assert.equal(b.seen.length, 0)
      await box.stop()
      await until('the sandbox tab to leave', async () => !(await hub.tab('boxed')), 15000)
      return `with the origin planted in a lock, a sandbox lock, and a label file, and with a link and a redirect to it, no tab had an approved origin, alpha stayed on ${local(a.port)}, and ${b.origin} got no request from Hub.`
    })

    await check(section, 'an approved origin gives the tab its status and its page, and no token goes there', async () => {
      await showConversation(hub, 43)
      await sleep(2500)
      await approve(hub, 'alpha', b.origin)
      await urlIs(hub, `${b.origin}/?conversation=43`, NEXT_STATUS_MS)
      await until('Needs You', async () => (await hub.groupOf('alpha')) === 'needs-you', NEXT_STATUS_MS)
      assert.equal(approvedOf(a.root), b.origin)
      assert.equal(await hub.topRow('alpha').locator('.state').innerText(), 'mac-b')
      assert.equal(await hub.topRow('alpha').locator('.life').count(), 0)
      assert.ok(b.seen.length >= 2)
      assert.ok(!JSON.stringify(b.seen).includes(token) && b.seen.every(({ headers }) => !('x-uh-token' in headers)))
      assert.equal(approvedOf(other.root), null)
      await hub.screenshot(join(EVIDENCE, 'remote-2-approved.png'))
      return `alpha showed ${await shownUrl(hub)}, with the conversation of its local page, and 1 open question from there. ${b.seen.length} requests, none with the uh.token of alpha's local Ultimate. Screenshot remote-2-approved.png`
    })

    await check(section, 'the tab stays on its approved origin when its local Ultimate moves or stops, and Hub signals nothing', async () => {
      await a.stop()
      a = await startStub(home, a.root)
      await sleep(3000)
      assert.equal(await shownUrl(hub), `${b.origin}/?conversation=43`)
      await a.stop()
      await sleep(3000)
      assert.equal(await shownUrl(hub), `${b.origin}/?conversation=43`)
      a = await startStub(home, a.root)
      assert.deepEqual((await hub.processCalls()).signals, [])
      return 'a new local port and a local stop left the page in place'
    })

    await check(section, 'another tab cannot take the same origin', async () => {
      await openApproval(hub, 'beta', 'Use an HTTPS origin…')
      await hub.shell().locator('#name-input').fill(b.origin)
      await hub.shell().locator('#name-ok').click()
      const refusal = await hub.shell().locator('#name-refusal').innerText()
      await hub.shell().locator('#name-cancel').click()
      assert.equal(refusal, 'Another tab uses this origin.')
      assert.equal(approvedOf(other.root), null)
      return refusal
    })

    await check(section, 'a page cannot move to an origin that is not approved, by a link or by a redirect', async () => {
      const before = (await hub.externals()).length
      const page = await hub.shownPage()
      await page.evaluate((to) => void setTimeout(() => (location.href = to)), `${c.origin}/`)
      await until('the link to leave', async () => (await hub.externals()).length === before + 1, 5000)
      b.pageRedirect = `${c.origin}/from-redirect`
      await page.evaluate(() => void setTimeout(() => (location.href = '/second')))
      await until('the redirect to leave', async () => (await hub.externals()).length === before + 2, 5000)
      b.pageRedirect = null
      assert.equal(new URL((await shownUrl(hub))!).origin, b.origin)
      assert.equal(c.seen.length, 0)
      return `both went to the default browser (stubbed), as any other link does. The tab stayed on ${b.origin}, and ${c.origin} got no request.`
    })

    await check(section, 'the approval survives a restart of Hub, and only the conversation starts anew', async () => {
      await hub.quit()
      hub = await launch()
      await hub.spyOnExternal()
      await until('alpha', async () => (await hub.tab('alpha')) !== undefined)
      await hub.select('alpha')
      await urlIs(hub, `${b.origin}/`, NEXT_STATUS_MS)
      return `${await shownUrl(hub)} after the restart`
    })

    await check(section, 'after the approval ends, the tab shows its local Ultimate again, and the origin gets no more requests', async () => {
      await showConversation(hub, 51)
      await sleep(2500)
      await stopUsing(hub, 'alpha')
      await urlIs(hub, local(a.port, 51))
      await sleep(500)
      const seen = b.seen.length
      await sleep(7000)
      assert.equal(b.seen.length, seen)
      assert.equal(approvedOf(a.root), null)
      return `the page went from ${b.origin} to ${await shownUrl(hub)}, and ${b.origin} got nothing for 7 s`
    })

    await check(section, 'a status call that is redirected opens no page and goes no further', async () => {
      c.status = { code: 307, location: `${b.origin}/api/extensions/status/actions/status`, body: {} }
      const seen = b.seen.length
      await approve(hub, 'alpha', c.origin)
      const message = await until('the reason', async () => {
        const text = await hub.message()
        return text.includes('Hub cannot reach alpha') ? text : null
      }, NEXT_STATUS_MS)
      assert.match(message, /answered 307/)
      assert.deepEqual((await hub.shown()).visible, [])
      assert.equal(pageHits(c), 0)
      assert.equal(b.seen.length, seen)
      await stopUsing(hub, 'alpha')
      await urlIs(hub, local(a.port, 51))
      return message.replaceAll('\n', ' ')
    })

    await check(section, 'a certificate that does not verify is refused, for the status and for the page', async () => {
      const refuse = async (remote: Remote) => {
        await approve(hub, 'alpha', remote.origin)
        const message = await until('the reason', async () => {
          const text = await hub.message()
          return text.includes('Hub cannot reach alpha') ? text : null
        }, NEXT_STATUS_MS)
        assert.deepEqual((await hub.shown()).visible, [])
        if (remote === d) await hub.screenshot(join(EVIDENCE, 'remote-3-refused.png'))
        await stopUsing(hub, 'alpha')
        await urlIs(hub, local(a.port, 51))
        return message.replaceAll('\n', ' ')
      }
      const status = await refuse(d)
      assert.equal(d.seen.length, 0)
      // Node accepts this one, so the status answers and only Chromium's own check stands before the page.
      const page = await refuse(e)
      assert.ok(e.seen.length > 0)
      assert.equal(pageHits(e), 0)
      return `status: "${status}", and no request got through. Page: "${page}", with a status answer and no page request. Screenshot remote-3-refused.png`
    })

    await check(section, 'a page that never loads is not opened again at each status answer', async () => {
      await hub.evaluate(({ app }) => {
        const holder = globalThis as unknown as { opened: number }
        holder.opened = 0
        app.on('web-contents-created', () => holder.opened++)
      }, null)
      const before = e.seen.length
      await approve(hub, 'alpha', e.origin)
      await until('three more status answers', () => e.seen.length >= before + 3, 3 * NEXT_STATUS_MS)
      await sleep(1000)
      const opened = await hub.evaluate(() => (globalThis as unknown as { opened: number }).opened, null)
      const message = await hub.message()
      // The approval closes the local page, and the first answer opens the one try.
      assert.equal(opened, 1)
      assert.match(message, /ERR_CERT_AUTHORITY_INVALID/)
      await stopUsing(hub, 'alpha')
      await urlIs(hub, local(a.port, 51))
      return `${e.seen.length - before} status answers opened the page once, and the reason stayed: "${message.replaceAll('\n', ' ')}"`
    })

    await check(section, 'the other tab stayed local through all of this', async () => {
      await hub.select('beta')
      await urlIs(hub, local(other.port))
      return local(other.port)
    })
  } finally {
    await hub.quit()
    await a.stop()
    await other.stop()
    remotes.close()
  }
}

/** Real Ultimates. The far one admits the origin with its own Tailscale extension, which runs a stand-in for the CLI. */
async function realChecks(check: Check) {
  const home = tempDir('home')
  const farHome = tempDir('home')
  const projects = tempDir('projects')
  const farProjects = tempDir('projects')
  const model = await startScriptedModel()
  const remotes = await startRemotes(tempDir('tls'), { 'mac-b': 'trusted' })
  const far = remotes.at('mac-b')
  const root = makeProject(projects, 'site')
  const farRoot = makeProject(farProjects, 'site')
  const cli = join(farHome, 'tailscale')
  const serve = join(farHome, 'serve.json')
  writeFileSync(
    cli,
    `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const dns = ${JSON.stringify(remotes.dns('mac-b'))}
const serve = () => (fs.existsSync(${JSON.stringify(serve)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(serve)}, 'utf8')) : {})
if (args[0] === 'status') console.log(JSON.stringify({ BackendState: 'Running', Self: { DNSName: dns + '.', UserID: 7 }, User: { 7: { LoginName: ${JSON.stringify(LOGIN)} } }, CertDomains: [dns] }))
else if (args[1] === 'status') console.log(JSON.stringify(serve()))
else {
  const port = args.find((arg) => arg.startsWith('--https=')).split('=')[1]
  fs.writeFileSync(${JSON.stringify(serve)}, JSON.stringify(args.includes('off') ? {} : { Web: { [dns + ':' + port]: { Handlers: { '/': { Proxy: args.at(-1) } } } } }))
}
`,
  )
  chmodSync(cli, 0o755)
  mkdirSync(join(farHome, '.ultimate'), { recursive: true })
  writeFileSync(join(farHome, '.ultimate/settings.json'), JSON.stringify({ extensions: { enable: ['tailscale'] } }))
  // The port that the extension gave this project before, by an owner that is gone.
  writeFileSync(join(farHome, '.ultimate/tailscale.json'), JSON.stringify({ ports: { [farRoot]: { port: remotes.port, owner: '2147483000:gone' } } }))
  let near = startUltimate(home, root, model.agentDir)
  const farther = startUltimate(farHome, farRoot, model.agentDir, { env: { TAILSCALE_COMMAND: cli } })
  const hub = await Hub.launch(home, tempDir('data'), remotes.env, remotes.args)
  const conversationOf = (url: string | undefined) => Number(new URL(url ?? 'about:blank').searchParams.get('conversation'))
  const composer = async (origin: string): Promise<Page> => {
    const page = await until(`Ultimate at ${origin}`, async () => {
      const shown = await hub.shownPage()
      return shown.url().startsWith(origin) && (await shown.locator('#composer-input').count()) ? shown : null
    }, 90000)
    return page
  }
  try {
    await resolveRemotes(hub)
    const nearPort = await near.port()
    const first = await composer(`http://127.0.0.1:${nearPort}`)
    await settled(home, root, first)

    await check(section, 'a real Ultimate on a new port shows the same conversation, with its messages', async () => {
      const created = await first.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', body: '{"title":"kept"}' })).json()).id as number)
      await first.goto(`http://127.0.0.1:${nearPort}/?conversation=${created}`)
      await until('its composer alone', async () => {
        const shown = await (await hub.shownPage()).locator('#composer-input').evaluateAll((all) => all.map((element) => (element as HTMLElement).dataset.conversation))
        return shown.length === 1 && shown[0] === String(created)
      }, 60000)
      await send(await hub.shownPage(), 'remember-this-line')
      await until('the answer', async () => (await (await hub.shownPage()).locator('body').innerText()).includes('Done.'), 60000)
      await sleep(2500)
      await near.stop()
      near = startUltimate(home, root, model.agentDir, { port: nearPort + 100 })
      const page = await composer(`http://127.0.0.1:${nearPort + 100}`)
      await until('the message', async () => (await page.locator('body').innerText()).includes('remember-this-line'), 60000)
      assert.equal(conversationOf(page.url()), created)
      return `conversation ${created} showed on ${nearPort}, then on ${nearPort + 100}, with its message`
    })

    await check(section, "a real Ultimate behind its own Tailscale access rule gives the approved tab its status and its page", async () => {
      far.serves = await farther.port()
      await until('its Serve mapping', () => existsSync(serve) && readFileSync(serve, 'utf8').includes(`:${far.serves}`), 60000)
      await approve(hub, 'site', far.origin)
      const page = await composer(far.origin)
      await settled(farHome, farRoot, page)
      const text = await page.title()
      assert.ok(text.startsWith(farRoot) || (await page.locator('body').innerText()).includes('site'))
      await send(page, 'ask-owner')
      await until('Needs You', async () => (await hub.groupOf('site')) === 'needs-you', 60000)
      await hub.screenshot(join(EVIDENCE, 'remote-4-real.png'))
      return `the page at ${page.url()} loaded, took a message, and its open question moved the tab to Needs You. Screenshot remote-4-real.png`
    })
  } finally {
    await hub.quit()
    remotes.close()
    await near.stop()
    await farther.stop()
    model.close()
  }
}
