/**
 * @jest-environment node
 *
 * The Library list and its address (src/lib/adminLibrary/view.ts).
 */
import { applyView, PAGE_SIZE, readView, viewHref } from '@src/lib/adminLibrary/view'

const GIB = 1024 ** 3
const title = (name, over = {}) => ({
  key: `movie:${name}`, kind: 'movie', title: name, originalTitle: name, quality: '1080p', bytes: 10 * GIB, hours: 2,
  addedAt: 1, lastWatchedAt: null, viewers: 0, onWatchlist: false, kept: false, ...over,
})
const names = (titles, params) => applyView(titles, readView(params)).rows.map((row) => row.title)

describe('the address', () => {
  test('of the plain list has nothing in it, and the rest reads back as written', () => {
    expect(viewHref(readView({}))).toBe('/admin/media')
    const view = readView({ q: ' the end? ', type: 'tv', show: '4k', sort: 'size', dir: 'asc', page: '3' })
    const href = viewHref(view, { page: view.page })
    expect(readView(Object.fromEntries(new URL(href, 'http://x').searchParams))).toEqual(view)
    expect(view.q).toBe('the end?')
  })

  test('falls back to the default for anything it does not know', () => {
    const odd = { q: ['a', 'b'], type: 'books', show: 'constructor', sort: '__proto__', dir: 'up', page: '-4', view: 'x' }
    expect(readView(odd)).toEqual(readView({}))
  })

  test('returns to the first page when the list changes', () => {
    const view = readView({ page: '4' })
    expect(viewHref(view, { kind: 'tv' })).toBe('/admin/media?type=tv')
    expect(viewHref(view, { page: 5 })).toBe('/admin/media?page=5')
  })
})

describe('the list', () => {
  const titles = [
    title('beta', { bytes: 100 * GIB, lastWatchedAt: 50, addedAt: 3 }),
    title('Alpha', { quality: '4K HDR10', onWatchlist: true, addedAt: 2 }),
    title('Gamma 10', { kind: 'tv', key: 'tv:Gamma 10', kept: true, lastWatchedAt: 90 }),
    title('Gamma 9', { bytes: 0, hours: 0, originalTitle: 'Old Name' }),
  ]

  test('is in title order, whatever the letter case, with numbers in number order', () => {
    expect(names(titles, {})).toEqual(['Alpha', 'beta', 'Gamma 9', 'Gamma 10'])
  })

  test('sorts by a column, largest or latest first, and never watched counts as the oldest', () => {
    expect(names(titles, { sort: 'size' })[0]).toBe('beta')
    expect(names(titles, { sort: 'watched' }).slice(0, 2)).toEqual(['Gamma 10', 'beta'])
    expect(names(titles, { sort: 'watched', dir: 'asc' }).at(-1)).toBe('Gamma 10')
    expect(names(titles, { sort: 'added' })[0]).toBe('beta')
  })

  test.each([
    [{ show: '4k' }, ['Alpha']],
    [{ show: 'unwatched' }, ['Alpha']],
    [{ show: 'heavy' }, ['beta']],
    [{ show: 'watchlist' }, ['Alpha']],
    [{ show: 'kept' }, ['Gamma 10']],
    [{ type: 'tv' }, ['Gamma 10']],
    [{ q: 'GAMMA', type: 'movies' }, ['Gamma 9']],
    [{ q: 'old name' }, ['Gamma 9']],
  ])('%j shows %j', (params, expected) => {
    expect(names(titles, params)).toEqual(expected)
  })

  test('comes a page at a time, and a page past the end is the last one', () => {
    const many = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => title(`T${i}`))
    expect(applyView(many, readView({}))).toMatchObject({ total: PAGE_SIZE + 1, page: 1, pages: 2 })
    expect(applyView(many, readView({ page: '99' }))).toMatchObject({ page: 2, rows: [{ title: `T${PAGE_SIZE}` }] })
    expect(applyView([], readView({}))).toEqual({ rows: [], total: 0, page: 1, pages: 1 })
  })
})
