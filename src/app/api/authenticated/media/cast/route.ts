// src/app/api/authenticated/media/cast/route.ts
// The rest of a title's cast. /api/authenticated/media sends the first 24
// people of `cast` and of `guestStars` with their counts; this sends one of
// the two lists a page at a time, for a "See all" in the apps.
//
//   GET ?mediaType=tv&mediaId=<id>&season=1&episode=3&group=cast&offset=24&limit=48
//     →  { total, people: [{ id, name, character, profile_path }] }
//
// mediaType     movie | tv
// mediaId       the id sent to /media, or mediaOriginalTitle, which wins when
//               both are sent (as on /media)
// season,       both for an episode's lists; neither for the film's or show's
// episode
// group         cast | guestStars. A title without the group has an empty one
// offset, limit default 0 and 48, at most 100 a page; brought into range
//
// The title is found as /media finds it (getFlatRequestedMedia, within the
// caller's library scope), and the list is read by the code that cuts
// /media's (utils/media/responseCast.js): same people, order and count, so
// offset=24 continues it. Only stored data: nothing is asked of TMDB or a
// media processor.
//
// Unlike /media it carries no playback address, so an unchanged page is
// answered with a 304. Listed in SELF_CACHED_API_PREFIXES (src/proxy.ts), or
// the proxy's no-store default would replace the Cache-Control below.
import { approvedGate } from '@src/lib/roles/gates'
import { libraryAccessFor } from '@src/lib/roles/libraryAccess'
import { getFlatRequestedMedia } from '@src/utils/flatDatabaseUtils'
import { CAST_GROUPS, castPage, castPageParams } from '@src/utils/media/responseCast'
import { generateETag, hasMatchingETag, createNotModifiedResponse } from '@src/utils/cache/etagHelpers'
import { createLogger } from '@src/lib/logger'

const log = createLogger('API.MediaCast')

// The answer depends on the caller's library scope: never a shared cache's to
// keep, and revalidated each time
const CACHE_CONTROL = 'private, no-cache'

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store, private' } })

export async function GET(request: Request) {
  const user = await approvedGate.route()
  if (user instanceof Response) return user

  const params = new URL(request.url).searchParams
  const type = params.get('mediaType')
  const id = params.get('mediaId')
  const originalTitle = params.get('mediaOriginalTitle')
  const season = params.get('season')
  const episode = params.get('episode')
  const group = params.get('group')

  if (type !== 'movie' && type !== 'tv') return refuse(400, 'mediaType must be "movie" or "tv"')
  if (!id && !originalTitle) return refuse(400, 'mediaId or mediaOriginalTitle is required')
  if (!group || !CAST_GROUPS.includes(group)) return refuse(400, `group must be one of ${CAST_GROUPS.join(', ')}`)
  if (Boolean(season) !== Boolean(episode)) return refuse(400, 'season and episode go together')

  let media
  try {
    media = await getFlatRequestedMedia({
      access: await libraryAccessFor(user),
      type,
      ...(originalTitle ? { title: originalTitle } : { id: id ?? undefined }),
      ...(season && episode ? { season, episode } : {}),
    })
  } catch (error) {
    // Never an empty list: that would say "no cast"
    log.error({ err: error, mediaType: type, mediaId: id, season, episode }, 'Failed to read a title’s cast')
    return refuse(500, 'Failed to read the cast')
  }
  // A title outside the caller's scope is not found, like a missing one
  if (!media) return refuse(404, 'Media not found')

  const page = castPageParams(params.get('offset'), params.get('limit'))
  const body = JSON.stringify(castPage(media, { group, ...page }))
  const etag = generateETag(body)
  if (hasMatchingETag(request, etag)) {
    return createNotModifiedResponse(etag, { 'Cache-Control': CACHE_CONTROL })
  }
  return new Response(body, {
    headers: { 'Content-Type': 'application/json', ETag: etag, 'Cache-Control': CACHE_CONTROL },
  })
}
