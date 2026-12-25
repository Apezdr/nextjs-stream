import { approvedGate } from '@src/lib/roles/gates'
import { libraryAccessFor } from '@src/lib/roles/libraryAccess'
import { bannerMovieForClients, fetchBannerMediaForClips, fetchFlatBannerMedia } from '@src/utils/cache/bannerData'
import { chooseMovieClip } from '@src/utils/jit/clipSource'
import { noteTvBannerRequest } from '@src/lib/clipWarmUp/record'
// ETag support for HTTP caching
import { generateETag, hasMatchingETag, createNotModifiedResponse, createCacheHeaders } from '@src/utils/cache/etagHelpers'

/**
 * How long the banner waits to hear that a transcoder is up, however many of
 * the movies are that transcoder's. One that is up answers in milliseconds. For
 * one that hangs, the media processor makes the clips and the banner is on time.
 */
const TRANSCODER_WAIT_MS = 500

/**
 * A banner movie as the TV app gets it: with clipVideoURL, the preview it plays
 * behind the title, and clipSource ('transcoder' or 'processor'), who makes it.
 * There is no clipSource without a clip.
 *
 * The app keeps these links until it asks for the banner again, which it does
 * when it starts or comes back to the foreground. A transcoder that goes down
 * in between leaves its slides as stills until then.
 */
async function withClip(bannerMovie) {
  const movie = bannerMovieForClients(bannerMovie)
  if (!movie.videoURL || !movie.duration) return movie
  try {
    const clip = await chooseMovieClip(bannerMovie, { healthWithinMs: TRANSCODER_WAIT_MS })
    movie.clipVideoURL = clip?.url ?? null
    if (clip) movie.clipSource = clip.source
  } catch (error) {
    // The banner goes out without this movie's clip
    console.warn(`Failed to generate clip URL for banner movie ${movie.id}:`, error.message)
  }
  return movie
}

// /api/authenticated/banner
export const GET = async (req) => {
  const authResult = await approvedGate.route()
  if (authResult instanceof Response) {
    return authResult // Stop execution and return the unauthorized response
  }

  // Extract query parameters
  const url = new URL(req.url)
  const isTVdevice = url.searchParams.get('isTVdevice') === 'true'

  // The caller's part of the library (one cached banner per scope)
  const access = await libraryAccessFor(authResult)
  const mediaResult = await (isTVdevice ? fetchBannerMediaForClips(access) : fetchFlatBannerMedia(access))
  if (mediaResult.error && mediaResult.details && mediaResult.status) {
    return new Response(JSON.stringify({ error: mediaResult.error, details: mediaResult.details }), {
      status: mediaResult.status,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  let processedMediaResult = mediaResult
  if (isTVdevice && Array.isArray(mediaResult)) {
    // Clips are made ahead of time only where a TV device plays them
    noteTvBannerRequest()
    processedMediaResult = []
    // One at a time: the first movie may probe the transcoder's health, and the
    // rest read that answer from its cache
    for (const movie of mediaResult) processedMediaResult.push(await withClip(movie))
  }

  // Generate ETag from response data
  const responseString = JSON.stringify(processedMediaResult)
  const etag = generateETag(responseString)

  // Check if client has current version
  if (hasMatchingETag(req, etag)) {
    return createNotModifiedResponse(etag)
  }

  // Return the banner media with ETag header for efficient polling
  return new Response(responseString, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*', // Allows all origins
      'Content-Type': 'application/json',
      ...createCacheHeaders(etag),
    },
  })
}
