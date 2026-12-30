/**
 * Where a season is listed now, for a link to the show folder it is stored in.
 *
 * A season can be listed with another show than its folder's (the file
 * server's season folders). The folder is no show of its own then, and links
 * made before (a notification, a bookmark) name a show that is gone. Its files
 * did not move, so an episode's file URL still says which folder it came from.
 */

import clientPromise from '@src/lib/mongodb'

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * @param {string} folder - The show folder an old link names
 * @param {string|number} [season] - The season in that folder; the first one it has when not given
 * @returns {Promise<{showId: import('mongodb').ObjectId, seasonNumber: number} | null>} null when
 *   nothing in the library is stored there
 */
export async function findSeasonFromFolder(folder, season) {
  const inFolder = season == null ? '\\d+' : `0*${Number(season)}`
  const client = await clientPromise
  // Reads the whole collection (no index helps with a URL's middle), so only
  // for a show that was not found.
  // library-scope: the caller looks the show up again with the viewer's access
  return client
    .db('Media')
    .collection('FlatEpisodes')
    .findOne(
      { videoURL: { $regex: `/tv/${escapeRegExp(encodeURIComponent(folder))}/Season%20${inFolder}/` } },
      { projection: { _id: 0, showId: 1, seasonNumber: 1 }, sort: { seasonNumber: 1 } }
    )
}
