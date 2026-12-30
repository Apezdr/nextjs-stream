/**
 * The TMDB ids a library title goes by.
 *
 * A title has its own, `metadata.id`. A show can go by more: TMDB lists some
 * shows that are one series here as a separate series per season, and the media
 * processor's season links (`seasons` in tmdb.config) say which one describes
 * which season. Such a season carries `source: { tmdb_id, season_number }`, so
 * whoever looks up one of those series is looking for this show.
 *
 * Everything that matches a TMDB id to a library title goes by this, so that a
 * search, a saved watchlist item and an add agree on which title it is.
 *
 * Changing what an id means changes people's saved lists. Add the case to
 * __tests__/utils/watchlistLibraryChanges.test.js, and compare every list before
 * and after the change with scripts/checkWatchlists.mongosh.js.
 */

const OWN_ID = 'metadata.id'
const SEASON_ID = 'metadata.seasons.source.tmdb_id'

/** What a query must read for the functions below, by media type. */
export const TMDB_ID_FIELDS = {
  movie: { [OWN_ID]: 1 },
  tv: { [OWN_ID]: 1, [SEASON_ID]: 1 },
}

/**
 * The titles that go by any of these ids.
 * @param {'movie'|'tv'} mediaType
 * @param {number[]} tmdbIds
 */
export function tmdbIdFilter(mediaType, tmdbIds) {
  const own = { [OWN_ID]: { $in: tmdbIds } }
  return mediaType === 'tv' ? { $or: [own, { [SEASON_ID]: { $in: tmdbIds } }] } : own
}

/**
 * The ids of the series a show's seasons are linked to, without its own.
 * @param {Record<string, any>} title - A library document, read with TMDB_ID_FIELDS
 * @returns {number[]}
 */
export function linkedTmdbIds({ metadata }) {
  const ids = new Set((metadata?.seasons ?? []).flatMap((season) => season.source?.tmdb_id ?? []))
  ids.delete(metadata?.id)
  return [...ids]
}

/**
 * Which of these titles each TMDB id means: the title it is the id of, else the
 * show that has it for a season.
 * @template {Record<string, any>} T
 * @param {T[]} titles - Library documents of one media type, read with TMDB_ID_FIELDS
 * @returns {Map<number, T>}
 */
export function titlesByTmdbId(titles) {
  const byId = new Map()
  for (const title of titles) for (const id of linkedTmdbIds(title)) byId.set(id, title)
  for (const title of titles) if (title.metadata?.id) byId.set(title.metadata.id, title)
  return byId
}
