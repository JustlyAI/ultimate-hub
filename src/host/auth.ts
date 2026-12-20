import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { type Capability, type Challenge, type PairRequest, type PairState, type Session, type SessionPurpose, type SessionRequest, signedText } from './contract.ts'
import { HostError } from './error.ts'
import { randomId, secret } from './ids.ts'
import type { Device, Store } from './store.ts'
import type { Peer } from './tailnet.ts'

const CODE_MS = 5 * 60_000
const PAIRING_MS = 5 * 60_000
/** An answered pairing stays readable for the client's next polls. */
const PAIRING_KEPT_MS = 10 * 60_000
const NONCE_MS = 60_000
const TOKEN_MS: Record<SessionPurpose, number> = { session: 15 * 60_000, alerts: 12 * 60 * 60_000 }
const CAPABILITIES: Capability[] = ['inventory', 'page', 'alerts']

/** A code of `uh-host pair`. `pairingId` is set once a device used it. */
type Code = { expiresAt: number; pairingId: string | null }
export type Pairing = { pairingId: string; deviceName: string; sessionKey: string; alertsKey: string; peer: Peer; createdAt: number; state: PairState }
type Nonce = { deviceId: string; expiresAt: number }
type Token = { deviceId: string; purpose: SessionPurpose; expiresAt: number }

/** An EC P-256 public key in SPKI DER, base64. */
export function isP256Key(text: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' })
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
  } catch {
    return false
  }
}

function signedBy(key: string, text: string, signature: string): boolean {
  try {
    const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
    return verify('sha256', Buffer.from(text, 'utf8'), { key: publicKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'))
  } catch {
    return false
  }
}

/** Codes, pairings, nonces, and tokens live only in the serve process. A Host restart ends every session. */
export function createAuth(store: Store, now: () => number) {
  const codes = new Map<string, Code>()
  const pairings = new Map<string, Pairing>()
  const nonces = new Map<string, Nonce>()
  const tokens = new Map<string, Token>()

  const forgetOld = () => {
    const at = now()
    for (const [id, pairing] of pairings) if (at - pairing.createdAt >= PAIRING_KEPT_MS) pairings.delete(id)
    for (const [code, entry] of codes) if (entry.pairingId === null ? entry.expiresAt <= at : !pairings.has(entry.pairingId)) codes.delete(code)
    for (const [nonce, entry] of nonces) if (entry.expiresAt <= at) nonces.delete(nonce)
    for (const [token, entry] of tokens) if (entry.expiresAt <= at) tokens.delete(token)
  }

  const stateOf = (pairing: Pairing): PairState =>
    pairing.state.state === 'pending' && now() - pairing.createdAt >= PAIRING_MS ? { state: 'expired' } : pairing.state

  /** The approved device that calls from its own node. */
  function deviceFor(deviceId: string, peer: Peer): Device {
    const device = store.read().devices.find((candidate) => candidate.deviceId === deviceId)
    if (!device || device.revokedAt !== null) throw new HostError('denied', 'This device is not approved.')
    if (device.node !== peer.node) throw new HostError('denied', 'This device calls from another tailnet node.')
    return device
  }

  return {
    issueCode(): { code: string; expiresAt: number } {
      forgetOld()
      const code = randomId(10)
      const expiresAt = now() + CODE_MS
      codes.set(code, { expiresAt, pairingId: null })
      return { code, expiresAt }
    },

    /** What became of `code`: the pairing that used it is for the owner to answer. */
    codeState(code: string): { state: 'waiting' } | { state: 'expired' } | { state: 'used'; pairing: Pairing } {
      forgetOld()
      const entry = codes.get(code)
      const pairing = entry?.pairingId ? pairings.get(entry.pairingId) : undefined
      if (pairing) return { state: 'used', pairing: { ...pairing, state: stateOf(pairing) } }
      return entry && entry.expiresAt > now() ? { state: 'waiting' } : { state: 'expired' }
    },

    pair(request: PairRequest, peer: Peer): { pairingId: string; expiresAt: number } {
      forgetOld()
      const code = codes.get(request.code)
      // An unknown, used, and expired code get the same answer, so that a guess learns nothing.
      if (!code || code.pairingId !== null || code.expiresAt <= now()) throw new HostError('expired', 'The pairing code expired or was used.')
      const pairingId = randomId()
      code.pairingId = pairingId
      const createdAt = now()
      pairings.set(pairingId, { pairingId, deviceName: request.deviceName, sessionKey: request.sessionKey, alertsKey: request.alertsKey, peer, createdAt, state: { state: 'pending' } })
      return { pairingId, expiresAt: createdAt + PAIRING_MS }
    },

    pairState(pairingId: string, peer: Peer): PairState {
      const pairing = pairings.get(pairingId)
      if (!pairing || pairing.peer.node !== peer.node) throw new HostError('not_found', 'No such pairing.')
      return stateOf(pairing)
    },

    /** The owner's answer. Only a pending pairing can take one. */
    decide(pairingId: string, approve: boolean): PairState {
      const pairing = pairings.get(pairingId)
      if (!pairing || stateOf(pairing).state !== 'pending') throw new HostError('expired', 'The pairing expired or was answered.')
      if (!approve) return (pairing.state = { state: 'denied' })
      const device: Device = {
        deviceId: randomId(),
        name: pairing.deviceName,
        node: pairing.peer.node,
        nodeName: pairing.peer.name,
        user: pairing.peer.user,
        sessionKey: pairing.sessionKey,
        alertsKey: pairing.alertsKey,
        capabilities: CAPABILITIES,
        pairedAt: now(),
        revokedAt: null,
      }
      store.update((state) => void state.devices.push(device))
      return (pairing.state = { state: 'approved', deviceId: device.deviceId, capabilities: device.capabilities })
    },

    challenge(deviceId: string, peer: Peer): Challenge {
      forgetOld()
      deviceFor(deviceId, peer)
      const nonce = randomBytes(32).toString('base64')
      const expiresAt = now() + NONCE_MS
      nonces.set(nonce, { deviceId, expiresAt })
      return { nonce, expiresAt }
    },

    session(request: SessionRequest, peer: Peer): Session {
      const nonce = nonces.get(request.nonce)
      nonces.delete(request.nonce)
      if (!nonce || nonce.deviceId !== request.deviceId || nonce.expiresAt <= now()) throw new HostError('expired', 'The challenge expired or was used.')
      const device = deviceFor(request.deviceId, peer)
      const key = request.purpose === 'session' ? device.sessionKey : device.alertsKey
      if (!signedBy(key, signedText(request.purpose, store.read().hostId, device.deviceId, request.nonce), request.signature))
        throw new HostError('denied', 'The signature does not match this device.')
      const token = secret(request.purpose === 'session' ? 'uhs_' : 'uha_')
      const expiresAt = now() + TOKEN_MS[request.purpose]
      tokens.set(token, { deviceId: device.deviceId, purpose: request.purpose, expiresAt })
      return { token, purpose: request.purpose, expiresAt }
    },

    /** The device of a live token of `purpose`, which calls from its own node. A token of the other purpose is no session. */
    authorize(token: string, purpose: SessionPurpose, peer: Peer): { device: Device; expiresAt: number } {
      const entry = tokens.get(token)
      if (!entry || entry.purpose !== purpose || entry.expiresAt <= now()) throw new HostError('unauthenticated', 'No session, or the session expired.')
      return { device: deviceFor(entry.deviceId, peer), expiresAt: entry.expiresAt }
    },

    /** Whether the device is still approved, calls from its own node, and has `capability` when one is named. */
    allows(deviceId: string, peer: Peer, capability?: Capability): boolean {
      try {
        const device = deviceFor(deviceId, peer)
        return capability === undefined || device.capabilities.includes(capability)
      } catch {
        return false
      }
    },

    revoke(deviceId: string): boolean {
      const found = store.update((state) => {
        const device = state.devices.find((candidate) => candidate.deviceId === deviceId && candidate.revokedAt === null)
        if (device) device.revokedAt = now()
        return device !== undefined
      })
      for (const [token, entry] of tokens) if (entry.deviceId === deviceId) tokens.delete(token)
      for (const [nonce, entry] of nonces) if (entry.deviceId === deviceId) nonces.delete(nonce)
      return found
    },
  }
}

export type Auth = ReturnType<typeof createAuth>
