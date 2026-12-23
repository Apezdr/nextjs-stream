// src/lib/adminLibrary/types.ts
// A title as the admin Library page reads it. No imports: client components use these too.

export type LibraryKind = 'movie' | 'tv'

/**
 * A title's name in the library: its kind and its folder (originalTitle), which
 * is unique per kind and stays the same when its display title changes.
 */
export const libraryKey = (kind: LibraryKind, originalTitle: string): string => `${kind}:${originalTitle}`

export const isLibraryKey = (key: unknown): key is string =>
  typeof key === 'string' && key.length <= 1000 && /^(movie|tv):./.test(key)

export interface LibraryTitle {
  key: string
  kind: LibraryKind
  id: string
  tmdbId: number | null
  title: string
  originalTitle: string
  posterURL: string | null
  /** "2019", or "2015–2019" / "2015 to now" for a show. */
  years: string | null
  seasons: number
  episodes: number
  /** "4K Dolby Vision"; for a show, what most of its episodes are. */
  quality: string | null
  bytes: number
  /** bytes by the server whose copy the app plays. */
  bytesByServer: Record<string, number>
  hours: number
  /** When it arrived (ms). */
  addedAt: number | null
  /** The last time anyone watched any of it (ms); null for never. */
  lastWatchedAt: number | null
  viewers: number
  onWatchlist: boolean
  /** An admin chose to keep it: never suggested for removal. */
  kept: boolean
  /** Its files were deleted from this page, or are being deleted; a sync then drops it from the library. */
  deleted: boolean
  rating: number | null
  votes: number | null
  /** What is wrong or unusual about it, in words; empty for nearly every title. */
  notes: string[]
}
