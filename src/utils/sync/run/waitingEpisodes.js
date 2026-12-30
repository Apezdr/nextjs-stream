/**
 * Episodes that have left their place but have not arrived at the new one.
 *
 * An episode that changes place gets a copy of its document there, from the one
 * it had (domain/tv/EpisodeSyncService bringMovedEpisodes), and cleanup removes
 * the old one in the same run. When the new place's pass fails before the copy
 * is made, the old document is all there is: deleting it would lose when the
 * episode entered the library and what an admin wrote or locked. So cleanup
 * leaves its show alone until a later run has made the copy.
 *
 * It asks the database whether the copy is there, not whether the pass
 * reported a failure: a show that fails on every run then holds up only the
 * shows its episodes came from.
 */

import { resolveMediaId } from '@src/utils/sync/core/deliveryFacts'
import { episodeNumberOfKey, seasonNumberOfKey } from './listing'

/**
 * The lasting ids of the episodes the run's servers list, from the entries the
 * run was given (on a tick over some titles, theirs). When servers list the
 * same episode number with files of their own, the document there is the
 * first-ranked server's, so only its id has a place to arrive at.
 *
 * @param {Object<string, {config?: {priority: number}, tv?: Object}>} fileServers - Server id → its entries
 * @returns {Set<string>}
 */
export function listedEpisodeIds(fileServers) {
  const ranked = Object.entries(fileServers ?? {})
    .sort(([a, x], [b, y]) => x.config.priority - y.config.priority || (a < b ? -1 : 1))
  const idByPlace = new Map()
  for (const [, { tv }] of ranked) {
    for (const [title, show] of Object.entries(tv ?? {})) {
      for (const [seasonKey, season] of Object.entries(show?.seasons ?? {})) {
        for (const [key, episode] of Object.entries(season?.episodes ?? {})) {
          const place = JSON.stringify([title, seasonNumberOfKey(seasonKey) ?? seasonKey, episodeNumberOfKey(key) ?? key])
          const id = resolveMediaId(episode?.mediaIdentity)
          if (id && !idByPlace.has(place)) idByPlace.set(place, id)
        }
      }
    }
  }
  return new Set(idByPlace.values())
}

/**
 * The shows cleanup may not touch in this run: those with an episode that is
 * about to go, is still listed, and has no other document.
 *
 * @param {import('mongodb').Db} db
 * @param {Object} args
 * @param {Array<{_id: any, showId: any, mediaId?: string}>} args.episodeOrphans
 * @param {Array<{_id: any}>} args.showOrphans - Their episodes go with them
 * @param {Set<string>} args.listedIds - listedEpisodeIds
 * @returns {Promise<Array>} Their `_id`s
 */
export async function showsWithWaitingEpisodes(db, { episodeOrphans, showOrphans, listedIds }) {
  if (listedIds.size === 0) return []
  const episodes = db.collection('FlatEpisodes')
  const projection = { _id: 1, showId: 1, mediaId: 1 }
  const ofShows = showOrphans.length > 0
    ? await episodes.find({ showId: { $in: showOrphans.map((show) => show._id) } }, { projection }).toArray()
    : []
  const leaving = [...episodeOrphans, ...ofShows]
  const listed = leaving.filter((episode) => listedIds.has(episode.mediaId))
  if (listed.length === 0) return []

  const staying = await episodes
    .find({ mediaId: { $in: listed.map((episode) => episode.mediaId) }, _id: { $nin: leaving.map((episode) => episode._id) } }, { projection })
    .toArray()
  const arrived = new Set(staying.map((episode) => episode.mediaId))
  const shows = new Map(listed.filter((episode) => !arrived.has(episode.mediaId)).map((episode) => [String(episode.showId), episode.showId]))
  return [...shows.values()]
}
