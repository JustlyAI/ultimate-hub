import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'

/** The machine on the tailnet. `name` is the first label of its MagicDNS name. */
export type Self = { dns: string; name: string; addresses: string[] }

/** The tailnet node at an address. `node` is its stable ID, the identity; `name` and `user` are for the owner to read. */
export type Peer = { node: string; name: string; user: string }

/** The only source of tailnet identity. A caller-supplied header is never one. */
export type Tailnet = {
  self(): Promise<Self>
  /** Throws when no tailnet node has the address, or when the answer cannot be read. */
  whois(address: string): Promise<Peer>
  /** The PEM certificate and key for `dns`, renewed by Tailscale when needed. */
  cert(dns: string): Promise<{ cert: string; key: string }>
}

const TIMEOUT_MS = 15000

const tailnetRanges = new BlockList()
tailnetRanges.addSubnet('100.64.0.0', 10, 'ipv4')
tailnetRanges.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')

export const isTailnetAddress = (address: string) => {
  const family = isIP(address)
  return family !== 0 && tailnetRanges.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

const withoutDot = (name: string) => name.replace(/\.$/, '')

/** The `tailscale` CLI. `folder` keeps the certificate, so it must be owner-only. */
export function createTailnet(command: string, folder: string): Tailnet {
  const run = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => (error ? reject(new Error(`tailscale ${args[0]} failed`)) : resolve(stdout)))
    })
  return {
    async self() {
      const { BackendState, Self } = JSON.parse(await run(['status', '--json', '--peers=false']))
      const dns = typeof Self?.DNSName === 'string' ? withoutDot(Self.DNSName) : ''
      if (BackendState !== 'Running' || !dns) throw new Error('Tailscale is not running, or this machine has no MagicDNS name.')
      // Only tailnet addresses: never a LAN or public one.
      const addresses = (Array.isArray(Self.TailscaleIPs) ? Self.TailscaleIPs : []).filter((address: unknown) => typeof address === 'string' && isTailnetAddress(address))
      if (addresses.length === 0) throw new Error('This machine has no tailnet address.')
      return { dns, name: dns.split('.')[0], addresses }
    },
    async whois(address) {
      const { Node, UserProfile } = JSON.parse(await run(['whois', '--json', address]))
      if (typeof Node?.StableID !== 'string' || !Node.StableID) throw new Error('whois has no node')
      return { node: Node.StableID, name: withoutDot(String(Node.ComputedName || Node.Name || '')), user: String(UserProfile?.LoginName ?? '') }
    },
    async cert(dns) {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const cert = join(folder, `${dns}.crt`)
      const key = join(folder, `${dns}.key`)
      await run(['cert', '--cert-file', cert, '--key-file', key, dns])
      return { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') }
    },
  }
}

const PEER_TTL_MS = 2000

/**
 * whois for each request, kept for two seconds per address, so that a page with many assets does not run the CLI for
 * each one. A failure is kept as well, so the Host fails closed. `fresh` skips the copy, for the recheck of open streams.
 */
export function createPeers(tailnet: Tailnet) {
  const known = new Map<string, { at: number; peer: Promise<Peer> }>()
  return function peerOf(address: string | undefined, fresh = false): Promise<Peer> {
    if (!address) return Promise.reject(new Error('no address'))
    const now = performance.now()
    for (const [key, entry] of known) if (now - entry.at >= PEER_TTL_MS) known.delete(key)
    const cached = known.get(address)
    if (cached && !fresh) return cached.peer
    const peer = tailnet.whois(address)
    peer.catch(() => {})
    known.set(address, { at: now, peer })
    return peer
  }
}

export type PeerOf = ReturnType<typeof createPeers>
