/**
 * Who makes a movie's preview clip: its JIT transcoder, or the media processor.
 * And the address a client cuts its own clips of an episode from, which only a
 * transcoder can serve (episodeClipBaseURL).
 *
 * The media processor makes one file per clip, slowly (an encode can take 30 s
 * on the CPU), and every host has it. A transcoder serves the same moment as a
 * short window of its ordinary stream and has the first segment ready in a few
 * seconds, but it is optional per server, so it is asked only when it can be:
 *
 * - the title has a jitUrl;
 * - the delivery mode is not `off`, nor is the title pinned to `off` (an
 *   episode also by its season or its show);
 * - its transcoder is healthy and advertises every feature a clip needs. Older
 *   ones ignore the parameters they don't know and would answer with the
 *   whole title, which no status code gives away;
 * - for a movie, it did not fail to make this clip when last asked
 *   (leaveClipsToProcessor).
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

const CLIP_FEATURES = [
  'master-clip-window-v1',
  'low-priority-v1',
  'master-video-range-filter-v1',
  'master-min-height-v1',
]

/**
 * The smallest picture a clip is offered in; a shorter title comes at its own
 * height. A television fills most of its screen with the clip, and left to pick
 * from the whole ladder it does not begin with a good one: ExoPlayer guesses
 * 2.4 Mb/s for a connection it has not measured and stays under 70% of that,
 * which is the 144p version, for the first ten seconds or more of a 50 second
 * clip. A connection too slow for 1080p keeps the still picture.
 */
const CLIP_MIN_HEIGHT = 1080

// On globalThis: the warm-up that finds out is loaded by the instrumentation
// hook, and the route that needs to know by its own bundle.
const LEFT = Symbol.for('nextjs-stream.jit.clipsLeftToProcessor')

/**
 * The clips their transcoder was asked for and did not make: all of them, in
 * place of the ones given before. The media processor makes them until the
 * warm-up has seen the transcoder do it (src/lib/clipWarmUp/run.ts keeps the
 * list, and decides when to ask again). There is no expiry here, since time
 * passing says nothing about a clip, and whoever asked next would be the one to
 * find out.
 *
 * Whole URLs, so a title whose window moves (a different cut, with another
 * length) is asked for afresh.
 *
 * @param {Iterable<string>} urls - Clip URLs chooseMovieClip gave with source `transcoder`.
 */
export function leaveClipsToProcessor(urls) {
  globalThis[LEFT] = new Set(urls)
}

/**
 * A window of the title's transcoder stream, as low-priority work: a preview
 * never takes an encoder from someone watching. SDR whatever the source: an
 * HDR clip makes a TV switch modes, and the screen goes black for a moment.
 *
 * @param {string} jitUrl - The title's master playlist; a query it has is kept.
 * @param {{ start: number, end: number }|null} range - Null leaves the window
 *   to the client, which adds `start` and `end` itself.
 */
function transcoderClipUrl(jitUrl, range) {
  const url = new URL(jitUrl)
  url.searchParams.set('range', 'sdr')
  url.searchParams.set('min_height', String(CLIP_MIN_HEIGHT))
  for (const edge of ['start', 'end']) {
    if (range) url.searchParams.set(edge, String(range[edge]))
    else url.searchParams.delete(edge)
  }
  url.searchParams.set('priority', 'low')
  return url
}

/** The title's clip URL when its transcoder can make one, else null. */
async function transcoderClip(media, range, healthWithinMs) {
  if (!media?.videoURL || typeof media.jitUrl !== 'string' || !media.jitUrl) return null

  let url
  try {
    url = transcoderClipUrl(media.jitUrl, range)
  } catch {
    return null // a malformed jitUrl is never served
  }

  if ((await getEffectiveJitServeMode()) === 'off') return null
  if ((await resolveJitOverride(media)) === 'off') return null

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
 * @returns {Promise<{ url: string, source: 'transcoder'|'processor', insteadOf?: string }|null>}
 *   `insteadOf` is the transcoder's URL for a clip left to the processor, for
 *   the warm-up to try again; never for a client. Null when there is no clip to
 *   ask for (generateClipVideoURL).
 */
export async function chooseMovieClip(movie, { healthWithinMs } = {}) {
  const range = clipWindow(movie?.duration)
  const fromTranscoder = range && (await transcoderClip(movie, range, healthWithinMs))
  const left = fromTranscoder !== null && !!globalThis[LEFT]?.has(fromTranscoder)
  if (fromTranscoder && !left) return { url: fromTranscoder, source: 'transcoder' }

  const fromProcessor = generateClipVideoURL(movie, 'movie', movie?.originalTitle || movie?.title, true)
  if (!fromProcessor) return null
  return { url: fromProcessor, source: 'processor', ...(left && { insteadOf: fromTranscoder }) }
}

/**
 * The address a client cuts its own clips of an episode from: it adds `start`
 * and `end`, in seconds on the episode's timeline, and changes nothing else.
 *
 * Only a transcoder has one. The media processor makes a file for each window,
 * which takes longer than anybody waits for a preview and would leave a file
 * behind for each place a viewer stopped at. Without an address the client
 * keeps its still picture.
 *
 * @param {object} episode - A flat episode, jitUrl, jitServeOverride, seasonId
 *   and showId included, before or after applyJitPreference.
 * @param {object} [options]
 * @param {number} [options.healthWithinMs] - As for chooseMovieClip.
 * @returns {Promise<string|null>}
 */
export async function episodeClipBaseURL(episode, { healthWithinMs } = {}) {
  return transcoderClip(episode, null, healthWithinMs)
}
