import 'server-only'

import clientPromise from '@src/lib/mongodb'
import { TMDB_ID_FIELDS, titlesByTmdbId } from '@src/utils/media/tmdbIds'
import { libraryShowFilter } from '@src/utils/mediaVisibility'

/**
 * A library show can go by several TMDB ids: its own, and those of the series
 * its seasons are linked to (media/tmdbIds.js). A playlist filled before the
 * link was made can hold two of them, and both then resolve to the one show:
 * two cards with the same id. The phone app keys its list on that id and draws
 * nothing where the first of the two belongs.
 *
 * So a playlist shows such a show once, as the item added last. The others stay
 * stored, because which series a season is linked to is a setting that can
 * change back, and each is then a title of its own again.
 */

const TTL_MS = 30_000
// Library access id -> { at, value }, where value is a promise of the id groups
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
  if (held && Date.now() - held.at < TTL_MS) return held.value

  const value = readCombinedShows(access)
  cached.delete(access.id)
  cached.set(access.id, { at: Date.now(), value })
  if (cached.size > MAX_CACHED) cached.delete(cached.keys().next().value)
  // A failed read is not an answer: the next caller asks again
  value.catch(() => {
    if (cached.get(access.id)?.value === value) cached.delete(access.id)
  })
  return value
}

/** Matches an item saved as any of these ids, stored as a number or, in some older items, as a string. */
export function savedAsAnyOf(tmdbIds) {
  return { mediaType: 'tv', tmdbId: { $in: [...tmdbIds, ...tmdbIds.map(String)] } }
}

/**
 * The items that repeat a show another item of the same playlist already
 * stands for: all but the one added last.
 * @param {Array<{ _id: any, playlistId: any, tmdbId?: number|string|null }>} items - TV items, newest first
 * @param {number[][]} shows - combinedShows()
 * @returns {any[]} Their _ids
 */
export function repeatedShowItems(items, shows) {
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
