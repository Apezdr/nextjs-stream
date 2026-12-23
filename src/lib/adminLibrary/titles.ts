// src/lib/adminLibrary/titles.ts
// Every title in the library with what the admin Library page needs to know
// about it: its size, who watched it and when, whether someone wants it. The
// whole library is read each time (about 0.2 s for 1,100 titles and 8,400
// episodes): size and last watched are sums over other collections, so no
// single page of it can be sorted without the rest.
import 'server-only'
import type { ObjectId } from 'mongodb'
import { deletedLibraryIds } from '@src/lib/arr/requestLog'
import clientPromise from '@src/lib/mongodb'
import { getFullImageUrl } from '@src/utils'
import { displayTitleOf, resolutionLabel, yearOf } from '@src/utils/media/detailsFacts'
import { isShowWebVisible, isWebVisible } from '@src/utils/mediaVisibility'
import { hasTitleIdentity, titleKey } from '@src/utils/watchlist/playlistMerge'
import { listKeptKeys } from './keeps'
import { libraryKey, type LibraryKind, type LibraryTitle } from './types'
import { watchesByTitle, type WatchRow } from './watches'

const HOUR_MS = 60 * 60 * 1000
/**
 * How long a title deleted here reads as deleted while the library still lists
 * it. A sync drops it long before; one still listed a day later has files on
 * another server.
 */
const DELETED_FOR_MS = 24 * HOUR_MS
/** Files with no known server: counted in a title's size, never as room on a drive. */
const NO_SERVER = ''

interface FlatTitle {
  _id: ObjectId
  title?: string
  originalTitle?: string
  mediaId?: string
  posterURL?: string
  metadata?: Record<string, any>
  initialDiscoveryDate?: Date
  creditsStatus?: unknown
  manualEntry?: boolean
}

interface FlatMovie extends FlatTitle {
  normalizedVideoId?: string
  videoURL?: string
  videoSource?: string
  primaryContainer?: string
  jitUrl?: string
  jitEligible?: boolean
  jitServeOverride?: string
  size?: number
  duration?: number
  dimensions?: string
  hdr?: string
  mediaLastModified?: Date
}

interface FlatShow extends FlatTitle {
  rating?: number
  status?: string
  visibleEpisodeCount?: number
}

/** A show's episodes that share a quality and a server. */
interface EpisodeGroup {
  _id: { showId: ObjectId; dimensions?: string; hdr?: string; server?: string }
  episodes: number
  seasons: number[]
  bytes: number
  durationMs: number
  newestFile: Date | null
  creditsErrors: number
}

const TITLE_FIELDS = {
  title: 1,
  originalTitle: 1,
  mediaId: 1,
  posterURL: 1,
  initialDiscoveryDate: 1,
  creditsStatus: 1,
  manualEntry: 1,
  'metadata.id': 1,
  'metadata.title': 1,
  'metadata.name': 1,
  'metadata.poster_path': 1,
  'metadata.vote_average': 1,
  'metadata.vote_count': 1,
}

/** "4K Dolby Vision", "1080p". A file in several HDR formats is named by its best, which comes first. */
export function qualityLabel(dimensions?: string | null, hdr?: string | null): string | null {
  const resolution = resolutionLabel(dimensions)
  if (!resolution) return null
  const format = hdr && !/\bSDR\b/i.test(hdr) ? hdr.split(',')[0].trim() : ''
  return format ? `${resolution} ${format}` : resolution
}

/**
 * When a title arrived: the earlier of the day the library first saw it and
 * its newest file's date. Neither is enough alone. The first-seen dates of
 * titles that were here before mid-2026 were all reset then, and a file's date
 * moves when the file is replaced.
 */
function arrivedAt(discovered?: Date | null, newestFile?: Date | null): number | null {
  const dates = [discovered, newestFile].map((date) => (date ? new Date(date).getTime() : NaN)).filter(Number.isFinite)
  return dates.length ? Math.min(...dates) : null
}

function showYears(show: FlatShow): string | null {
  const first = yearOf(show.metadata?.first_air_date)
  if (!first) return null
  const status = show.status ?? show.metadata?.status
  if (status !== 'Ended' && status !== 'Canceled') return `${first} to now`
  const last = yearOf(show.metadata?.last_air_date)
  return last && last !== first ? `${first}–${last}` : first
}

const posterOf = (doc: FlatTitle): string | null =>
  doc.posterURL || (doc.metadata?.poster_path ? getFullImageUrl(doc.metadata.poster_path, 'w185') : null)

export async function listLibraryTitles(): Promise<LibraryTitle[]> {
  const db = (await clientPromise).db('Media')

  const [movies, shows, episodeGroups, watchRows, watchlist, kept, deleted] = await Promise.all([
    db
      .collection<FlatMovie>('FlatMovies')
      .find({}, {
        projection: {
          ...TITLE_FIELDS,
          'metadata.release_date': 1,
          normalizedVideoId: 1,
          videoURL: 1,
          videoSource: 1,
          primaryContainer: 1,
          jitUrl: 1,
          jitEligible: 1,
          jitServeOverride: 1,
          size: 1,
          duration: 1,
          dimensions: 1,
          hdr: 1,
          mediaLastModified: 1,
        },
      })
      .toArray(),
    db
      .collection<FlatShow>('FlatTVShows')
      .find({}, {
        projection: {
          ...TITLE_FIELDS,
          'metadata.first_air_date': 1,
          'metadata.last_air_date': 1,
          'metadata.status': 1,
          rating: 1,
          status: 1,
          visibleEpisodeCount: 1,
        },
      })
      .toArray(),
    db
      .collection('FlatEpisodes')
      .aggregate<EpisodeGroup>([
        {
          $group: {
            _id: { showId: '$showId', dimensions: '$dimensions', hdr: '$hdr', server: '$videoSource' },
            episodes: { $sum: 1 },
            seasons: { $addToSet: '$seasonNumber' },
            bytes: { $sum: '$size' },
            durationMs: { $sum: '$duration' },
            newestFile: { $max: '$mediaLastModified' },
            creditsErrors: { $sum: { $cond: [{ $ifNull: ['$creditsStatus', false] }, 1, 0] } },
          },
        },
      ])
      .toArray(),
    db
      .collection<WatchRow>('WatchHistory')
      .find({}, { projection: { _id: 0, normalizedVideoId: 1, userId: 1, lastUpdated: 1, videoId: 1 } })
      .toArray(),
    db
      .collection('Watchlist')
      .find({}, { projection: { _id: 0, mediaType: 1, tmdbId: 1, libraryMediaId: 1 } })
      .toArray(),
    listKeptKeys(),
    deletedLibraryIds(new Date(Date.now() - DELETED_FOR_MS)),
  ])

  // Only the episodes someone watched are needed to name the rows' titles
  const watchedVideos = [...new Set(watchRows.map((row) => row.normalizedVideoId).filter(Boolean))] as string[]
  const watchedEpisodes = await db
    .collection('FlatEpisodes')
    .find({ normalizedVideoId: { $in: watchedVideos } }, { projection: { _id: 0, normalizedVideoId: 1, showId: 1 } })
    .toArray()

  const wanted = new Set((watchlist as any[]).filter(hasTitleIdentity).map(titleKey))
  const showKeyById = new Map(shows.map((show) => [String(show._id), libraryKey('tv', show.originalTitle ?? '')]))
  const titleByVideo = new Map<string, string>()
  for (const movie of movies) {
    if (movie.normalizedVideoId) titleByVideo.set(movie.normalizedVideoId, libraryKey('movie', movie.originalTitle ?? ''))
  }
  for (const episode of watchedEpisodes) {
    const key = showKeyById.get(String(episode.showId))
    if (key) titleByVideo.set(episode.normalizedVideoId, key)
  }
  const watches = watchesByTitle(watchRows, titleByVideo)

  const describe = (kind: LibraryKind, doc: FlatTitle) => {
    const originalTitle = doc.originalTitle ?? doc.title ?? ''
    const key = libraryKey(kind, originalTitle)
    const watched = watches.get(key)
    return {
      key,
      kind,
      id: String(doc._id),
      tmdbId: typeof doc.metadata?.id === 'number' ? doc.metadata.id : null,
      title: displayTitleOf(doc) || originalTitle,
      originalTitle,
      posterURL: posterOf(doc),
      lastWatchedAt: watched?.lastWatchedAt ?? null,
      viewers: watched?.viewers ?? 0,
      onWatchlist:
        wanted.has(titleKey({ mediaType: kind, tmdbId: doc.metadata?.id })) || wanted.has(`${kind}:${doc.mediaId}`),
      kept: kept.has(key),
      deleted: deleted.has(String(doc._id)),
      votes: doc.metadata?.vote_count ?? null,
    }
  }

  const deletedNote = (doc: FlatTitle): string[] =>
    deleted.has(String(doc._id)) ? ['Files deleted: it leaves the library at the next sync'] : []

  const movieTitles = movies.map((movie): LibraryTitle => {
    const bytes = movie.size ?? 0
    const notes = deletedNote(movie)
    if (!movie.videoURL) notes.push('No video')
    else if (!isWebVisible(movie)) notes.push('Hidden from viewers')
    if (movie.creditsStatus) notes.push('Credits error')
    if (movie.manualEntry) notes.push('Added by hand')
    return {
      ...describe('movie', movie),
      years: yearOf(movie.metadata?.release_date),
      seasons: 0,
      episodes: 0,
      quality: qualityLabel(movie.dimensions, movie.hdr),
      bytes,
      bytesByServer: { [movie.videoSource ?? NO_SERVER]: bytes },
      hours: (movie.duration ?? 0) / HOUR_MS,
      addedAt: arrivedAt(movie.initialDiscoveryDate, movie.mediaLastModified),
      rating: movie.metadata?.vote_average ?? null,
      notes,
    }
  })

  const groupsByShow = new Map<string, EpisodeGroup[]>()
  for (const group of episodeGroups) {
    const id = String(group._id.showId)
    const groups = groupsByShow.get(id)
    if (groups) groups.push(group)
    else groupsByShow.set(id, [group])
  }

  const showTitles = shows.map((show): LibraryTitle => {
    const groups = groupsByShow.get(String(show._id)) ?? []
    const sum = (value: (group: EpisodeGroup) => number) => groups.reduce((total, group) => total + value(group), 0)
    const bytesByServer: Record<string, number> = {}
    const episodesByQuality = new Map<string, number>()
    let newestFile: Date | null = null
    for (const group of groups) {
      const server = group._id.server ?? NO_SERVER
      bytesByServer[server] = (bytesByServer[server] ?? 0) + group.bytes
      const quality = qualityLabel(group._id.dimensions, group._id.hdr)
      if (quality) episodesByQuality.set(quality, (episodesByQuality.get(quality) ?? 0) + group.episodes)
      if (group.newestFile && (!newestFile || group.newestFile > newestFile)) newestFile = group.newestFile
    }
    const [commonest] = [...episodesByQuality].sort((a, b) => b[1] - a[1])

    const notes = deletedNote(show)
    if (groups.length === 0) notes.push('No episodes')
    else if (!isShowWebVisible(show)) notes.push('Hidden from viewers')
    if (show.creditsStatus || sum((group) => group.creditsErrors) > 0) notes.push('Credits error')
    if (show.manualEntry) notes.push('Added by hand')
    return {
      ...describe('tv', show),
      years: showYears(show),
      seasons: new Set(groups.flatMap((group) => group.seasons)).size,
      episodes: sum((group) => group.episodes),
      quality: commonest?.[0] ?? null,
      bytes: sum((group) => group.bytes),
      bytesByServer,
      hours: sum((group) => group.durationMs) / HOUR_MS,
      addedAt: arrivedAt(show.initialDiscoveryDate, newestFile),
      rating: show.metadata?.vote_average ?? show.rating ?? null,
      notes,
    }
  })

  return [...movieTitles, ...showTitles]
}
