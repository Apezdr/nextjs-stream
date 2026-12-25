// src/lib/clipWarmUp/request.ts
// How a route asks for a warm-up run without loading the job: schedule.ts, in
// the instrumentation hook's bundle, leaves this on globalThis for the route
// bundles to find.

export const SOON = Symbol.for('nextjs_stream.clipWarmUpSoon')

export type WarmUpStore = typeof globalThis & { [SOON]?: () => void }

/**
 * Movies changed: look at the banner's clips in a minute, once however often
 * it is called meanwhile. Only sets a timer, and does nothing where the
 * warm-ups are not running.
 */
export function requestClipWarmUp(): void {
  ;(globalThis as WarmUpStore)[SOON]?.()
}
