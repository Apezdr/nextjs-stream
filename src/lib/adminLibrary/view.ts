// src/lib/adminLibrary/view.ts
// The Library list as its address describes it: which titles, in what order,
// which page. Pure.
import { gbPerHour } from './format'
import type { LibraryKind, LibraryTitle } from './types'

export const LIBRARY_PATH = '/admin/media'
export const PAGE_SIZE = 50
/** What "over 30 GB per hour" means: about the rate of an untouched 4K disc. */
export const HEAVY_GB_PER_HOUR = 30

export const FILTERS = [
  { value: 'all', label: 'everything' },
  { value: '4k', label: 'only 4K' },
  { value: 'unwatched', label: 'only never watched' },
  { value: 'heavy', label: `only over ${HEAVY_GB_PER_HOUR} GB per hour` },
  { value: 'watchlist', label: 'only on a watchlist' },
  { value: 'kept', label: 'only the ones you keep' },
] as const
export type Filter = (typeof FILTERS)[number]['value']

const MATCHES: Record<Filter, (title: LibraryTitle) => boolean> = {
  all: () => true,
  '4k': (title) => title.quality?.startsWith('4K') ?? false,
  // A title with no file cannot have been watched, which says nothing about it
  unwatched: (title) => title.lastWatchedAt === null && title.bytes > 0,
  heavy: (title) => (gbPerHour(title) ?? 0) > HEAVY_GB_PER_HOUR,
  watchlist: (title) => title.onWatchlist,
  kept: (title) => title.kept,
}

const SORTS: Record<string, { value: (title: LibraryTitle) => number; firstDirection: 'asc' | 'desc' }> = {
  size: { value: (title) => title.bytes, firstDirection: 'desc' },
  // Never watched is the longest ago of all
  watched: { value: (title) => title.lastWatchedAt ?? 0, firstDirection: 'desc' },
  added: { value: (title) => title.addedAt ?? 0, firstDirection: 'desc' },
}
export type Sort = 'title' | 'size' | 'watched' | 'added'
export type Direction = 'asc' | 'desc'

/** The direction a column sorts in when it is first chosen. */
export const firstDirection = (sort: Sort): Direction => SORTS[sort]?.firstDirection ?? 'asc'

export interface LibraryView {
  tab: 'titles' | 'space'
  q: string
  kind: LibraryKind | null
  filter: Filter
  sort: Sort
  direction: Direction
  page: number
}

type SearchParams = Record<string, string | string[] | undefined>

/** The view an address asks for. Anything it does not say, or gets wrong, is the default. */
export function readView(params: SearchParams): LibraryView {
  const read = (name: string) => (typeof params[name] === 'string' ? params[name] : '')
  const type = read('type')
  const filter = FILTERS.find(({ value }) => value === read('show'))?.value ?? 'all'
  const sort = (['title', 'size', 'watched', 'added'] as const).find((value) => value === read('sort')) ?? 'title'
  const direction = (['asc', 'desc'] as const).find((value) => value === read('dir')) ?? firstDirection(sort)
  return {
    tab: read('view') === 'space' ? 'space' : 'titles',
    q: read('q').trim(),
    kind: type === 'movies' ? 'movie' : type === 'tv' ? 'tv' : null,
    filter,
    sort,
    direction,
    page: Math.max(1, Number.parseInt(read('page'), 10) || 1),
  }
}

/** The address of a view, with some of it changed. Another list starts at its first page. */
export function viewHref(view: LibraryView, change: Partial<LibraryView> = {}): string {
  const next = { ...view, page: 1, ...change }
  const params = new URLSearchParams()
  if (next.tab === 'space') params.set('view', 'space')
  if (next.q) params.set('q', next.q)
  if (next.kind) params.set('type', next.kind === 'tv' ? 'tv' : 'movies')
  if (next.filter !== 'all') params.set('show', next.filter)
  if (next.sort !== 'title') params.set('sort', next.sort)
  if (next.direction !== firstDirection(next.sort)) params.set('dir', next.direction)
  if (next.page > 1) params.set('page', String(next.page))
  const query = params.toString()
  return query ? `${LIBRARY_PATH}?${query}` : LIBRARY_PATH
}

const TITLE_ORDER = new Intl.Collator('en', { sensitivity: 'base', numeric: true })
const byTitle = (a: LibraryTitle, b: LibraryTitle) =>
  TITLE_ORDER.compare(a.title, b.title) || a.key.localeCompare(b.key)

export interface LibraryPage {
  rows: LibraryTitle[]
  total: number
  page: number
  pages: number
}

/** The page of titles a view shows. A page past the end is the last one. */
export function applyView(titles: LibraryTitle[], view: LibraryView): LibraryPage {
  const words = view.q.toLowerCase()
  const found = titles.filter(
    (title) =>
      (view.kind === null || title.kind === view.kind) &&
      MATCHES[view.filter](title) &&
      (!words || title.title.toLowerCase().includes(words) || title.originalTitle.toLowerCase().includes(words))
  )

  const sign = view.direction === 'asc' ? 1 : -1
  const sort = SORTS[view.sort]
  found.sort((a, b) => (sort ? sign * (sort.value(a) - sort.value(b)) || byTitle(a, b) : sign * byTitle(a, b)))

  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE))
  const page = Math.min(view.page, pages)
  return { rows: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: found.length, page, pages }
}
