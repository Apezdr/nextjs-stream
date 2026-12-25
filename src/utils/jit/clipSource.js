/**
 * Who makes a movie's preview clip: its JIT transcoder, or the media processor.
 *
 * The media processor makes one file per clip, slowly (an encode can take 30 s
 * on the CPU), and every host has it. A transcoder serves the same moment as a
 * short window of its ordinary stream and has the first segment ready in a few
 * seconds, but it is optional per server, so it is asked only when it can be:
 *
 * - the movie has a jitUrl;
 * - the delivery mode is not `off`, nor is the movie pinned to `off`;
 * - its transcoder is healthy and advertises every feature a clip needs. Older
 *   ones ignore the parameters they don't know and would answer with the
 *   whole title, which no status code gives away;
 * - it has not refused this clip lately (rememberRefusedClip).
 *
 * Two tests playback makes (preference.js) don't apply to a clip:
 *
 * - `rescue` serves the transcoder only when the browser can't play the file.
 *   Nobody is handed the file here: a clip is made either way, and the mode
 *   would only pick the slower maker.
 * - `jitEligible: false` means playing the title through the transcoder loses
 *   something, such as an audio language. That matters over a whole film, not
 *   over 50 seconds of preview.
 */

import { generateClipVideoURL } from '@src/utils/auth_utils'
import { clipWindow } from '@src/utils/clipWindow'
import { getTranscoderFeatures, isTranscoderHealthy, isTranscoderHealthyWithin } from './health'
import { resolveJitOverride } from './overrides'
import { getEffectiveJitServeMode } from './preference'

const CLIP_FEATURES = ['master-clip-window-v1', 'low-priority-v1', 'master-video-range-filter-v1']

/** How long a refused clip stays with the media processor before the transcoder is asked again. */
export const REFUSED_FOR_MS = 24 * 60 * 60 * 1000

/** Far above what the banners of every scope hold; the oldest refusal goes first. */
const MAX_REFUSED = 500

// On globalThis: the warm-up that learns of a refusal is loaded by the
// instrumentation hook, and the route that needs to know by its own bundle.
const REFUSED = Symbol.for('nextjs-stream.jit.refusedClips')

/** @returns {Map<string, number>} transcoder clip URL -> when it was refused */
function refusedClips() {
  return (globalThis[REFUSED] ??= new Map())
}

/**
 * The transcoder answered this clip's master with a refusal that asking again
 * won't change. Keyed on the whole URL, so a title whose window moves (a
 * different cut, with another length) is asked for afresh. In memory only: a
 * restart asks once more, and the warm-up finds out again.
 *
 * @param {string} url - A clip URL chooseMovieClip gave with source `transcoder`.
 */
export function rememberRefusedClip(url, now = Date.now()) {
  const refused = refusedClips()
  refused.delete(url)
  refused.set(url, now)
  if (refused.size > MAX_REFUSED) refused.delete(refused.keys().next().value)
}

function isRefused(url, now = Date.now()) {
  const refusedAt = refusedClips().get(url)
  if (refusedAt === undefined) return false
  if (now - refusedAt < REFUSED_FOR_MS) return true
  refusedClips().delete(url)
  return false
}

/**
 * A window of the title's transcoder stream, as low-priority work: a preview
 * never takes an encoder from someone watching. SDR whatever the source: an
 * HDR clip makes a TV switch modes, and the screen goes black for a moment.
 *
 * @param {string} jitUrl - The title's master playlist; a query it has is kept.
 */
function transcoderClipUrl(jitUrl, { start, end }) {
  const url = new URL(jitUrl)
  url.searchParams.set('range', 'sdr')
  url.searchParams.set('start', String(start))
  url.searchParams.set('end', String(end))
  url.searchParams.set('priority', 'low')
  return url
}

async function transcoderClip(movie, healthWithinMs) {
  if (!movie?.videoURL || typeof movie.jitUrl !== 'string' || !movie.jitUrl) return null
  const range = clipWindow(movie.duration)
  if (!range) return null

  let url
  try {
    url = transcoderClipUrl(movie.jitUrl, range)
  } catch {
    return null // a malformed jitUrl is never served
  }

  if ((await getEffectiveJitServeMode()) === 'off') return null
  if ((await resolveJitOverride(movie)) === 'off') return null
  if (isRefused(url.href)) return null

  const healthy = healthWithinMs ? isTranscoderHealthyWithin(url.origin, healthWithinMs) : isTranscoderHealthy(url.origin)
  if (!(await healthy)) return null
  // From the verdict just returned, so the list is this transcoder's
  const features = getTranscoderFeatures(url.origin)
  if (!features || !CLIP_FEATURES.every((feature) => features.includes(feature))) return null
  return url.href
}

/**
 * A movie's preview clip and who serves it. The transcoder's health is cached
 * per origin, so choose for a list one movie at a time: the first may probe it,
 * and the rest read the answer.
 *
 * @param {object} movie - A flat movie, jitUrl and jitServeOverride included.
 * @param {object} [options]
 * @param {number} [options.healthWithinMs] - For a caller with somebody
 *   waiting: a transcoder that has not said how it is by then doesn't make the
 *   clip (isTranscoderHealthyWithin).
 * @returns {Promise<{ url: string, source: 'transcoder'|'processor' }|null>}
 *   Null when there is no clip to ask for (generateClipVideoURL).
 */
export async function chooseMovieClip(movie, { healthWithinMs } = {}) {
  const fromTranscoder = await transcoderClip(movie, healthWithinMs)
  if (fromTranscoder) return { url: fromTranscoder, source: 'transcoder' }

  const fromProcessor = generateClipVideoURL(movie, 'movie', movie?.originalTitle || movie?.title, true)
  return fromProcessor ? { url: fromProcessor, source: 'processor' } : null
}
