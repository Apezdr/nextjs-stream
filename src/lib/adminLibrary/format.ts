// src/lib/adminLibrary/format.ts
// How the Library page writes sizes, rates and dates. Pure, for server and client.

const GIB = 1024 ** 3
const TIB = 1024 ** 4
const DAY_MS = 24 * 60 * 60 * 1000

/** "142 GB", "1.07 TB", "0.6 GB". 1024-based, like the file sizes on the title pages. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 GB'
  if (bytes >= 999.5 * GIB) return `${(bytes / TIB).toFixed(bytes >= 10 * TIB ? 1 : 2)} TB`
  const gb = bytes / GIB
  return `${gb >= 10 ? Math.round(gb) : Math.max(gb, 0.1).toFixed(1)} GB`
}

/** GB for each hour of video, or null when the length is not known. */
export function gbPerHour(title: { bytes: number; hours: number }): number | null {
  return title.hours > 0 && title.bytes > 0 ? title.bytes / GIB / title.hours : null
}

/** "71 GB per hour", or null when the length is not known. */
export function formatRate(title: { bytes: number; hours: number }): string | null {
  const rate = gbPerHour(title)
  if (rate === null) return null
  return `${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} GB per hour`
}

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/** "Apr 2025". */
export const formatMonth = (at: number | null): string => (at === null ? 'Unknown' : MONTH.format(at))

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** "Never", "5 days ago", "3 weeks ago", then the month. Elapsed time, so no time zone is needed. */
export function formatLastWatched(at: number | null, now: number): string {
  if (at === null) return 'Never'
  const days = Math.floor((now - at) / DAY_MS)
  if (days < 1) return 'Under a day ago'
  if (days < 14) return `${plural(days, 'day')} ago`
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`
  return formatMonth(at)
}

/** formatLastWatched inside a line of its own: "never watched", "last watched Dec 2024". */
export function lastWatchedWords(watched: string): string {
  return watched === 'Never' ? 'never watched' : `last watched ${watched.replace(/^Under/, 'under')}`
}

/** "Just now", "12 minutes ago", "3 hours ago", "2 days ago"; null for a date that does not parse. */
export function formatAgo(value: string | number | Date | null | undefined, now: number): string | null {
  const at = value === null || value === undefined ? NaN : new Date(value).getTime()
  if (!Number.isFinite(at)) return null
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  if (minutes < 60 * 24) return `${plural(Math.floor(minutes / 60), 'hour')} ago`
  return `${plural(Math.floor(minutes / 60 / 24), 'day')} ago`
}

export const formatCount = (count: number): string => count.toLocaleString('en-US')

export const formatTitles = (count: number): string => `${formatCount(count)} ${count === 1 ? 'title' : 'titles'}`

/** "2015–2019, 5 seasons, 62 episodes", or a movie's year. */
export function formatDetail(title: { kind: string; years: string | null; seasons: number; episodes: number }): string {
  const parts = [title.years]
  if (title.kind === 'tv') parts.push(plural(title.seasons, 'season'), plural(title.episodes, 'episode'))
  return parts.filter(Boolean).join(', ')
}

/** Where a title's editor is. */
export const editorHref = (title: { kind: string; id: string }): string =>
  `/admin/media/${title.kind === 'tv' ? 'tv' : 'movies'}/${title.id}`
