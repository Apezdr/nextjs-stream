/**
 * JIT transcoder liveness/capacity check for serve-time delivery decisions.
 *
 * The transcoder's public GET /health returns { status, version, features }
 * (jit-transcoder src/server/routes/health.rs). "Healthy" here means: it
 * answered 200 within the timeout, and — when a queue ceiling is configured —
 * its encode queue is not backed up. The queue lives behind the transcoder's
 * admin key (`load.queued` on GET /admin/sessions, read via transcoderAdmin.js),
 * so a ceiling needs that server's transcoder key configured; without it the
 * ceiling cannot be checked and the transcoder is not served.
 *
 * `features` is the transcoder's capability list (e.g.
 * "master-video-range-filter-v1"). It rides on the same probe and the same
 * cache entry as the verdict, so a transcoder rollback stops being advertised
 * within one healthy TTL. Clients receive it as `streamFeatures` on a JIT
 * swap (preference.js) — they cannot learn it from the stream host itself.
 *
 * What this check deliberately CANNOT see: the one-time keyframe scan that a
 * first master request for a large direct-play-eligible source blocks on
 * (minutes for a huge remux). That is a per-title warmup, not service
 * unhealth — which is exactly why serve-time code must never put a
 * synchronous preflight in front of a manifest URL.
 *
 * Results are cached module-level with asymmetric TTLs (healthy sticks
 * longer than unhealthy) so a ~1Hz heartbeat/serve rate never turns into a
 * health-probe flood, while recovery after an outage is noticed quickly.
 */

import { getCachedJitServeSettings } from './serveSettings'
import { createLogger } from '@src/lib/logger'

const log = createLogger('JIT.Health')

const HEALTHY_TTL_MS = 30_000
const UNHEALTHY_TTL_MS = 10_000
const PROBE_TIMEOUT_MS = 1_500

/** origin -> { healthy: boolean, features: string[]|null, expiresAt: number } */
const cache = new Map()

/**
 * The body's `features` array, strings only; null when the transcoder does
 * not advertise one (an older build) or the body was unreadable.
 */
function parseFeatures(body) {
  if (!Array.isArray(body?.features)) return null
  return Object.freeze(body.features.filter((f) => typeof f === 'string'))
}

/**
 * origin -> what the LAST real probe saw. Serve decisions are fail-closed on
 * this probe, so when a title is served raw the only useful question is
 * "what did the probe actually see" — a timeout, a non-200, a full queue —
 * and how long it took against the 1.5 s budget.
 */
const lastProbe = new Map()

/** @returns {{at: number, ms: number, ok: boolean, status?: number, queued?: number, error?: string}|null} */
export function getLastHealthProbe(origin) {
  return lastProbe.get(origin) ?? null
}

/**
 * Max acceptable value of the transcoder's `load.queued` before we shed to direct play.
 * Precedence: admin runtime override > JIT_SERVE_MAX_QUEUED env > null
 * (capacity arm disabled, liveness-only).
 */
async function maxQueued() {
  const settings = await getCachedJitServeSettings()
  if (settings && Number.isInteger(settings.maxQueued) && settings.maxQueued >= 0) {
    return settings.maxQueued
  }
  const raw = (process.env.JIT_SERVE_MAX_QUEUED || '').trim()
  if (!raw) return null
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * Whether the transcoder at `origin` should receive traffic right now.
 * Fail-closed: any error, timeout, or non-200 → false (callers fall back to
 * the direct URL — degraded playback beats no playback, and no playback
 * beats a hung player).
 *
 * @param {string} origin - e.g. 'https://transcoder.example.com'
 * @returns {Promise<boolean>}
 */
export async function isTranscoderHealthy(origin) {
  if (typeof origin !== 'string' || !origin) return false

  const cached = cache.get(origin)
  if (cached && cached.expiresAt > Date.now()) return cached.healthy

  let healthy = false
  let features = null
  const started = Date.now()
  const probe = { at: started, ms: 0, ok: false }
  // Only OUR timer may turn an abort into a verdict. Caught live: Next's
  // prerender pass aborts dynamic fetches (the same mechanism behind the
  // "headers() rejects when the prerender is complete" build noise), the
  // AbortError arrived after 76 ms, and the fail-closed branch below
  // negative-cached "unhealthy" for 10 s — which the real dynamic render
  // then read back and served the title raw. The play page prerenders; the
  // media API route does not, which is why only the page ever went raw.
  let timedOut = false
  let foreignAbort = false
  let queueDetail = null
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, PROBE_TIMEOUT_MS)
    try {
      const res = await fetch(`${origin}/health`, {
        signal: controller.signal,
        cache: 'no-store',
      })
      probe.status = res.status
      if (res.ok) {
        // The public body is liveness + the capability list. An unreadable
        // body still leaves liveness to the status.
        const body = await res.json().catch(() => null)
        features = parseFeatures(body)
        const ceiling = await maxQueued()
        if (ceiling === null) {
          healthy = true
        } else {
          // The queue is behind the transcoder's admin key (it says how many
          // people are watching), so the ceiling reads it there. Unknown is
          // not empty: a ceiling we cannot check sheds, and says why.
          // Imported here so the serve path without a ceiling never loads it.
          const { getTranscoderLoadForOrigin } = await import('./transcoderAdmin')
          const load = await getTranscoderLoadForOrigin(origin)
          if (load.ok) {
            probe.queued = load.queued
            healthy = load.queued <= ceiling
          } else {
            // The probe rides to every player as `jitSkipDetail`, so it gets a
            // slug; the detail (which variable to fix) goes to the log only.
            probe.error = 'queue-unknown'
            queueDetail = load.detail
          }
        }
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (e) {
    healthy = false
    if (e?.name === 'AbortError') {
      foreignAbort = !timedOut
      probe.error = timedOut ? `timeout>${PROBE_TIMEOUT_MS}ms` : 'aborted-by-environment'
    } else {
      probe.error = String(e?.message ?? e)
    }
  }
  probe.ms = Date.now() - started
  probe.ok = healthy
  lastProbe.set(origin, probe)

  if (foreignAbort) {
    // Not a verdict about the transcoder. Do not cache it: the render that
    // was aborted is discarded anyway, and the next real probe must run.
    // Prefer any still-valid prior verdict so a warm process never regresses.
    const prior = cache.get(origin)
    if (prior && prior.expiresAt > Date.now()) return prior.healthy
    return false
  }

  if (!healthy) {
    // This is the moment a title silently becomes a raw file for the next
    // UNHEALTHY_TTL_MS. Loud on purpose.
    log.warn(
      { origin, ...probe, ...(queueDetail ? { queueDetail } : {}) },
      'transcoder health probe failed — serving raw for 10s'
    )
  }

  cache.set(origin, {
    healthy,
    // A shed transcoder is not served, so its list is never read.
    features: healthy ? features : null,
    expiresAt: Date.now() + (healthy ? HEALTHY_TTL_MS : UNHEALTHY_TTL_MS),
  })
  return healthy
}

/**
 * The capability list from the cached verdict for `origin`, without
 * probing. Read it right after `isTranscoderHealthy(origin)` returned true;
 * null when that verdict carried no list or is no longer cached.
 *
 * @param {string} origin
 * @returns {readonly string[]|null}
 */
export function getTranscoderFeatures(origin) {
  const cached = cache.get(origin)
  if (!cached || cached.expiresAt <= Date.now() || !cached.healthy) return null
  return cached.features
}

/** origin -> { startedAt: number, verdict: Promise<boolean> }: the probe isTranscoderHealthyWithin callers share */
const shared = new Map()

/**
 * isTranscoderHealthy for a caller whose own answer must not be held up by it:
 * false when the probe has no verdict `ms` after it began. The probe goes on,
 * and what it finds is cached for the next caller. Everyone who asks meanwhile
 * shares it and its deadline, so a list that asks for one item after another
 * waits once, and lists asked for together send one probe.
 *
 * For callers with something as good to serve instead. They are not given the
 * last verdict, which can be hours old where nobody is watching: a client keeps
 * the links it was handed, so a transcoder that has gone since is worth asking
 * about. Playback asks isTranscoderHealthy itself: a raw file can be worse than
 * a short wait, and a render's probe can be aborted with its prerender, which
 * must not decide for anyone else.
 *
 * @param {string} origin
 * @param {number} ms
 * @returns {Promise<boolean>}
 */
export async function isTranscoderHealthyWithin(origin, ms) {
  const cached = cache.get(origin)
  if (cached && cached.expiresAt > Date.now()) return cached.healthy

  let probe = shared.get(origin)
  if (!probe) {
    const started = { startedAt: Date.now(), verdict: isTranscoderHealthy(origin) }
    shared.set(origin, started)
    void started.verdict.finally(() => {
      if (shared.get(origin) === started) shared.delete(origin)
    })
    probe = started
  }

  const left = probe.startedAt + ms - Date.now()
  if (left <= 0) return false
  let timer
  const tooLate = new Promise((resolve) => {
    timer = setTimeout(resolve, left, false)
  })
  try {
    return await Promise.race([probe.verdict, tooLate])
  } finally {
    clearTimeout(timer)
  }
}

/** Drop cached liveness/capacity decisions after the queue policy changes. */
export function invalidateTranscoderHealthCache() {
  cache.clear()
  shared.clear() // a probe under way was judged by the old policy
}

/** Test hook — clears the module-level cache. */
export function _resetHealthCacheForTests() {
  invalidateTranscoderHealthCache()
}
