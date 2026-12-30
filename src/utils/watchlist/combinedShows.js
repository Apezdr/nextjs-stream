import 'server-only'

import clientPromise from '@src/lib/mongodb'
import { TMDB_ID_FIELDS, titlesByTmdbId } from '@src/utils/media/tmdbIds'
import { libraryShowFilter } from '@src/utils/mediaVisibility'
import { REVISION, stamp } from '@src/utils/changes/revisions'
import { watchlistOrderStages } from './listOrder.js'

/**
 * A library show can go by several TMDB ids: its own, and those of the series
 * its seasons are linked to (media/tmdbIds.js). A playlist filled before the
 * link was made can hold two of them, and both then resolve to the one show:
 * two cards with the same id. The phone app keys its list on that id and draws
 * nothing where the first of the two belongs.
 *
 * So a playlist shows such a show once, where the first of its items stands in
 * the playlist's order. The others stay stored, because which series a season is
 * linked to is a setting that can change back, and each is then a title of its
 * own again.
 *
 * Whatever reads, counts, finds, adds, moves or removes items asks here which of
 * them are one show. __tests__/utils/watchlistLibraryChanges.test.js runs every
 * way a list is read against every way the library can change under it: a new
 * way for two ids to mean one title belongs in both.
 */

// Kept until the library is said to have changed (changes/revisions.js), and
// never longer than this: a sync's writes come a moment before it says so
const TTL_MS = 30_000
// Library access id -> { at, library, value }, where value is a promise of the id groups
const cached = new Map()
const MAX_CACHED = 64

async function readCombinedShows(access) {
  const shows = await (await clientPromise)
    .db('Media')
    .collection('FlatTVShows')
    .find(libraryShowFilter(access), { projection: TMDB_ID_FIELDS.tv })
    .toArray()

  // An id that is another show's own is that show's, so a series the library
  // still holds by itself is never taken for a season of this one
  const idsByShow = new Map()
  for (const [tmdbId, show] of titlesByTmdbId(shows)) {
    const key = String(show._id)
    idsByShow.set(key, [...(idsByShow.get(key) ?? []), tmdbId])
  }
  return [...idsByShow.values()].filter((ids) => ids.length > 1)
}

/**
 * The TMDB ids of each show the viewer sees that goes by more than one.
 * @param {import('@src/lib/roles/libraryScope').LibraryAccess} access
 * @returns {Promise<number[][]>}
 */
export function combinedShows(access) {
  const held = cached.get(access.id)
  const library = stamp(REVISION.LIBRARY)
  if (held && held.library === library && Date.now() - held.at < TTL_MS) return held.value

  const value = readCombinedShows(access)
  cached.delete(access.id)
  cached.set(access.id, { at: Date.now(), library, value })
  if (cached.size > MAX_CACHED) cached.delete(cached.keys().next().value)
  // A failed read is not an answer: the next caller asks again
  value.catch(() => {
    if (cached.get(access.id)?.value === value) cached.delete(access.id)
  })
  return value
}

/** Has the next caller ask the library again: a read found the kept answer out of date. */
export function forgetCombinedShows() {
  cached.clear()
}

// An item saved as any of these ids, stored as a number or, in some older items, as a string
const savedAsAnyOf = (tmdbIds) => ({ mediaType: 'tv', tmdbId: { $in: [...tmdbIds, ...tmdbIds.map(String)] } })

/**
 * Matches a title's items saved under another TMDB id of the same show. Null
 * for a title that has no other.
 * @param {{ mediaType?: string, tmdbId?: number|string|null }} title
 * @param {import('@src/lib/roles/libraryScope').LibraryAccess} access
 */
export async function savedAsSameShow({ mediaType, tmdbId }, access) {
  if (mediaType !== 'tv' || tmdbId == null) return null
  const ids = (await combinedShows(access)).find((show) => show.includes(Number(tmdbId)))
  return ids ? savedAsAnyOf(ids.filter((id) => id !== Number(tmdbId))) : null
}

/**
 * The items matching `filter` that repeat a show an earlier item of the same
 * playlist stands for. No read at all while no show goes by more than one id.
 * @param {import('mongodb').Collection} collection - Watchlist
 * @param {Object} filter - One playlist's items, or several playlists'
 * @param {import('@src/lib/roles/libraryScope').LibraryAccess} access
 * @param {{ stages: Object[], collation: Object|null }} [order] - The playlist's order (listOrder.js), which decides
 *   which item is the show's card. A count comes out the same in any
 * @returns {Promise<any[]>} Their _ids
 */
export async function repeatedShowItems(collection, filter, access, order = watchlistOrderStages({ sortBy: 'dateAdded', sortOrder: 'desc' })) {
  if (filter.mediaType === 'movie') return []
  const shows = await combinedShows(access)
  if (shows.length === 0) return []

  const items = await collection
    .aggregate(
      [{ $match: { ...filter, ...savedAsAnyOf(shows.flat()) } }, ...order.stages, { $project: { playlistId: 1, tmdbId: 1 } }],
      order.collation ? { collation: order.collation } : {}
    )
    .toArray()

  const showOf = new Map(shows.flatMap((ids, show) => ids.map((tmdbId) => [tmdbId, show])))
  const shown = new Set()
  const repeats = []
  for (const item of items) {
    const show = showOf.get(Number(item.tmdbId))
    if (show === undefined) continue
    const key = `${item.playlistId}:${show}`
    if (shown.has(key)) repeats.push(item._id)
    else shown.add(key)
  }
  return repeats
}
