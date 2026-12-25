// src/lib/clipWarmUp/schedule.ts
// When the banner's clips are made ready (run.ts): shortly after the server
// starts, every few hours, soon after a sync changed movies (request.ts, called
// by the post-sync revalidation route), and again before long when a transcoder
// had no room.
//
// The timer is only a heartbeat. What is due and who is on it are in the
// database (record.ts), so a restart loses nothing and two server processes
// don't do the work twice. Like the scheduled deletions it needs a process that
// stays alive between requests.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createLogger } from '@src/lib/logger'
import { serverTimers, type Timers } from '@src/lib/serverTimers'
import { LEASE_MS } from './record'
import { SOON, type WarmUpStore } from './request'
import { runClipWarmUp, type WarmUpSummary } from './run'

const log = createLogger('ClipWarmUp')

/** After the server starts: once Mongo, the media processor and the transcoder have had time to start too. */
export const FIRST_RUN_MS = 2 * 60_000

/** Between runs. A copy of the original is deleted a day after its last use, the shortest any clip lives. */
export const RUN_EVERY_MS = 4 * 60 * 60_000

/** After a sync changed movies: its later changes, and the banner's own refresh, are in by then. */
export const AFTER_SYNC_MS = 60_000

/**
 * After a run that found a transcoder busy. Its room comes back when somebody
 * stops watching, and until the clip is made its slide is skipped.
 */
export const AFTER_BUSY_MS = 15 * 60_000

const STARTED = Symbol.for('nextjs_stream.clipWarmUpsStarted')

/** Start the runs: once per process, however often Next calls register(). */
export function startClipWarmUps(
  timers: Timers = serverTimers,
  run: () => Promise<WarmUpSummary> = runClipWarmUp
): void {
  const store = globalThis as WarmUpStore & Record<symbol, unknown>
  if (store[STARTED]) return
  store[STARTED] = true

  /** When the next of the runs below is due. The earliest one asked for counts; a timer for a later one finds its time gone. */
  let nextAt = Infinity
  const soon = (ms: number) => {
    const at = Date.now() + ms
    if (at >= nextAt) return
    nextAt = at
    timers.once(() => {
      if (nextAt !== at) return
      nextAt = Infinity
      check()
    }, ms)
  }
  const check = () => {
    void run().then(({ skipped, busy }) => {
      // Held by a run that is still going, here or in another process, or by
      // one that was cut off: look again once its lease can have run out
      if (skipped === 'held') soon(LEASE_MS)
      else if (busy > 0) soon(AFTER_BUSY_MS)
    })
  }

  // A run asked for by a route must not run inside that route's request: its
  // cache scope and its trace would both outlive the response
  const outsideRequests = AsyncLocalStorage.snapshot()
  store[SOON] = () => outsideRequests(soon, AFTER_SYNC_MS)

  timers.once(check, FIRST_RUN_MS)
  timers.every(check, RUN_EVERY_MS)
  // A run that finds nothing to do logs nothing: this line is how a deploy is
  // seen to have the runs going
  log.info({ firstRunMs: FIRST_RUN_MS, everyMs: RUN_EVERY_MS }, 'Banner clip warm-ups started')
}
