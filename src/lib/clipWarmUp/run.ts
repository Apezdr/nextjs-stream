// src/lib/clipWarmUp/run.ts
// Makes the TV banner's clips before anyone sees them. The TV app gives a clip
// ten seconds to become playable and then moves on, and a clip nobody has asked
// for yet can take longer than that. So the server asks for the clips itself
// (schedule.ts says when), as the app would, one at a time: for a movie that
// has just reached a banner, that makes the clip; for the others it is a use,
// which is what keeps a clip from being deleted.
//
// Both services drop a clip that is not used: the transcoder after seven days,
// the media processor after thirty, or after a day when the clip is a copy of
// the original. Runs are hours apart, so even a copy outlives a few missed ones.
//
// Nothing is made unless something was played lately in the app on a TV
// (record.ts tvInUse): only the TV app's banner plays these clips.
import { createLogger } from '@src/lib/logger'
import { userQueries } from '@src/lib/userQueries'
import { libraryAccessFor } from '@src/lib/roles/libraryAccess'
import type { LibraryAccess } from '@src/lib/roles/libraryScope'
import { queryBannerMovies } from '@src/utils/flatDatabaseUtils'
import { chooseMovieClip, rememberRefusedClip } from '@src/utils/jit/clipSource'
import { makeClip, type Clip, type Outcome } from './makeClip'
import { LeaseLost, clipKey, takeWork, type HeldWork } from './record'

const log = createLogger('ClipWarmUp')

/**
 * A clip asked for this recently is left alone, so a run after a sync only
 * makes what is new. Shorter than the time between heartbeats (schedule.ts),
 * so each of those asks for every clip.
 */
export const FRESH_FOR_MS = 3 * 60 * 60_000

/** Five banners with no movie in common. Past it, the clips never asked for go first, then the ones asked for longest ago. */
export const MAX_CLIPS_PER_RUN = 40

export type WarmUpSummary = {
  /** Why nothing was looked at: no TV has the app in use, or another run has the work */
  skipped: 'no-tv' | 'held' | null
  /** Clips asked for in full */
  made: number
  /** Clips an earlier run asked for lately */
  fresh: number
  /** Clips that could not be made; asked for again once no longer fresh */
  failed: number
  /** Clips left for the next run: the transcoder was busy, or this run had enough */
  left: number
}

interface BannerMovie {
  id: string
}

const messageOf = (error: unknown) => (error as Error)?.message ?? String(error)

/**
 * The library accesses the banner is asked for with: one per scope held by
 * somebody who can sign in, most people first.
 */
async function accessesInUse(): Promise<LibraryAccess[]> {
  const users = await userQueries.find({ approved: { $ne: false } }, { role: 1, roles: 1 })
  const inUse = new Map<string, { access: LibraryAccess; holders: number }>()
  for (const user of users) {
    const access = await libraryAccessFor(user)
    const entry = inUse.get(access.id) ?? { access, holders: 0 }
    entry.holders += 1
    inUse.set(access.id, entry)
  }
  return [...inUse.values()].sort((a, b) => b.holders - a.holders).map(({ access }) => access)
}

/**
 * Every movie on somebody's banner, once. Read from the database, not through
 * cache/bannerData.js: 'use cache' needs a request, and there is none here.
 */
async function bannerMovies(): Promise<{ movies: BannerMovie[]; complete: boolean }> {
  const movies = new Map<string, BannerMovie>()
  let complete = true
  for (const access of await accessesInUse()) {
    try {
      for (const movie of (await queryBannerMovies(access)) as BannerMovie[]) {
        if (!movies.has(movie.id)) movies.set(movie.id, movie)
      }
    } catch (error) {
      complete = false
      log.error({ scope: access.id, error: messageOf(error) }, 'Could not read a banner; its clips wait for the next run')
    }
  }
  return { movies: [...movies.values()], complete }
}

/** What the TV app would be given for the movie now, or null: one movie that can't be read doesn't end the run. */
async function clipOf(movie: BannerMovie): Promise<Clip | null> {
  try {
    return (await chooseMovieClip(movie)) as Clip | null
  } catch (error) {
    log.warn({ movieId: movie.id, error: messageOf(error) }, 'Could not tell where a banner clip comes from')
    return null
  }
}

async function warmUp(work: HeldWork, wait: (ms: number) => Promise<void>, summary: WarmUpSummary) {
  const { movies, complete } = await bannerMovies()

  const onBanners = new Set<string>()
  const due: Array<{ movie: BannerMovie; askedAt: number }> = []
  const now = Date.now()
  for (const movie of movies) {
    const clip = await clipOf(movie)
    if (!clip) continue
    const key = clipKey(clip.url)
    onBanners.add(key)
    const askedAt = work.askedAt(key)
    if (now - askedAt < FRESH_FOR_MS) summary.fresh += 1
    else due.push({ movie, askedAt })
  }
  due.sort((a, b) => a.askedAt - b.askedAt)

  if (due.length > MAX_CLIPS_PER_RUN) {
    summary.left += due.length - MAX_CLIPS_PER_RUN
    log.warn({ due: due.length, limit: MAX_CLIPS_PER_RUN }, 'More banner clips than one run makes; the rest wait for the next')
  }

  /** The origins of the transcoders with no room for clips: their others are not asked for in this run. */
  const busy = new Set<string>()
  const clipContext = { keep: () => work.keep(), wait }

  // Chosen again as its turn comes: a run can take a while, and a transcoder
  // can go away meanwhile. What the TV app would be given is what is made
  const make = async (movie: BannerMovie): Promise<Outcome | null> => {
    const clip = await clipOf(movie)
    if (!clip) return null
    const transcoder = clip.source === 'transcoder' ? new URL(clip.url).origin : null
    if (transcoder && busy.has(transcoder)) return { result: 'busy' }

    const outcome = await makeClip(clip, clipContext)
    if (outcome.result === 'refused') {
      rememberRefusedClip(clip.url)
      log.info({ movieId: movie.id, detail: outcome.detail }, 'The transcoder refused a banner clip; the media processor makes it')
      // Remembered, so this is the processor's
      return make(movie)
    }
    if (transcoder && outcome.result === 'busy') {
      busy.add(transcoder)
      return outcome
    }
    // Asked for, whatever came of it: one that fails is not tried again after every sync
    const key = clipKey(clip.url)
    onBanners.add(key)
    await work.noteAsked(key)
    if (outcome.result === 'failed') {
      log.warn({ movieId: movie.id, source: clip.source, detail: outcome.detail }, 'A banner clip could not be made')
    }
    return outcome
  }

  for (const { movie } of due.slice(0, MAX_CLIPS_PER_RUN)) {
    const outcome = await make(movie)
    if (outcome?.result === 'made') summary.made += 1
    else if (outcome?.result === 'failed') summary.failed += 1
    else if (outcome?.result === 'busy') summary.left += 1
  }

  return complete ? onBanners : undefined
}

const pause = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref?.())

/**
 * One run. Never throws: what fails is logged (ids and counts, never a title)
 * and left for the next one.
 */
export async function runClipWarmUp({ wait = pause } = {}): Promise<WarmUpSummary> {
  const summary: WarmUpSummary = { skipped: null, made: 0, fresh: 0, failed: 0, left: 0 }
  const startedAt = Date.now()
  try {
    const work = await takeWork()
    if (work === 'no-tv' || work === 'held') return { ...summary, skipped: work }

    let onBanners: Set<string> | undefined
    try {
      onBanners = await warmUp(work, wait, summary)
    } finally {
      await work.release(onBanners)
    }
  } catch (error) {
    if (error instanceof LeaseLost) log.warn('Another process took over the clip warm-up; this one stopped')
    else log.error({ error: messageOf(error) }, 'The clip warm-up stopped; the next run takes it up')
  }
  if (summary.made > 0 || summary.failed > 0 || summary.left > 0) {
    log.info({ ...summary, ms: Date.now() - startedAt }, 'Banner clips made ready')
  }
  return summary
}
