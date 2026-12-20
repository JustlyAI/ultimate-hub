import { join } from 'node:path'
import type { Direct, Scan } from '../main/ultimate.ts'
import { createApi } from './api.ts'
import { createAuth } from './auth.ts'
import { createHolds } from './holds.ts'
import { type Ultimate, createInventory } from './inventory.ts'
import { createTlsServers } from './listen.ts'
import { createOwner, serveOwner } from './owner.ts'
import { createProxy } from './proxy.ts'
import { openStore } from './store.ts'
import { type Tailnet, createPeers } from './tailnet.ts'

export const CONTROL_PORT = 4780
export const FIRST_PAGE_PORT = 4781
export const OWNER_SOCKET = 'owner.sock'
const CERT_RENEW_MS = 24 * 60 * 60_000

export type HostOptions = {
  home: string
  tailnet: Tailnet
  /** Gets no token, code, cookie, prompt, or pairing string, and each absolute path in a line becomes `<path>`. */
  log: (line: string) => void
  now?: () => number
  scan?: () => Promise<Scan<Direct>>
  ultimate?: Ultimate
  controlPort?: number
  firstPagePort?: number
  scanMs?: number
  statusMs?: number
  recheckMs?: number
  heartbeatMs?: number
  /** The owner's Unix socket for the `uh-host` commands. */
  ownerSocket?: boolean
}

/** UH Host: the control origin and one page origin for each allowed project, on the tailnet addresses only. */
export async function startHost(options: HostOptions) {
  const { home, tailnet, now = Date.now, firstPagePort = FIRST_PAGE_PORT, recheckMs = 3000, heartbeatMs = 15000 } = options
  // Errors from the file system and from Ultimate can name a project folder.
  const log = (line: string) => options.log(line.replace(/\/[^\s:'",)]+/g, '<path>'))
  const store = openStore(home)
  const self = await tailnet.self()
  const servers = createTlsServers(await tailnet.cert(self.dns))
  const peerOf = createPeers(tailnet)
  const auth = createAuth(store, now)
  const holds = createHolds(peerOf, auth.allows, recheckMs)
  const proxy = createProxy({ dns: self.dns, addresses: self.addresses, servers, auth, holds, peerOf, running: (id) => inventory.running(id), now, log })
  const inventory = createInventory({
    store,
    key: Buffer.from(store.read().key, 'base64'),
    now,
    log,
    scan: options.scan,
    ultimate: options.ultimate,
    scanMs: options.scanMs,
    statusMs: options.statusMs,
    onRun: proxy.changed,
    onChange: (view, alerts) => api.changed(view, alerts),
  })
  const api = createApi({ store, hostName: self.name, auth, inventory, proxy, holds, peerOf, now, heartbeatMs, log })

  const control = await servers.listen(self.addresses, options.controlPort ?? CONTROL_PORT, api.handle)
  for (const { projectId, pagePort } of store.read().projects.filter(({ allowed }) => allowed)) {
    const port = await proxy.open(projectId, pagePort).catch((error) => {
      log(`page of ${projectId}: ${String(error)}`)
      return null
    })
    if (port !== null && port !== pagePort) store.update((state) => void (state.projects.find((record) => record.projectId === projectId)!.pagePort = port))
  }
  const owner = createOwner({ store, auth, inventory, proxy, holds, dns: self.dns, controlPort: control.port, firstPagePort })
  const closeOwner = options.ownerSocket ? await serveOwner(join(home, OWNER_SOCKET), owner) : async () => {}
  await inventory.start()
  const renew = setInterval(() => tailnet.cert(self.dns).then(servers.renew, (error) => log(`certificate: ${String(error)}`)), CERT_RENEW_MS)
  renew.unref()

  return {
    hostId: store.read().hostId,
    controlPort: control.port,
    owner,
    /** Ends every connection and removes the grant files, so that no Ultimate admits a secret that no Host holds. */
    async stop() {
      clearInterval(renew)
      inventory.stop()
      holds.stop()
      await closeOwner()
      await control.close()
      await proxy.stop()
    },
  }
}

export type Host = Awaited<ReturnType<typeof startHost>>
