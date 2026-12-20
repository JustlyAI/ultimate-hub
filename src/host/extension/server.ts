import { createHash, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type Stats } from 'node:fs'
import { join } from 'node:path'

// `uh-host install` copies this folder to ~/.ultimate/extensions/uh-host/. It imports nothing from Ultimate, so the
// types below are the part of Ultimate's ExtensionHost (server/extensions.ts) and AccessRule
// (server/request-security.ts) that it uses.

type Headers = Record<string, string | string[] | undefined>
type AccessRule = { origin: string; verify(request: { headers: Headers }): { login: string } | undefined }
type Host = { home: string; access: { allow(rule: AccessRule): () => void }; onClose(cleanup: () => Promise<void>): void }

/** UH Host writes it in this project's home: the page origin it serves, and the secret it adds to each request it forwards. */
const GRANT_FILE = 'uh-host.json'
const SECRET_MIN = 32
/** A poll of the file's stat, not an event watch, which can fail where file events are not available. */
const POLL_MS = 500

/** Which file was read. A replaced file has a new inode, so a change is seen even when size and time match. */
const versionOf = (found: Stats | null) => (found ? `${found.dev}:${found.ino}:${found.mtimeMs}:${found.size}` : null)

function statOf(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

const digest = (text: string) => createHash('sha256').update(text).digest()

type Read = { grant: { origin: string; secret: string } | null; version: string | null }

/** A grant file that is a link, of another user, or readable by others is not one. */
function readGrant(path: string): Read {
  let file: number
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return { grant: null, version: versionOf(statOf(path)) }
  }
  try {
    const found = fstatSync(file)
    const version = versionOf(found)
    if (!found.isFile() || found.uid !== process.getuid?.() || (found.mode & 0o077) !== 0) return { grant: null, version }
    try {
      const { origin, secret } = JSON.parse(readFileSync(file, 'utf8'))
      const valid = typeof origin === 'string' && typeof secret === 'string' && secret.length >= SECRET_MIN
      return { grant: valid ? { origin, secret } : null, version }
    } catch {
      return { grant: null, version }
    }
  } finally {
    closeSync(file)
  }
}

export default function uhHost(host: Host) {
  const path = join(host.home, GRANT_FILE)
  let remove: (() => void) | undefined
  let loaded: string | null = null

  /** One rule for the origin in the grant file, or none while there is no file. A new file replaces the rule. */
  function load() {
    remove?.()
    remove = undefined
    const { grant, version } = readGrant(path)
    loaded = version
    if (!grant) return
    const expected = digest(grant.secret)
    try {
      remove = host.access.allow({
        origin: grant.origin,
        verify({ headers }) {
          const sent = headers['x-uh-host-grant']
          // Both sides are hashed, so the compare takes the same time for any length of what was sent.
          return typeof sent === 'string' && timingSafeEqual(digest(sent), expected) ? { login: 'uh-host' } : undefined
        },
      })
    } catch {
      // Ultimate refuses an origin that is not a full HTTP origin. Then no request is admitted through this extension.
    }
  }

  load()
  // Compared with the file that load() read, not with a watcher's own first look, which can miss a change made between the two.
  const poll = setInterval(() => {
    if (versionOf(statOf(path)) !== loaded) load()
  }, POLL_MS)
  poll.unref()
  host.onClose(async () => {
    clearInterval(poll)
    remove?.()
  })
  return { name: 'uh-host' }
}
