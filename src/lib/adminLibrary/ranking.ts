// src/lib/adminLibrary/ranking.ts
// Which titles the Library page suggests removing, and in what order. Pure: the
// facts come from titles.ts.
//
// A title is suggested unless something protects it (protectedBecause). The
// order weighs how little anyone would miss it (removalScore, 0 to 100) against
// how much space it gives back, so a huge title nobody watched comes first and
// a small one far down, however unloved.
import type { LibraryTitle } from './types'

const DAY_MS = 24 * 60 * 60 * 1000

/** A title watched this recently is never suggested. */
export const WATCHED_PROTECTS_DAYS = 180
/** A title this new is never suggested: nobody has had time to watch it. */
export const NEW_PROTECTS_DAYS = 90

export type Protection = 'kept' | 'new' | 'watched' | 'watchlist'

const daysSince = (at: number, now: number) => (now - at) / DAY_MS
const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1)

/** Why a title is not suggested, or null when it may be. The first reason wins. */
export function protectedBecause(title: LibraryTitle, now: number): Protection | null {
  if (title.kept) return 'kept'
  // No known date reads as new: a title is only suggested on what is known about it
  if (title.addedAt === null || daysSince(title.addedAt, now) < NEW_PROTECTS_DAYS) return 'new'
  if (title.lastWatchedAt !== null && daysSince(title.lastWatchedAt, now) < WATCHED_PROTECTS_DAYS) return 'watched'
  if (title.onWatchlist) return 'watchlist'
  return null
}

// A rating from few votes is pulled towards this average, as if it had this many votes for it
const AVERAGE_RATING = 6.5
const AVERAGE_VOTES = 50

/**
 * How little a title would be missed, 0 to 100:
 * - up to 60 for not being watched. Never watched counts in full after a year
 *   here; watched counts in full after two years, less 5 for each viewer beyond
 *   the first (20 at most)
 * - up to 25 for its rating: none at 8 and over, all of it at 5 and under
 * - up to 15 for its size per hour, all of it from 20 GB
 */
export function removalScore(title: LibraryTitle, now: number): number {
  const age = title.addedAt === null ? 0 : daysSince(title.addedAt, now)
  const unwatched =
    title.lastWatchedAt === null
      ? 60 * clamp01(age / 365)
      : Math.max(0, 55 * clamp01(daysSince(title.lastWatchedAt, now) / 730) - 5 * Math.min(title.viewers - 1, 4))

  const votes = title.votes ?? 0
  const rating = ((title.rating || AVERAGE_RATING) * votes + AVERAGE_RATING * AVERAGE_VOTES) / (votes + AVERAGE_VOTES)
  const poorlyRated = 25 * clamp01((8 - rating) / 3)

  const heavy = title.hours > 0 ? 15 * clamp01(title.bytes / 1e9 / title.hours / 20) : 0
  return unwatched + poorlyRated + heavy
}

export interface Suggestion {
  title: LibraryTitle
  /** What removing it gives back on the drive that is short of room. */
  freesBytes: number
}

export interface Suggestions {
  suggestions: Suggestion[]
  /** How many titles each protection held back. */
  notSuggested: Record<Protection, number>
}

/**
 * Every title that may be suggested, best first.
 *
 * @param serverId - The server whose drive needs room: only what a title has
 *   stored there counts. Null when no file server reported a drive: all of it.
 */
export function suggestRemovals(titles: LibraryTitle[], serverId: string | null, now: number): Suggestions {
  const notSuggested: Record<Protection, number> = { kept: 0, new: 0, watched: 0, watchlist: 0 }
  const ranked: Array<Suggestion & { rank: number }> = []
  for (const title of titles) {
    if (title.deleted) continue
    const freesBytes = serverId === null ? title.bytes : (title.bytesByServer[serverId] ?? 0)
    if (freesBytes <= 0) continue
    const why = protectedBecause(title, now)
    if (why) {
      notSuggested[why] += 1
      continue
    }
    ranked.push({ title, freesBytes, rank: (removalScore(title, now) / 100) ** 3 * freesBytes })
  }
  ranked.sort((a, b) => b.rank - a.rank || a.title.key.localeCompare(b.title.key))
  return { suggestions: ranked.map(({ title, freesBytes }) => ({ title, freesBytes })), notSuggested }
}
