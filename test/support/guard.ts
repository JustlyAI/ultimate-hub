// Stops a run of the packaged app at the first sign that someone uses the Mac, because its windows take the keyboard.
import { execFile } from 'node:child_process'

/** One reading: how long the Mac has had no keyboard or mouse input, whether the screen is locked, and when it was read. */
export type Reading = { idleMs: number; locked: boolean; at: number }

// Two reads of the idle time are some milliseconds apart from the clock that times them.
const SLACK_MS = 250

/** `ioreg -c IOHIDSystem -d 4` gives the idle time in nanoseconds. */
export function idleOf(output: string): number {
  const match = /"HIDIdleTime" = (\d+)/.exec(output)
  if (!match) throw new Error('ioreg gave no HIDIdleTime')
  return Number(BigInt(match[1]) / 1_000_000n)
}

/** `ioreg -n Root -d1` names the console session as locked in either of these keys. */
export const lockedOf = (output: string) => /"(CGSSessionScreenIsLocked|IOConsoleLocked)" ?= ?Yes/.test(output)

/** Why the run must stop, or null. Without input, the idle time grows by the time that passed. */
export function stopReason(before: Reading, now: Reading): string | null {
  if (now.locked) return 'the screen locked'
  if (now.idleMs + SLACK_MS < before.idleMs + (now.at - before.at)) return 'the Mac is in use'
  return null
}

const ioreg = (args: string[]) =>
  new Promise<string>((done, fail) =>
    execFile('/usr/sbin/ioreg', args, { maxBuffer: 16 * 1024 * 1024, timeout: 5000 }, (error, stdout) => (error ? fail(error) : done(stdout))),
  )

export async function readMac(now = Date.now): Promise<Reading> {
  const [hid, root] = await Promise.all([ioreg(['-c', 'IOHIDSystem', '-d', '4']), ioreg(['-n', 'Root', '-d1'])])
  // Timed after the reads, so that a slow start of ioreg does not count as time without input.
  return { idleMs: idleOf(hid), locked: lockedOf(root), at: now() }
}

/**
 * Reads about once a second and calls `stop` once, with the reason. A reading that fails also stops the run, because
 * it proves nothing about whether someone is there.
 */
export function watchInput(stop: (reason: string) => void, read: () => Promise<Reading> = readMac, everyMs = 1000) {
  let before: Reading | null = null
  let done = false
  let timer: NodeJS.Timeout | undefined
  const tick = async () => {
    let reason: string | null
    try {
      const now = await read()
      reason = before === null ? (now.locked ? 'the screen locked' : null) : stopReason(before, now)
      before = now
    } catch (error) {
      reason = `the input check failed (${error instanceof Error ? error.message : String(error)})`
    }
    if (done) return
    if (reason !== null) {
      done = true
      return stop(reason)
    }
    timer = setTimeout(tick, everyMs)
    timer.unref()
  }
  return {
    /** Resolves after the first reading, so that a run starts only on a Mac that nobody uses. */
    started: tick(),
    end() {
      done = true
      clearTimeout(timer)
    },
  }
}
