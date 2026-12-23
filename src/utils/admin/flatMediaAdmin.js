/**
 * Admin media data-access layer (flat collections).
 *
 * Read-only helpers powering the modernized /admin/media interface. These run
 * on the server (RSC / route handlers) and read the modern flat collections
 * (FlatMovies, FlatTVShows, FlatSeasons, FlatEpisodes) — never the deprecated
 * nested Media.Movies / Media.TV collections.
 *
 * Loads for the editors, which reuse getFlatRequestedMedia (full-document
 * reads). The list of titles is src/lib/adminLibrary/titles.ts.
 */

import clientPromise from '@src/lib/mongodb'
import { ObjectId } from 'mongodb'
import { getFlatRequestedMedia } from '@src/utils/flatDatabaseUtils'
import { FULL_LIBRARY } from '@src/lib/roles/libraryScope'

const DB_NAME = 'Media'

/**
 * Full movie document for the editor. Reuses getFlatRequestedMedia, which
 * returns the raw doc (including lockedFields, *Source, captionURLs, etc.)
 * with _id stringified.
 * @returns {Promise<Object|null>}
 */
export async function getAdminMovie(id) {
  if (!id) throw new Error('getAdminMovie: id is required')
  // The editor is the admin's: the whole library
  return getFlatRequestedMedia({ access: FULL_LIBRARY, type: 'movie', id })
}

/**
 * Full TV show document for the editor: show + seasons (via
 * getFlatRequestedMedia) with each season's episodes attached from
 * FlatEpisodes. All ObjectIds are stringified for client serialization.
 * @returns {Promise<Object|null>}
 */
export async function getAdminTVShow(id) {
  if (!id) throw new Error('getAdminTVShow: id is required')

  const show = await getFlatRequestedMedia({ access: FULL_LIBRARY, type: 'tv', id })
  if (!show) return null

  const client = await clientPromise
  const showObjectId = new ObjectId(show._id)
  const episodeDocs = await client
    .db(DB_NAME)
    .collection('FlatEpisodes')
    .find({ showId: showObjectId })
    .sort({ seasonNumber: 1, episodeNumber: 1 })
    .toArray()

  const episodesBySeason = new Map()
  for (const ep of episodeDocs) {
    const episode = {
      ...ep,
      _id: ep._id.toString(),
      showId: ep.showId ? ep.showId.toString() : null,
      seasonId: ep.seasonId ? ep.seasonId.toString() : null,
    }
    const list = episodesBySeason.get(ep.seasonNumber) || []
    list.push(episode)
    episodesBySeason.set(ep.seasonNumber, list)
  }

  show.seasons = (show.seasons || []).map((season) => ({
    ...season,
    episodes: episodesBySeason.get(season.seasonNumber) || [],
  }))

  return show
}
