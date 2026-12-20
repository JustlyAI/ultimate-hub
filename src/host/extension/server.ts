import { createHash, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, unwatchFile, watchFile } from 'node:fs'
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

const digest = (text: string) => createHash('sha256').update(text).digest()

/** A grant file that is a link, of another user, or readable by others is not one. */
function readGrant(home: string): { origin: string; secret: string } | null {
  let file: number
  try {
    file = openSync(join(home, GRANT_FILE), constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return null
  }
  try {
    const found = fstatSync(file)
    if (!found.isFile() || found.uid !== process.getuid?.() || (found.mode & 0o077) !== 0) return null
    const { origin, secret } = JSON.parse(readFileSync(file, 'utf8'))
    return typeof origin === 'string' && typeof secret === 'string' && secret.length >= SECRET_MIN ? { origin, secret } : null
  } catch {
    return null
  } finally {
    closeSync(file)
  }
}

export default function uhHost(host: Host) {
  let remove: (() => void) | undefined

  /** One rule for the origin in the grant file, or none while there is no file. A new file replaces the rule. */
  function load() {
    remove?.()
    remove = undefined
    const grant = readGrant(host.home)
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
  const path = join(host.home, GRANT_FILE)
  watchFile(path, { interval: POLL_MS, persistent: false }, load)
  host.onClose(async () => {
    unwatchFile(path, load)
    remove?.()
  })
  return { name: 'uh-host' }
}
