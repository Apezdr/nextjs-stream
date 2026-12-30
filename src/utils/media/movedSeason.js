/**
 * Where a season is listed now, for a link to the show folder it is stored in.
 *
 * A season can be listed with another show than its folder's (the file
 * server's season folders). Its own show has it no more, and is gone when it
 * was the last one, but links made before (a notification, a bookmark) still
 * name it. The files did not move, so an episode's file URL says which folder
 * it is in.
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
  // The page takes "2" and "Season 2"; a season's folder may say more than its number
  const number = season == null ? '\\d+' : `0*${parseInt(String(season).replace('Season ', ''), 10)}`
  const client = await clientPromise
  // Reads the whole collection (no index helps with a URL's middle), so only
  // for a show or season that was not found.
  // library-scope: the caller looks the show up again with the viewer's access
  return client
    .db('Media')
    .collection('FlatEpisodes')
    .findOne(
      { videoURL: { $regex: `/tv/${escapeRegExp(encodeURIComponent(folder))}/Season%20${number}(?!\\d)[^/]*/` } },
      { projection: { _id: 0, showId: 1, seasonNumber: 1 }, sort: { seasonNumber: 1 } }
    )
}
