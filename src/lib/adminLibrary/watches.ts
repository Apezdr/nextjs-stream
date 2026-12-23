// src/lib/adminLibrary/watches.ts
// Which library title each watch history row belongs to. Pure.
import { libraryKey, type LibraryKind } from './types'

export interface WatchRow {
  normalizedVideoId?: string | null
  userId?: unknown
  lastUpdated?: Date | string | null
  /** The address the player was given. */
  videoId?: string | null
}

export interface TitleWatches {
  lastWatchedAt: number
  viewers: number
}

const LIBRARY_FOLDER = /\/(movies|tv)\/([^/]+)\//
const TRANSCODER_PATH = /\/stream\/([A-Za-z0-9_-]+={0,2})(?:\/|$)/

/**
 * The title a video address is in, by its folder: "movie:Heat (1995)". A
 * transcoder address holds the file's path in base64. Null when the address
 * names no library folder.
 */
export function libraryKeyFromAddress(address: string | null | undefined): string | null {
  if (!address) return null
  let path = address.split(/[?#]/)[0]
  try {
    path = decodeURIComponent(path)
  } catch {
    // A stray '%' in a file name: read the address as it is
  }
  const stream = path.match(TRANSCODER_PATH)
  if (stream) path = `/${Buffer.from(stream[1], 'base64url').toString('utf8')}`
  const folder = path.match(LIBRARY_FOLDER)
  if (!folder) return null
  const kind: LibraryKind = folder[1] === 'tv' ? 'tv' : 'movie'
  return libraryKey(kind, folder[2])
}

/**
 * When each title was last watched and by how many people.
 *
 * A row names its video (normalizedVideoId), which changes when the file is
 * replaced by a better copy. About a quarter of the rows name a file that is
 * gone, so a row that matches no video is matched by the folder in its address:
 * without that a title everyone watched before its upgrade reads as never watched.
 */
export function watchesByTitle(rows: WatchRow[], titleByVideo: Map<string, string>): Map<string, TitleWatches> {
  const found = new Map<string, { lastWatchedAt: number; viewers: Set<string> }>()
  for (const row of rows) {
    const at = row.lastUpdated ? new Date(row.lastUpdated).getTime() : NaN
    if (!Number.isFinite(at)) continue
    const key = titleByVideo.get(row.normalizedVideoId ?? '') ?? libraryKeyFromAddress(row.videoId)
    if (!key) continue
    const title = found.get(key) ?? { lastWatchedAt: at, viewers: new Set<string>() }
    title.lastWatchedAt = Math.max(title.lastWatchedAt, at)
    title.viewers.add(String(row.userId))
    found.set(key, title)
  }
  return new Map([...found].map(([key, { lastWatchedAt, viewers }]) => [key, { lastWatchedAt, viewers: viewers.size }]))
}
