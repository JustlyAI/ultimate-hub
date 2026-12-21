import type { Peer, PeerOf } from './tailnet.ts'

/** An open stream or proxied request of a device. The Host closes it as soon as the device's access ends. */
export type Hold = {
  deviceId: string
  projectId: string | null
  address: string
  /** The checks other than the device and its node: a token that is still live, a generation that is still current. */
  live(): boolean
  close(): void
}

/**
 * Revocation and a project change close holds at once. A change on the tailnet has no event, so every `everyMs` each
 * address is named again with a fresh whois; one that no longer names the device's node closes its holds.
 */
export function createHolds(peerOf: PeerOf, allows: (deviceId: string, peer: Peer) => boolean, everyMs: number) {
  const holds = new Set<Hold>()
  let sweeping = false

  function closeWhere(test: (hold: Hold) => boolean) {
    for (const hold of [...holds])
      if (test(hold)) {
        holds.delete(hold)
        hold.close()
      }
  }

  async function sweep() {
    if (sweeping) return
    sweeping = true
    try {
      const addresses = [...new Set([...holds].map(({ address }) => address))]
      const peers = new Map(await Promise.all(addresses.map(async (address) => [address, await peerOf(address, true).catch(() => null)] as const)))
      closeWhere((hold) => {
        const peer = peers.get(hold.address)
        return peer !== undefined && (peer === null || !allows(hold.deviceId, peer) || !hold.live())
      })
    } finally {
      sweeping = false
    }
  }

  const timer = setInterval(sweep, everyMs)
  timer.unref()

  return {
    add(hold: Hold): () => void {
      holds.add(hold)
      return () => holds.delete(hold)
    },
    closeWhere,
    stop() {
      clearInterval(timer)
      closeWhere(() => true)
    },
  }
}

export type Holds = ReturnType<typeof createHolds>
