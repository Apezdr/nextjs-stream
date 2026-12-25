import { cacheLife, cacheTag } from 'next/cache'
import { queryBannerMovies } from '@src/utils/flatDatabaseUtils'
import { MEDIA_CACHE_TAGS } from './mediaPagesTags'
import { libraryAccessById } from '@src/lib/roles/libraryAccess'

/**
 * The banner's movies, cached in memory and shared by every banner poll, the
 * /list server render and the TV app, so the query runs when the list can
 * have changed instead of once per poll per client.
 *
 * Kept fresh by expiring the 'banner' tag (expireBannerCache): the post-sync
 * revalidation route does it when a sync changes or removes movies, and the
 * admin movie actions on every edit. The `banner` cacheLife only bounds how
 * far behind it can fall after a write that does neither (the legacy sync
 * fallback, blurhash sync, a manual edit): 30 s, then a background refresh.
 *
 * A failed query throws out of here, and a cache entry that throws is not
 * stored. The result is plain JSON: what the banner route sends, and nothing a
 * cache entry cannot hold. Keyed by the viewer's scope id: one entry per
 * scope, shared by everyone holding it.
 */
async function getCachedBannerMovies(scopeId) {
  'use cache'
  cacheLife('banner')
  cacheTag(MEDIA_CACHE_TAGS.BANNER, 'movies')
  const access = await libraryAccessById(scopeId)

  return JSON.parse(JSON.stringify(await queryBannerMovies(access)))
}

/**
 * A banner movie as clients get it: without the fields the cache holds only to
 * choose where the movie's clip comes from (src/utils/jit/clipSource.js). They
 * would add to every banner poll, and an admin's delivery override would
 * change the ETag of a banner that looks the same.
 */
export function bannerMovieForClients({ jitUrl, jitServeOverride, ...movie }) {
  return movie
}

/**
 * Fetch the latest movies for the banner, as clients get them.
 *
 * @param {import('@src/lib/roles/libraryScope').LibraryAccess} access - The viewer's library access.
 * @returns {Promise<Array|Object>} An array of the latest 8 movie objects or an error object.
 */
export async function fetchFlatBannerMedia(access) {
  const media = await fetchBannerMediaForClips(access)
  return Array.isArray(media) ? media.map(bannerMovieForClients) : media
}

/**
 * The same movies with the fields their clips are chosen from. For the server
 * only: whoever sends one passes it through bannerMovieForClients.
 *
 * @param {import('@src/lib/roles/libraryScope').LibraryAccess} access - The viewer's library access.
 * @returns {Promise<Array|Object>} As fetchFlatBannerMedia.
 */
export async function fetchBannerMediaForClips(access) {
  try {
    const media = await getCachedBannerMovies(access.id)

    if (media.length === 0) {
      return { error: 'No media found for banner', status: 404 }
    }

    return media
  } catch (error) {
    console.error(`Error in fetchFlatBannerMedia: ${error.message}`)
    return { error: 'Failed to fetch banner media', details: error.message, status: 500 }
  }
}
