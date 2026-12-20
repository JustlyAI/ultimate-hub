import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Capability } from './contract.ts'
import { randomId } from './ids.ts'

// The state of one Host. The serve process is its only writer; the `uh-host` commands ask serve to change it.

export type Device = {
  deviceId: string
  name: string
  /** The tailnet node and user at pairing. Every request must come from this node. */
  node: string
  nodeName: string
  user: string
  /** EC P-256 public keys, SPKI DER in base64. */
  sessionKey: string
  alertsKey: string
  capabilities: Capability[]
  pairedAt: number
  revokedAt: number | null
}

/** A canonical project root on this machine. `allowed` is the owner's choice; `pagePort` is kept while it can be. */
export type ProjectRecord = { projectId: string; root: string; allowed: boolean; pagePort: number }

export type State = {
  hostId: string
  /** The key of the ids that the Host derives, such as generations and alert ids. Base64, 32 bytes. */
  key: string
  projects: ProjectRecord[]
  devices: Device[]
}

const STATE_FILE = 'state.json'

/** `UH_HOST_HOME` names another folder, for tests and for a second Host on one machine. */
export const hostHome = () => process.env.UH_HOST_HOME ?? join(homedir(), '.uh-host')

/** The folder exists, belongs to us, and only we can read it. */
export function ownFolder(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const found = statSync(path)
  if (!found.isDirectory() || found.uid !== process.getuid!()) throw new Error('The UH Host folder is not a folder of this user.')
  if ((found.mode & 0o077) !== 0) chmodSync(path, 0o700)
}

function parseState(text: string): State {
  const state = JSON.parse(text)
  if (typeof state?.hostId !== 'string' || typeof state.key !== 'string' || !Array.isArray(state.projects) || !Array.isArray(state.devices))
    throw new Error('The UH Host state file has a wrong shape.')
  return state
}

export type Store = {
  readonly home: string
  read(): State
  /** Changes a copy, writes it, then makes it current. A failed write changes nothing. */
  update<T>(change: (state: State) => T): T
}

export function openStore(home: string): Store {
  ownFolder(home)
  const file = join(home, STATE_FILE)
  const write = (next: State) => {
    const temporary = `${file}.${randomId(8)}`
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  }
  let state: State
  try {
    state = parseState(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    state = { hostId: randomId(), key: randomBytes(32).toString('base64'), projects: [], devices: [] }
    write(state)
  }
  return {
    home,
    read: () => state,
    update(change) {
      const next = structuredClone(state)
      const result = change(next)
      write(next)
      state = next
      return result
    },
  }
}
