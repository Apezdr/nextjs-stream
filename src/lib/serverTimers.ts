// src/lib/serverTimers.ts
// The timers of the jobs the server runs on itself (scheduledDeletions.ts,
// clipWarmUp/schedule.ts). They never keep the process alive.

/** How a job is timed. A test hands in its own. */
export type Timers = {
  once: (run: () => void, ms: number) => void
  every: (run: () => void, ms: number) => void
}

export const serverTimers: Timers = {
  once: (run, ms) => {
    setTimeout(run, ms).unref?.()
  },
  every: (run, ms) => {
    setInterval(run, ms).unref?.()
  },
}
