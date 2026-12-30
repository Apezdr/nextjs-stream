import { sanitizeCardData, sanitizeTVData } from '@src/utils/auth_utils'
import { approvedGate } from '@src/lib/roles/gates'
import { libraryAccessFor } from '@src/lib/roles/libraryAccess'
import {
  getFlatRequestedMedia,
  getFlatTVSeasonWithEpisodes,
  getVisibleEpisodeCountBySeason,
} from '@src/utils/flatDatabaseUtils'
import { playableSeasons } from '@src/utils/media/tvFacts'
import { addWatchHistoryToItems, addWatchHistoryToTitle } from '@src/utils/watchHistoryUtils'
import { findOwnLiveSessions, watchingNowFor } from '@src/utils/playbackPresence/personal'
import { sessionsOnTitle } from '@src/utils/playbackPresence/rules'
import { episodeClipBaseURL } from '@src/utils/jit/clipSource'
import { applyJitPreference } from '@src/utils/jit/preference'
import { getCachedJitServeSettings } from '@src/utils/jit/serveSettings'
import { limitResponseCast } from '@src/utils/media/responseCast'

// IDENTITY HIERARCHY — three layers, each with one job; never invent a fourth:
//   originalTitle — the ROUTING key (unique folder name; how clients address media)
//   mediaId       — the IDENTITY key ('mid:…', folder-derived, rename/re-encode-proof;
//                   what watch history will join on after the P5 cutover)
//   _id           — per-scan EPHEMERAL (mediainfo header hash; rotates on re-encode)
// The serve-time JIT swap below changes none of them: videoURL is DELIVERY,
// and watch-history hashing canonicalizes jit and raw URLs to the same id.

// This payload carries videoURL — it must always be current, so no HTTP
// cache (including tvOS NSURLCache, which heuristically caches responses
// with no freshness info) may ever store it. Belt-and-suspenders with the
// same no-store default applied in src/proxy.ts for /api/authenticated/.
const NO_STORE_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store, private',
}

/**
 * How long a season's list waits to hear that a transcoder is up, for the
 * episodes' clip addresses alone. The delivery choice before it has usually
 * asked already; where it had no reason to, a transcoder that hangs costs the
 * episodes their preview and not the list its time.
 */
const CLIP_TRANSCODER_WAIT_MS = 500

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: NO_STORE_HEADERS })

// Every media payload this route sends goes out with its cast cut to what a
// client shows, plus the counts (utils/media/responseCast.js).
const mediaResponse = (media) => jsonResponse(limitResponseCast(media))

export async function POST(req) {
  const authResult = await approvedGate.route()
  if (authResult instanceof Response) {
    return authResult
  }
  const data = await req.json()
  const { mediaType, mediaTitle, mediaOriginalTitle } = data
  // Prefer the unique originalTitle when the client sends it; the resolver is
  // originalTitle-first so an originalTitle value in either param resolves the
  // exact item (no _id/mediaId churn, no display-title collisions).
  const resolvedTitle = mediaOriginalTitle
    ? decodeURIComponent(mediaOriginalTitle)
    : (mediaTitle ? decodeURIComponent(mediaTitle) : null)
  // A title outside the caller's scope is not found, like a missing one
  const media = await getFlatRequestedMedia({
    access: await libraryAccessFor(authResult),
    type: mediaType,
    title: resolvedTitle,
  })
  await applyJitPreference(media)
  return mediaResponse(media)
}

export async function GET(req) {
  try {
    const authResult = await approvedGate.route()
    if (authResult instanceof Response) {
      return authResult
    }
    const url = new URL(req.url)
    const mediaType = url.searchParams.get('mediaType')
    const mediaTitle = url.searchParams.get('mediaTitle')
    const mediaOriginalTitle = url.searchParams.get('mediaOriginalTitle')
    const mediaId = url.searchParams.get('mediaId')
    const mediaSeason = url.searchParams.get('season')
    const mediaEpisode = url.searchParams.get('episode')
    const isCard = url.searchParams.get('card')
    const isTVdevice = url.searchParams.get('isTVdevice') === 'true'
    const includeWatchHistory = url.searchParams.get('includeWatchHistory') === 'true'

    // Log request parameters for debugging
    if (Boolean(process.env.DEBUG) == true) {
      console.log(`Media API request: type=${mediaType}, id=${mediaId}, season=${mediaSeason}, episode=${mediaEpisode}, isCard=${isCard}, isTVdevice=${isTVdevice}`);
    }
    
    // Prefer the unique originalTitle when the client explicitly sends it. The
    // resolver treats a valid ObjectId (mediaId) as authoritative, so clients
    // that dual-send mediaId + originalTitle (e.g. the RN app during its staged
    // migration) would otherwise have mediaId win and the migration silently
    // no-op. When mediaOriginalTitle is present we resolve by it and drop mediaId,
    // giving callers a clean opt-in to stable-key resolution.
    const preferOriginalTitle = Boolean(mediaOriginalTitle)
    const resolvedTitle = preferOriginalTitle
      ? decodeURIComponent(mediaOriginalTitle)
      : (mediaTitle ? decodeURIComponent(mediaTitle) : null)

    // A title outside the caller's scope is not found (404), like a missing one
    const access = await libraryAccessFor(authResult)
    const mediaRequest = {
      access,
      type: mediaType,
      title: resolvedTitle,
      id: preferOriginalTitle ? null : (mediaId ? decodeURIComponent(mediaId) : null),
    }

    if (mediaSeason && mediaSeason !== 'null') {
      mediaRequest.season = mediaSeason
    }

    if (mediaEpisode) {
      mediaRequest.episode = mediaEpisode
    }

    let media = await getFlatRequestedMedia(mediaRequest)
    
    if (!media) {
      console.warn(`No media found for request: ${JSON.stringify(mediaRequest)}`);
      return jsonResponse({ error: 'Media not found' }, 404)
    }

    // Serve-time delivery decision (payload-only; see jit/preference.js).
    // Applied before the TV/card branches so both clients receive the chosen
    // URL through the existing videoURL contract field.
    await applyJitPreference(media)

    // Add watch history if requested - only for playable media items (movies,
    // episodes). Gate on "has something to play", not on the stored hash: a
    // doc that lost its normalizedVideoId still resolves through its URLs and
    // mediaId (watchHistory/resolve.js), and failing closed here let an RN
    // session start at 0 and blind-write over a position the web still read.
    //
    // The same loss, from the other side: when the history cannot be read,
    // the request fails (503). Answering without watchHistory, or with an
    // empty one, says "never played"; the apps start playback from this
    // answer, at 0, and their first save replaces the position. A 503 they
    // show as their retry card. Only this, the join for the one title asked
    // about, fails the request; the episode list below still degrades.
    if (includeWatchHistory && authResult.id && (media?.videoURL || media?.normalizedVideoId)) {
      try {
        media = await addWatchHistoryToTitle(media, authResult.id)
      } catch (watchHistoryError) {
        console.error('Failed to add watch history to media:', watchHistoryError.message)
        return jsonResponse({ error: 'Watch history could not be read', code: 'WATCH_HISTORY_UNAVAILABLE' }, 503)
      }
    }

    // The caller's own live sessions on this title, show or season, under the
    // same gate as watchHistory (plans/media-activity-presence.md). Absent,
    // not empty, when they could not be read: an empty list would say "not
    // watching", which nobody checked.
    let ownSessions = null
    if (includeWatchHistory && authResult.id) {
      try {
        ownSessions = await findOwnLiveSessions(authResult.id)
        media = { ...media, watchingNow: watchingNowFor(media, ownSessions) }
      } catch (presenceError) {
        console.warn('Failed to add live sessions to media:', presenceError.message)
      }
    }

    // React Native TV Device Handling
    if (isTVdevice) {
      try {
        let enhancedMedia = media
        let fullShowData = null
        
        // For TV shows, we need the full show context for proper navigation
        if (mediaType === 'tv') {
          try {
            // First, get the full show data (without season/episode) to get all seasons info
            const fullShowRequest = {
              access,
              type: mediaType,
              title: resolvedTitle,
              id: preferOriginalTitle ? null : (mediaId ? decodeURIComponent(mediaId) : null),
              // Don't include season/episode to get full show data
            }
            
            fullShowData = await getFlatRequestedMedia(fullShowRequest)

            if (Boolean(process.env.DEBUG) == true) {
              console.log(`TV Device: Fetched full show data with ${fullShowData?.seasons?.length || 0} seasons`);
            }

            // The seasons the app may open: FlatSeasons lists every season the
            // library has a folder for, but a season whose files are all hidden
            // (no browser container, no JIT URL) has nothing to play — the web
            // greys that tile out, and the picker here must not offer it.
            // `seasons` keeps every doc (each now carrying visibleEpisodeCount);
            // `availableSeasons` / `totalSeasons` count only playable ones.
            const visibleCountBySeason = fullShowData?._id
              ? await getVisibleEpisodeCountBySeason(fullShowData._id, access)
              : new Map()
            const seasonsWithCounts = (fullShowData?.seasons || media.seasons || []).map((season) => ({
              ...season,
              visibleEpisodeCount: visibleCountBySeason.get(season.seasonNumber) ?? 0,
            }))
            const availableSeasons = playableSeasons(seasonsWithCounts, visibleCountBySeason).map(
              (season) => season.seasonNumber
            )

              // For season requests, also fetch episode list
              if (mediaSeason && !mediaEpisode) {
                // Resolve by the unique originalTitle to avoid display-title collisions
                const showTitle = fullShowData?.originalTitle || media.originalTitle || fullShowData?.title || media.title
                const seasonWithEpisodes = await getFlatTVSeasonWithEpisodes({
                  access,
                  showTitle,
                  seasonNumber: parseInt(mediaSeason.replace('Season ', ''))
                })
                
                if (seasonWithEpisodes && seasonWithEpisodes.episodes) {
                  // The RN app can start playback straight from this list, so
                  // each episode gets the same delivery decision as the detail
                  // payload — applied BEFORE the watch-history join, in the same
                  // order as the detail path above (health result is cached —
                  // one probe per origin).
                  await Promise.all(seasonWithEpisodes.episodes.map((ep) => applyJitPreference(ep)))

                  // The address the app cuts an episode's preview from. Asked
                  // apart from the choice above, which can keep an episode on
                  // its file for reasons that say nothing about a clip. The
                  // settings first, so that the episodes find them in the cache
                  // and don't each read them.
                  await getCachedJitServeSettings()
                  await Promise.all(
                    seasonWithEpisodes.episodes.map(async (ep) => {
                      ep.clipBaseURL = await episodeClipBaseURL(ep, { showTitle, healthWithinMs: CLIP_TRANSCODER_WAIT_MS })
                    })
                  )

                  // Add watch history to episodes if requested. A list: when
                  // the history cannot be read its rows read as not watched
                  // (addWatchHistoryToItems), where the join for the title
                  // asked about, above, fails the request.
                  let episodesWithHistory = seasonWithEpisodes.episodes
                  if (includeWatchHistory && authResult.id) {
                    try {
                      episodesWithHistory = await addWatchHistoryToItems(seasonWithEpisodes.episodes, authResult.id)
                    } catch (watchHistoryError) {
                      console.warn('Failed to add watch history to episodes:', watchHistoryError.message)
                      // Continue with episodes without watch history
                    }
                  }
                  // Each episode's own live sessions, from the same read
                  if (ownSessions) {
                    episodesWithHistory = episodesWithHistory.map((episode) => ({
                      ...episode,
                      watchingNow: sessionsOnTitle(ownSessions, episode),
                    }))
                  }

                  // Merge the episode data and full show context
                  enhancedMedia = {
                    ...media, // Keep the current season/episode specific data
                    episodes: episodesWithHistory, // Add episode list with watch history
                    seasons: seasonsWithCounts, // Every season doc, with its visibleEpisodeCount
                    totalSeasons: availableSeasons.length, // Seasons with something to play
                    availableSeasons: availableSeasons, // Season numbers the app may open
                    logo: fullShowData?.logo || media.logo, // Preserve show logo
                    // Preserve backdrop data from full show data (fix for TV device backdrop issue)
                    backdrop: fullShowData?.backdrop || media.backdrop || null,
                    backdropBlurhash: fullShowData?.backdropBlurhash || media.backdropBlurhash || null,
                    backdropBlurhashSource: fullShowData?.backdropBlurhashSource || media.backdropBlurhashSource || null,
                    backdropSource: fullShowData?.backdropSource || media.backdropSource || null,
                    // Preserve first air date and air date for seasons
                    // helpful to see when the show started vs when the season started
                    first_air_date: media.first_air_date,
                    airDate: media.metadata?.air_date, // Explicit air_date for TV seasons
                    // A season has no credits file of its own: the show's
                    // (CREDITS_SIDECAR.md, section 7)
                    credits: media.credits || fullShowData?.credits,
                  }
                
                if (Boolean(process.env.DEBUG) == true) {
                  console.log(`TV Device: Enhanced season data with ${seasonWithEpisodes.episodes.length} episodes and ${enhancedMedia.totalSeasons} total seasons`);
                }
              }
            } else {
                // For episode requests or show-level requests, merge full show data
                enhancedMedia = {
                  ...media, // Keep all original data
                  seasons: seasonsWithCounts, // Every season doc, with its visibleEpisodeCount
                  totalSeasons: availableSeasons.length, // Seasons with something to play
                  availableSeasons: availableSeasons, // Season numbers the app may open
                  logo: fullShowData?.logo || media.logo || null, // Preserve show logo
                  // Preserve backdrop data from full show data (fix for TV device backdrop issue)
                  backdrop: fullShowData?.backdrop || media.backdrop || null,
                  backdropBlurhash: fullShowData?.backdropBlurhash || media.backdropBlurhash || null,
                  backdropBlurhashSource: fullShowData?.backdropBlurhashSource || media.backdropBlurhashSource || null,
                  backdropSource: fullShowData?.backdropSource || media.backdropSource || null,
                  // Preserve date information for TV shows
                  first_air_date: media.first_air_date,
                  airDate: media.metadata?.air_date // Season/episode air date if available
                }
            }
          } catch (showDataError) {
            console.warn('Could not fetch full show data for TV device:', showDataError.message);
            // Continue with original media data
          }
        }
        
        const tvData = await sanitizeTVData(enhancedMedia, {
          includeEpisodeList: Boolean(mediaSeason && !mediaEpisode),
          includeNavigation: true,
          mediaType,
          seasonNumber: mediaSeason,
          episodeNumber: mediaEpisode
        })
        return mediaResponse(tvData)
      } catch (tvError) {
        console.error('Error in sanitizeTVData:', tvError);
        // Return partial data if possible
        return jsonResponse({
          error: 'Error processing TV data',
          partialData: media ? {
            id: media.id,
            title: media.title,
            originalTitle: media.originalTitle || null,
            type: media.type,
            posterURL: media.posterURL
          } : null
        }, 206) // Partial Content
      }
    }

    // Card Data Handling
    if (isCard) {
      try {
        const cardData = await sanitizeCardData(media, true)
        return mediaResponse(cardData)
      } catch (cardError) {
        console.error('Error in sanitizeCardData:', cardError);
        // Return partial data if possible
        return jsonResponse({
          error: 'Error processing card data',
          partialData: media ? {
            id: media.id,
            title: media.title,
            originalTitle: media.originalTitle || null,
            type: media.type,
            posterURL: media.posterURL
          } : null
        }, 206) // Partial Content
      }
    }
    return mediaResponse(media)
  } catch (error) {
    console.error('Error in media API:', error);
    return jsonResponse({
      error: 'Failed to fetch media data',
      details: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    }, 500)
  }
}
