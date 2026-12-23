/**
 * @jest-environment node
 *
 * What the Library page suggests removing (src/lib/adminLibrary/ranking.ts).
 */
import { protectedBecause, removalScore, suggestRemovals } from '@src/lib/adminLibrary/ranking'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const daysAgo = (days) => NOW - days * 24 * 60 * 60 * 1000
const GB = 1e9

const title = (over = {}) => ({
  key: `movie:${over.originalTitle ?? 'A'}`,
  kind: 'movie',
  originalTitle: 'A',
  title: 'A',
  bytes: 50 * GB,
  bytesByServer: { default: over.bytes ?? 50 * GB },
  hours: 2,
  addedAt: daysAgo(400),
  lastWatchedAt: null,
  viewers: 0,
  onWatchlist: false,
  kept: false,
  deleted: false,
  rating: 6.5,
  votes: 1000,
  notes: [],
  ...over,
})

describe('what is never suggested', () => {
  test.each([
    ['one the admin keeps', { kept: true }, 'kept'],
    ['one that arrived 89 days ago', { addedAt: daysAgo(89) }, 'new'],
    ['one with no known arrival date', { addedAt: null }, 'new'],
    ['one watched 179 days ago', { lastWatchedAt: daysAgo(179), viewers: 1 }, 'watched'],
    ['one on a watchlist', { onWatchlist: true }, 'watchlist'],
  ])('%s', (_name, over, why) => {
    expect(protectedBecause(title(over), NOW)).toBe(why)
  })

  test('a title past every limit may be suggested, however good its rating', () => {
    const old = title({ addedAt: daysAgo(90), lastWatchedAt: daysAgo(180), viewers: 1, rating: 9.5 })
    expect(protectedBecause(old, NOW)).toBeNull()
  })
})

describe('the score', () => {
  test('is 100 for a year unwatched, badly rated and heavy', () => {
    expect(removalScore(title({ rating: 3, votes: 1e6 }), NOW)).toBeCloseTo(100, 0)
  })

  test('grows with the time since it was watched, and shrinks with each viewer', () => {
    const watched = (days, viewers) => removalScore(title({ lastWatchedAt: daysAgo(days), viewers }), NOW)
    expect(watched(700, 1)).toBeGreaterThan(watched(200, 1))
    expect(watched(700, 3)).toBeCloseTo(watched(700, 1) - 10)
    // Five viewers or fifty: the same
    expect(watched(700, 50)).toBe(watched(700, 5))
  })

  test('a rating from a handful of votes counts for little', () => {
    const few = removalScore(title({ rating: 1, votes: 2 }), NOW)
    const many = removalScore(title({ rating: 1, votes: 5000 }), NOW)
    expect(many - few).toBeGreaterThan(10)
  })

  test('is a number for a title with no rating, votes or length', () => {
    expect(removalScore(title({ rating: null, votes: null, hours: 0 }), NOW)).toBeGreaterThan(0)
  })
})

describe('the order', () => {
  test('puts the most space for the least missed first, and counts what it held back', () => {
    const titles = [
      title({ originalTitle: 'Small', key: 'movie:Small', bytes: 5 * GB }),
      title({ originalTitle: 'Big', key: 'movie:Big', bytes: 80 * GB }),
      title({ originalTitle: 'Seen', key: 'movie:Seen', bytes: 80 * GB, lastWatchedAt: daysAgo(200), viewers: 1 }),
      title({ originalTitle: 'Kept', key: 'movie:Kept', kept: true }),
      title({ originalTitle: 'Wanted', key: 'movie:Wanted', onWatchlist: true }),
      title({ originalTitle: 'Empty', key: 'movie:Empty', bytes: 0 }),
    ]
    const { suggestions, notSuggested } = suggestRemovals(titles, 'default', NOW)
    expect(suggestions.map(({ title: { originalTitle } }) => originalTitle)).toEqual(['Big', 'Seen', 'Small'])
    expect(notSuggested).toEqual({ kept: 1, new: 0, watched: 0, watchlist: 1 })
  })

  test('counts only what is on the server that is short of room', () => {
    const split = title({ bytes: 30 * GB, bytesByServer: { default: 10 * GB, server2: 20 * GB } })
    const elsewhere = title({ key: 'movie:B', bytesByServer: { server2: 50 * GB } })
    expect(suggestRemovals([split, elsewhere], 'default', NOW).suggestions).toEqual([{ title: split, freesBytes: 10 * GB }])
    // No server reported a drive: everything counts
    expect(suggestRemovals([split, elsewhere], null, NOW).suggestions).toHaveLength(2)
  })
})

test('a title whose files were just deleted is not suggested again before the sync drops it', () => {
  const { suggestions, notSuggested } = suggestRemovals([title({ deleted: true }), title({ originalTitle: 'B' })], 'default', NOW)
  expect(suggestions.map((suggestion) => suggestion.title.key)).toEqual(['movie:B'])
  expect(notSuggested).toEqual({ kept: 0, new: 0, watched: 0, watchlist: 0 })
})
