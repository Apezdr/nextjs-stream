/**
 * Who makes a movie's preview clip: its JIT transcoder, or the media processor.
 * And the address a client cuts its own clips of an episode from
 * (episodeClipBaseURL), which either can serve.
 *
 * The media processor makes a movie's clip as one file, slowly (an encode can
 * take 30 s on the CPU), and every host has it. A transcoder serves the same
 * moment as a short window of its ordinary stream, or as one file sent while it
 * is made, and has the first of it ready in a few seconds, but it is optional
 * per server, so it is asked only when it can be:
 *
 * - the title has a jitUrl;
 * - the delivery mode is not `off`, nor is the title pinned to `off` (an
 *   episode also by its season or its show);
 * - its transcoder is healthy and advertises every feature a clip needs. Older
 *   ones ignore the parameters they don't know and would answer a window with
 *   the whole title, which no status code gives away;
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

import { generateClipVideoURL, processorClipAddress } from '@src/utils/auth_utils'
import { clipWindow } from '@src/utils/clipWindow'
import { getTranscoderFeatures, isTranscoderHealthy, isTranscoderHealthyWithin } from './health'
import { resolveJitOverride } from './overrides'
import { getEffectiveJitServeMode } from './preference'
import { getCachedJitServeSettings } from './serveSettings'

/** What a transcoder needs for a movie's clip: a window of the title's stream. */
const WINDOW_FEATURES = [
  'master-clip-window-v1',
  'low-priority-v1',
  'master-video-range-filter-v1',
  'master-min-height-v1',
]

/** And for an episode's: the clip as one file. */
const FILE_FEATURES = ['clip-file-v1', 'low-priority-v1']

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
 * @param {URL} master - The title's master playlist; a query it has is kept.
 * @param {{ start: number, end: number }} range
 */
function windowUrl(master, range) {
  const url = new URL(master)
  url.searchParams.set('range', 'sdr')
  url.searchParams.set('min_height', String(CLIP_MIN_HEIGHT))
  url.searchParams.set('start', String(range.start))
  url.searchParams.set('end', String(range.end))
  url.searchParams.set('priority', 'low')
  return url
}

/**
 * The transcoder's clip file of the title, low-priority too, with `start` and
 * `end` left to the client. It is always SDR and at most 1080p. Null for a link
 * that is not a master playlist, which has no clip file beside it.
 *
 * @param {URL} master - The title's master playlist.
 */
function clipFileUrl(master) {
  if (!master.pathname.endsWith('/master.m3u8')) return null
  const url = new URL('clip.mp4', master) // the playlist's own query says nothing about a file
  url.searchParams.set('priority', 'low')
  return url
}

/**
 * The title's clip URL when its transcoder can make one, else null.
 *
 * @param {object} media - A flat movie or episode.
 * @param {(master: URL) => URL|null} toClip
 * @param {string[]} needs - The features its transcoder must advertise.
 * @param {number} [healthWithinMs]
 */
async function transcoderClip(media, toClip, needs, healthWithinMs) {
  if (!media?.videoURL || typeof media.jitUrl !== 'string' || !media.jitUrl) return null

  let url
  try {
    url = toClip(new URL(media.jitUrl))
  } catch {
    return null // a malformed jitUrl is never served
  }
  if (!url) return null

  if ((await getEffectiveJitServeMode()) === 'off') return null
  if ((await resolveJitOverride(media)) === 'off') return null

  const healthy = healthWithinMs ? isTranscoderHealthyWithin(url.origin, healthWithinMs) : isTranscoderHealthy(url.origin)
  if (!(await healthy)) return null
  // From the verdict just returned, so the list is this transcoder's
  const features = getTranscoderFeatures(url.origin)
  if (!features || !needs.every((feature) => features.includes(feature))) return null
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
  const fromTranscoder = range && (await transcoderClip(movie, (master) => windowUrl(master, range), WINDOW_FEATURES, healthWithinMs))
  const left = fromTranscoder !== null && !!globalThis[LEFT]?.has(fromTranscoder)
  if (fromTranscoder && !left) return { url: fromTranscoder, source: 'transcoder' }

  const fromProcessor = generateClipVideoURL(movie, 'movie', movie?.originalTitle || movie?.title, true)
  if (!fromProcessor) return null
  return { url: fromProcessor, source: 'processor', ...(left && { insteadOf: fromTranscoder }) }
}

/**
 * The address a client cuts its own clips of an episode from: it adds `start`
 * and `end`, in seconds on the episode's timeline, changes nothing else, and is
 * answered with one MP4 that can be played while it is being made.
 *
 * A file and not a window like the movie's: nobody can know the viewer's moment
 * beforehand, so nothing is made ahead of time and the wait for the first
 * picture is what counts. A window takes several requests, each after the last,
 * and an encode of every size.
 *
 * The transcoder's, when it can make one. Else the media processor's, where the
 * admin has turned that on (Settings, "Episode Previews"): it converts HDR on
 * the CPU, which not every server has to spare. Its clip may begin up to five
 * seconds early, and is otherwise the same to a client. Without either there is
 * no address, and the client keeps its still picture.
 *
 * @param {object} episode - A flat episode, jitUrl, jitServeOverride, seasonId
 *   and showId included, before or after applyJitPreference.
 * @param {object} options
 * @param {string} options.showTitle - The show's originalTitle
 * @param {number} [options.healthWithinMs] - As for chooseMovieClip.
 * @returns {Promise<string|null>}
 */
export async function episodeClipBaseURL(episode, { showTitle, healthWithinMs }) {
  const fromTranscoder = await transcoderClip(episode, clipFileUrl, FILE_FEATURES, healthWithinMs)
  if (fromTranscoder) return fromTranscoder

  if (!episode?.videoURL || !(await getCachedJitServeSettings())?.episodeClipsFromProcessor) return null
  let address
  try {
    address = processorClipAddress(episode, 'tv', showTitle)
  } catch {
    return null // its server is no longer configured: no preview, and the list it is in goes out
  }
  // The processor has no priorities. The query is there so that both addresses
  // have one, and a client that adds `&start=` is right about either.
  return address && `${address}/clip.mp4?priority=low`
}
