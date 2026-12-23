/**
 * The movie or episode each video id belongs to, for admin panels that know
 * only what is playing.
 *
 * @param {import('mongodb').Db} db - the Media database
 * @param {string[]} ids - normalizedVideoIds
 * @returns {Promise<Map<string, object>>} normalizedVideoId → `{ kind: 'movie'|'episode', ...doc }`
 */
export async function lookupTitles(db, ids) {
  if (ids.length === 0) return new Map()
  const filter = { normalizedVideoId: { $in: ids } }
  const [movies, episodes] = await Promise.all([
    db
      .collection('FlatMovies')
      .find(filter, { projection: { normalizedVideoId: 1, title: 1, originalTitle: 1, duration: 1 } })
      .toArray(),
    db
      .collection('FlatEpisodes')
      .find(filter, {
        projection: {
          normalizedVideoId: 1,
          showTitle: 1,
          originalTitle: 1,
          seasonNumber: 1,
          episodeNumber: 1,
          title: 1,
          duration: 1,
        },
      })
      .toArray(),
  ])
  const titles = new Map()
  for (const m of movies) titles.set(m.normalizedVideoId, { kind: 'movie', ...m })
  for (const e of episodes) titles.set(e.normalizedVideoId, { kind: 'episode', ...e })
  return titles
}
