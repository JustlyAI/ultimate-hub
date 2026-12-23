// Disposable HTTPS origins with MagicDNS names, all on one loopback port, in place of Ultimates on other machines.
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { type IncomingMessage, request as httpRequest } from 'node:http'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'
import type { Hub } from './hub.ts'

const TAILNET = 'tail1234.ts.net'
export const LOGIN = 'owner@example.com'

export type Remote = {
  origin: string
  status: { code: number; location?: string; body: object; raw?: string }
  pageRedirect: string | null
  /** The port of a real Ultimate on this machine that this origin serves, as `tailscale serve` would. */
  serves: number | null
  seen: { method: string; url: string; headers: IncomingMessage['headers'] }[]
}

/**
 * `trusted` has a certificate that both clients accept, `node-only` one that only Node accepts, so that the page's own
 * check shows, `untrusted` a self-signed one that neither accepts, and `misnamed` one of the trusted CA for another name.
 */
export type Trust = 'trusted' | 'node-only' | 'untrusted' | 'misnamed'

/** `folder` gets the certificates. The keys sign only for this run's names, and nothing on the machine trusts them. */
export async function startRemotes(folder: string, machines: Record<string, Trust>) {
  const file = (name: string) => join(folder, name)
  const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'ignore' })
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes']
  openssl('req', '-x509', ...key, '-keyout', file('ca.key'), '-out', file('ca.pem'), '-days', '2', '-subj', '/CN=disposable test CA')
  const pinned: string[] = []
  const contexts = new Map<string, ReturnType<typeof createSecureContext>>()
  for (const [machine, trust] of Object.entries(machines)) {
    const dns = `${machine}.${TAILNET}`
    const [keyFile, certFile] = [file(`${machine}.key`), file(`${machine}.pem`)]
    if (trust === 'untrusted') openssl('req', '-x509', ...key, '-keyout', keyFile, '-out', certFile, '-days', '2', '-subj', `/CN=${dns}`, '-addext', `subjectAltName=DNS:${dns}`)
    else {
      writeFileSync(file('san.cnf'), `subjectAltName=DNS:${trust === 'misnamed' ? 'text-of-the-origin.example' : dns}\n`)
      openssl('req', ...key, '-keyout', keyFile, '-out', file('leaf.csr'), '-subj', `/CN=${dns}`)
      openssl('x509', '-req', '-in', file('leaf.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial', '-days', '2', '-extfile', file('san.cnf'), '-out', certFile)
    }
    const cert = readFileSync(certFile)
    contexts.set(dns, createSecureContext({ key: readFileSync(keyFile), cert }))
    if (trust === 'trusted') pinned.push(createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64'))
  }
  const remotes = new Map<string, Remote>()
  const remoteOf = (request: IncomingMessage) => remotes.get(request.headers.host!.split(':')[0])!
  /** The headers that `tailscale serve` adds. */
  const forwarded = (request: IncomingMessage) => ({ ...request.headers, 'tailscale-user-login': LOGIN, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.7' })
  const server = createServer({ SNICallback: (name, done) => done(null, contexts.get(name)) }, (request, response) => {
    const remote = remoteOf(request)
    remote.seen.push({ method: request.method!, url: request.url!, headers: request.headers })
    if (remote.serves !== null) {
      const onward = httpRequest({ host: '127.0.0.1', port: remote.serves, path: request.url, method: request.method, headers: forwarded(request) }, (answer) => {
        response.writeHead(answer.statusCode!, answer.headers)
        answer.pipe(response)
      })
      onward.on('error', () => response.destroy())
      response.on('close', () => onward.destroy())
      return void request.pipe(onward)
    }
    if (request.url === '/api/extensions/status/actions/status') {
      const { code, location, body, raw } = remote.status
      response.writeHead(code, location ? { location } : {})
      return response.end(raw ?? JSON.stringify(body))
    }
    if (remote.pageRedirect) {
      response.writeHead(302, { location: remote.pageRedirect })
      return response.end()
    }
    response.setHeader('content-type', 'text/html')
    response.end(`<!doctype html><title>${remote.origin}</title><body style="background:#264">${remote.origin}`)
  })
  // Ultimate's page reloads until its web socket connects.
  server.on('upgrade', (request, socket, head) => {
    const { serves } = remoteOf(request)
    if (serves === null) return socket.destroy()
    const onward = httpRequest({ host: '127.0.0.1', port: serves, path: request.url, headers: forwarded(request) })
    onward.on('upgrade', (answer, other, otherHead) => {
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${answer.rawHeaders.map((text, at) => (at % 2 ? `${text}\r\n` : `${text}: `)).join('')}\r\n`)
      socket.write(otherHead)
      other.write(head)
      socket.pipe(other).pipe(socket)
      other.on('error', () => socket.destroy())
      socket.on('error', () => other.destroy())
    })
    onward.on('response', () => socket.destroy())
    onward.on('error', () => socket.destroy())
    onward.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  for (const machine of Object.keys(machines))
    remotes.set(`${machine}.${TAILNET}`, { origin: `https://${machine}.${TAILNET}:${port}`, status: { code: 200, body: { result: {} } }, pageRedirect: null, serves: null, seen: [] })
  return {
    at: (machine: string) => remotes.get(`${machine}.${TAILNET}`)!,
    dns: (machine: string) => `${machine}.${TAILNET}`,
    port,
    ca: file('ca.pem'),
    /** For the app under test only: its Node trusts the CA, and its Chromium finds the names and accepts the pinned keys. */
    env: { NODE_EXTRA_CA_CERTS: file('ca.pem') },
    args: [`--host-resolver-rules=MAP *.${TAILNET} 127.0.0.1`, `--ignore-certificate-errors-spki-list=${pinned.join(',')}`],
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
export type Remotes = Awaited<ReturnType<typeof startRemotes>>

/** Node in the app has no resolver rules, so its lookup of these names goes to loopback. */
export const resolveRemotes = (hub: Hub) =>
  hub.evaluate((_electron, tailnet) => {
    const dns = process.getBuiltinModule('node:dns') as unknown as { lookup: (...args: unknown[]) => unknown }
    const real = dns.lookup
    dns.lookup = (name, ...rest) => real(String(name).endsWith(`.${tailnet}`) ? '127.0.0.1' : name, ...rest)
  }, TAILNET)
