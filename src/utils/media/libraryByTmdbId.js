import clientPromise from '@src/lib/mongodb'
import { getFullImageUrl } from '@src/utils'
import { mediaLinkParam } from '@src/utils/media/urlParser'
import { TMDB_ID_FIELDS, titlesByTmdbId, tmdbIdFilter } from '@src/utils/media/tmdbIds'
import { libraryMovieFilter, libraryShowFilter } from '@src/utils/mediaVisibility'
import { assertLibraryAccess } from '@src/lib/roles/libraryScope'

/** The most titles one lookup may ask about: a few pages of TMDB search results. */
export const LIBRARY_LOOKUP_MAX = 100

const COLLECTIONS = { movie: 'FlatMovies', tv: 'FlatTVShows' }
const IN_LIBRARY = { movie: libraryMovieFilter, tv: libraryShowFilter }

/**
 * Which of these TMDB titles the library holds: a title is in the library when
 * a web-visible movie or show in the caller's scope goes by its TMDB id
 * (media/tmdbIds.js; one outside it is offered as TMDB-only). That is
 * the rule the watchlist uses to resolve a saved item to library media
 * (watchlist/mediaResolver.js), so a title found here is the one an add
 * resolves to. TMDB ids repeat across movies and TV, so each item names its type.
 *
 * Each match names the id that was asked about, `tmdbId`, and the library
 * title's own, `libraryTmdbId`. They differ for a series that is a season of a
 * library show.
 *
 * @param {Array<{ tmdbId: number, mediaType: 'movie'|'tv' }>} items
 * @param {import('@src/lib/roles/libraryScope').LibraryAccess} access - The caller's library access
 * @returns {Promise<Array<{ tmdbId: number, libraryTmdbId: number, mediaType: string, id: string, title: string, posterURL: string|null, link: string|null }>>}
 */
export async function findLibraryTitlesByTmdbId(items, access) {
  assertLibraryAccess(access)
  const idsByType = { movie: new Set(), tv: new Set() }
  for (const { tmdbId, mediaType } of items) idsByType[mediaType].add(tmdbId)

  const db = (await clientPromise).db('Media')
  const found = await Promise.all(
    Object.entries(idsByType)
      .filter(([, ids]) => ids.size > 0)
      .map(async ([mediaType, ids]) => {
        const docs = await db
          .collection(COLLECTIONS[mediaType])
          .find(
            { $and: [tmdbIdFilter(mediaType, [...ids]), IN_LIBRARY[mediaType](access)] },
            { projection: { _id: 1, title: 1, originalTitle: 1, posterURL: 1, ...TMDB_ID_FIELDS[mediaType], 'metadata.poster_path': 1 } }
          )
          .toArray()
        return [...titlesByTmdbId(docs)].filter(([tmdbId]) => ids.has(tmdbId)).map(([tmdbId, doc]) => ({
          tmdbId,
          libraryTmdbId: doc.metadata.id,
          mediaType,
          id: doc._id.toString(),
          title: doc.title,
          posterURL: doc.posterURL || getFullImageUrl(doc.metadata?.poster_path) || null,
          link: mediaLinkParam(doc),
        }))
      })
  )
  return found.flat()
}
