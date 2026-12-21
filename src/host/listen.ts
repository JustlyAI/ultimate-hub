import type { RequestListener } from 'node:http'
import { type Server, createServer } from 'node:https'
import type { AddressInfo } from 'node:net'

export type Tls = { cert: string; key: string }

/** Every HTTPS server of the Host, so that a renewed certificate reaches each one. */
export function createTlsServers(tls: Tls) {
  let current = tls
  const servers = new Set<Server>()

  /** One server on each address, all on one port. Neither origin uses an upgrade: Ultimate has no WebSocket. */
  async function listen(addresses: string[], port: number, handle: RequestListener): Promise<{ port: number; close(): Promise<void> }> {
    const opened: Server[] = []
    const close = async () => {
      await Promise.all(
        opened.map(
          (server) =>
            new Promise<void>((resolve) => {
              servers.delete(server)
              server.close(() => resolve())
              server.closeAllConnections()
            }),
        ),
      )
    }
    try {
      for (const address of addresses) {
        const server = createServer({ ...current }, handle)
        server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'))
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen({ host: address, port, exclusive: true }, () => {
            server.off('error', reject)
            resolve()
          })
        })
        opened.push(server)
        servers.add(server)
        port = (server.address() as AddressInfo).port
      }
    } catch (error) {
      await close()
      throw error
    }
    return { port, close }
  }

  return {
    listen,
    renew(tls: Tls) {
      current = tls
      for (const server of servers) server.setSecureContext({ ...tls })
    },
  }
}

export type TlsServers = ReturnType<typeof createTlsServers>
