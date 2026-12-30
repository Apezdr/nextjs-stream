/**
 * @jest-environment node
 *
 * What a list shows when the library changes under it. A list item names a
 * title by a TMDB id (or by the library's own id for one that has none), and
 * the library can change what that id means: folders are combined into one
 * show, a title is matched to another TMDB entry, leaves, or comes back. Two
 * series combined into one show once gave a list two cards with the same id;
 * the phone app left the first place in the list empty.
 *
 * So: every way the library can change (CHANGES), against every way a list is
 * read (READERS), through the routes the website and the apps call. Whatever
 * the change:
 *   - no two cards of a list share an id: clients key on it;
 *   - each title is there once, in the list's order, over all its pages;
 *   - every count agrees with the cards;
 *   - the in-list button knows each title, and taking it off takes it off.
 * A new kind of merge, split or re-match gets a row in CHANGES.
 */
const { ObjectId } = require('mongodb')
const { createListMongo } = require('../helpers/listMongo')

const mockUserId = '64b7f0c2a1b2c3d4e5f60718'
const PLAYLIST_ID = '64b0c0de0000000000aa7c6c'

const mockMongo = createListMongo()
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve(mockMongo.client) }))
const mockLog = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((level) => [level, jest.fn()]))
jest.mock('@src/lib/logger', () => ({ createLogger: () => mockLog, logError: jest.fn() }))
jest.mock('@src/utils/rateLimiter', () => ({ RATE_LIMITS: {}, checkRateLimit: () => ({ isLimited: false }), createRateLimitHeaders: () => ({}) }))
const mockUser = { id: mockUserId, role: 'admin' }
jest.mock('@src/lib/roles/gates', () => ({ approvedGate: { route: async () => mockUser }, adminGate: { route: async () => mockUser } }))
jest.mock('@src/lib/roles/libraryAccess', () => ({
  libraryAccessFor: async () => require('@src/lib/roles/libraryScope').FULL_LIBRARY,
  libraryScopeIndex: async () => null,
}))
jest.mock('@src/lib/cachedAuth.js', () => ({ getSession: async () => ({ user: mockUser }) }))
jest.mock('@src/lib/userQueries', () => ({ userQueries: { find: async () => [], findById: async (id) => ({ _id: id, name: 'Someone' }) } }))
jest.mock('@src/utils/backendAuth', () => ({ getBackendAuthHeaders: async () => ({}) }))
jest.mock('@src/utils/watchHistoryUtils', () => ({}))
jest.mock('@src/utils/cache/horizontalListData', () => ({}))
jest.mock('@src/utils/flatRecommendations', () => ({}))
jest.mock('@src/utils/flatDatabaseUtils', () => ({}))
// TMDB has every title but 404, which it has deleted
jest.mock('@src/utils/tmdb/backendClient', () => ({
  fetchTmdbFromBackend: async (path, { tmdb_id: id }) => {
    if (id === 404) throw Object.assign(new Error('gone'), { statusCode: 404, response: { body: '{"code":"TMDB_NOT_FOUND"}' } })
    return { data: { id, title: `TMDB ${id}`, release_date: '2001-01-01' } }
  },
}))

const { GET: watchlistGet, POST: watchlistPost, DELETE: watchlistDelete } = require('@src/app/api/authenticated/watchlist/route')
const { GET: contentGet } = require('@src/app/api/authenticated/watchlist-content/route')
const { GET: rowGet } = require('@src/app/api/authenticated/horizontal-list/route')
const { getHomeRows } = require('@src/utils/watchlist/homeRows')
const { REVISION, bumpRevision } = require('@src/utils/changes/revisions')

const url = (path, params) => `https://cinema.example/api/authenticated/${path}?${new URLSearchParams(params)}`
const json = async (response) => {
  const body = await (await response).json()
  if (body.error) throw new Error(JSON.stringify(body))
  return body
}
const get = (handler, path, params) => json(handler(new Request(url(path, params))))

// ---- the library and the list

const library = (name, type, title, metadata, fields = {}) =>
  mockMongo.collection(name).docs.push({ _id: new ObjectId(), type, title, originalTitle: title, mediaId: `mid:${title}`, posterURL: '/p.jpg', metadata, ...fields })
const show = (title, id, linked = [], fields) =>
  library('FlatTVShows', 'tvShow', title, {
    id, first_air_date: '2006-03-05',
    seasons: [{ season_number: 1 }, ...linked.map((tmdb_id, i) => ({ season_number: i + 2, source: { tmdb_id, season_number: 1 } }))],
  }, fields)
const film = (title, id, fields) => library('FlatMovies', 'movie', title, { ...(id ? { id } : {}), release_date: new Date('2003-01-01') }, { primaryContainer: 'mp4', ...fields })
const emptyLibrary = () => ['FlatTVShows', 'FlatMovies'].forEach((name) => (mockMongo.collection(name).docs = []))

let day = 0
const save = (mediaType, key, title) => {
  const item = {
    _id: new ObjectId(), playlistId: new ObjectId(PLAYLIST_ID), userId: new ObjectId(mockUserId), mediaType, title,
    ...(typeof key === 'number' ? { tmdbId: key } : { libraryMediaId: key }),
    dateAdded: new Date(2026, 0, ++day), dateUpdated: new Date(2026, 0, day),
  }
  mockMongo.collection('Watchlist').docs.push(item)
  return item
}

// The list, in the order its items were added, and the library it was filled from
const fill = () => {
  emptyLibrary()
  film('Harbor', 1)
  show('Coast', 10)
  show('Coast II', 11)
  show('Coast III', 12)
  film('Lantern', 2)
  save('movie', 1, 'Harbor')
  save('tv', 10, 'Coast')
  save('movie', 77, 'Not Here')
  save('tv', 11, 'Coast II')
  save('tv', 12, 'Coast III')
  save('movie', 2, 'Lantern')
}

const films = () => { film('Harbor', 1); film('Lantern', 2) }
/**
 * What happens to the library, and the titles the list then has, oldest item
 * first (`newest`: when a list with its newest first puts a title elsewhere).
 * `gone`: not in the library. `oneShow`: saved ids that now mean one show.
 */
const CHANGES = {
  'nothing changes': { to: () => fillLibrary(), titles: ['Harbor', 'Coast', 'TMDB 77', 'Coast II', 'Coast III', 'Lantern'], gone: ['TMDB 77'] },
  'two series become seasons of a third': {
    to: () => { films(); show('Coast', 10, [11, 12]) }, oneShow: [10, 11, 12],
    titles: ['Harbor', 'Coast', 'TMDB 77', 'Lantern'], newest: ['Harbor', 'TMDB 77', 'Coast', 'Lantern'], gone: ['TMDB 77'],
  },
  'a show keeps one series and gains another; the third stays its own': {
    to: () => { films(); show('Coast', 10, [11]); show('Coast III', 12) }, oneShow: [10, 11],
    titles: ['Harbor', 'Coast', 'TMDB 77', 'Coast III', 'Lantern'], newest: ['Harbor', 'TMDB 77', 'Coast', 'Coast III', 'Lantern'], gone: ['TMDB 77'],
  },
  'the combined show goes by an id the list never held': {
    to: () => { films(); show('Coast Collected', 99, [10, 11, 12]) }, oneShow: [10, 11, 12],
    titles: ['Harbor', 'Coast Collected', 'TMDB 77', 'Lantern'], newest: ['Harbor', 'TMDB 77', 'Coast Collected', 'Lantern'], gone: ['TMDB 77'],
  },
  'a season is linked to a series the library also has on its own': {
    to: () => { films(); show('Coast', 10, [11, 12]); show('Coast II', 11) }, oneShow: [10, 12],
    titles: ['Harbor', 'Coast', 'TMDB 77', 'Coast II', 'Lantern'], newest: ['Harbor', 'TMDB 77', 'Coast II', 'Coast', 'Lantern'], gone: ['TMDB 77'],
  },
  'two folders are matched to one film': {
    to: () => { fillLibrary(); film('Harbor (Director’s Cut)', 1) },
    titles: [/^Harbor/, 'Coast', 'TMDB 77', 'Coast II', 'Coast III', 'Lantern'], gone: ['TMDB 77'],
  },
  'a film is matched to another TMDB entry': {
    to: () => { fillLibrary(); mockMongo.collection('FlatMovies').docs.find((doc) => doc.title === 'Harbor').metadata.id = 500 },
    titles: ['TMDB 1', 'Coast', 'TMDB 77', 'Coast II', 'Coast III', 'Lantern'], gone: ['TMDB 1', 'TMDB 77'],
  },
  'every title leaves the library': {
    to: () => {}, titles: ['TMDB 1', 'TMDB 10', 'TMDB 77', 'TMDB 11', 'TMDB 12', 'TMDB 2'],
    gone: ['TMDB 1', 'TMDB 10', 'TMDB 77', 'TMDB 11', 'TMDB 12', 'TMDB 2'],
  },
}
function fillLibrary() {
  films(); show('Coast', 10); show('Coast II', 11); show('Coast III', 12)
}

// ---- the ways a list is read, page by page, and what each says it holds

const LIMIT = 2
async function pages(read) {
  const cards = []
  for (let page = 0; page < 10; page++) {
    const got = await read(page)
    cards.push(...got)
    if (got.length < LIMIT) break
  }
  return cards
}
const READERS = {
  'the list page': async () => ({
    cards: await pages(async (page) => (await get(watchlistGet, 'watchlist', { action: 'playlist-items', playlistId: PLAYLIST_ID, page, limit: LIMIT })).items),
    count: (await get(watchlistGet, 'watchlist', { action: 'list', playlistId: PLAYLIST_ID, countOnly: 'true' })).count,
  }),
  'the apps’ My List': async () => {
    const read = (page) => get(contentGet, 'watchlist-content', { action: 'content', playlistId: PLAYLIST_ID, page, limit: LIMIT, includeUnavailable: 'true' })
    return { cards: await pages(async (page) => (await read(page)).currentItems), count: (await read(0)).pagination.totalResults }
  },
  'a home row': async () => ({
    cards: await pages(async (page) => (await get(rowGet, 'horizontal-list', { type: 'playlist', playlistId: PLAYLIST_ID, page, limit: LIMIT })).currentItems),
    count: (await getHomeRows(mockUserId)).available[0].itemCount,
  }),
}
const setOrder = (sort) => Object.assign(mockMongo.collection('Playlists').docs[0], sort)
const sameTitles = (cards, titles) => {
  expect(cards).toHaveLength(titles.length)
  cards.forEach((card, i) => expect(card.title).toEqual(titles[i] instanceof RegExp ? expect.stringMatching(titles[i]) : titles[i]))
}

const now = Date.now()
beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  mockLog.error.mockClear()
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {})
  day = 0
  mockMongo.collection('Watchlist').docs = []
  mockMongo.collection('Playlists').docs = [{ _id: new ObjectId(PLAYLIST_ID), ownerId: new ObjectId(mockUserId), name: 'Mine', isDefault: true, sortBy: 'dateAdded', sortOrder: 'desc' }]
  fill()
  bumpRevision(REVISION.LIBRARY)
})
afterEach(() => jest.restoreAllMocks())

describe.each(Object.entries(CHANGES))('%s', (_, { to, titles, newest = titles, gone, oneShow = [] }) => {
  // The list is read, the library changes, and the next read is right: no time passes
  beforeEach(async () => {
    await READERS['the list page']()
    emptyLibrary()
    to()
    bumpRevision(REVISION.LIBRARY)
  })

  it.each(Object.keys(READERS))('%s: each title once, with an id of its own, in order and counted', async (reader) => {
    const read = async (sort) => {
      setOrder(sort)
      const { cards, count } = await READERS[reader]()
      expect(new Set(cards.map((card) => card.id)).size).toBe(cards.length)
      expect(count).toBe(cards.length)
      return cards
    }
    sameTitles(await read({ sortBy: 'dateAdded', sortOrder: 'desc' }), [...newest].reverse())
    sameTitles(await read({ sortBy: 'dateAdded', sortOrder: 'asc' }), titles)
    // A list arranged by hand, oldest first: a combined show keeps its first place
    const customOrder = mockMongo.collection('Watchlist').docs.map((item) => String(item._id))
    sameTitles(await read({ sortBy: 'custom', customOrder }), titles)
    expect((await read({ sortBy: 'title', sortOrder: 'asc' })).length).toBe(titles.length)
  })

  it('an available-only list and its count leave out what the library doesn’t have', async () => {
    setOrder({ sortBy: 'dateAdded', sortOrder: 'asc' })
    const read = (page) => get(contentGet, 'watchlist-content', { action: 'content', playlistId: PLAYLIST_ID, page, limit: LIMIT, includeUnavailable: 'false' })
    const cards = await pages(async (page) => (await read(page)).currentItems)
    sameTitles(cards, titles.filter((title) => !gone.includes(title)))
    expect((await read(0)).pagination.totalResults).toBe(cards.length)
  })

  it('the button knows every title on the list, and taking each off empties it', async () => {
    const saved = [...mockMongo.collection('Watchlist').docs]
    const inList = async ({ mediaType, tmdbId }) =>
      (await get(watchlistGet, 'watchlist', { action: 'status', playlistId: PLAYLIST_ID, mediaType, tmdbId })).inWatchlist
    for (const item of saved) expect(await inList(item)).toBe(true)

    const cards = await pages(async (page) =>
      (await get(watchlistGet, 'watchlist', { action: 'playlist-items', playlistId: PLAYLIST_ID, page, limit: LIMIT })).items)
    for (const [i, card] of cards.entries()) {
      await json(watchlistDelete(new Request(url('watchlist', { action: 'remove', id: card.id }), { method: 'DELETE' })))
      const { count } = await get(watchlistGet, 'watchlist', { action: 'list', playlistId: PLAYLIST_ID, countOnly: 'true' })
      expect(count).toBe(cards.length - i - 1)
    }
    for (const item of saved) expect(await inList(item)).toBe(false)
  })

  it('a title the list holds is not added again, under any of its ids', async () => {
    const list = mockMongo.collection('Watchlist')
    const saved = [...list.docs]
    const add = async ({ mediaType, tmdbId, title }) =>
      (await watchlistPost(new Request(url('watchlist', { action: 'add' }), { method: 'POST', body: JSON.stringify({ mediaType, tmdbId, title, playlistId: PLAYLIST_ID }) }))).status
    for (const item of saved) expect(await add(item)).toBe(409)

    for (const held of saved) {
      for (const other of saved.filter((item) => item !== held)) {
        list.docs = [held]
        const sameShow = oneShow.includes(held.tmdbId) && oneShow.includes(other.tmdbId)
        expect(await add(other)).toBe(sameShow ? 409 : 201)
      }
    }
  })
})

describe('a title found on the list twice is settled by the read that finds it', () => {
  const whole = async (read, titles) => {
    const cards = await read()
    sameTitles(cards, titles)
    expect(new Set(cards.map((card) => card.id)).size).toBe(cards.length)
    expect(mockLog.error).not.toHaveBeenCalled()
  }
  const inOnePage = {
    'the list page': async () => (await get(watchlistGet, 'watchlist', { action: 'playlist-items', playlistId: PLAYLIST_ID, page: 0, limit: 30 })).items,
    'the apps’ My List': async () => (await get(contentGet, 'watchlist-content', { action: 'content', playlistId: PLAYLIST_ID, page: 0, limit: 30, includeUnavailable: 'true' })).currentItems,
    'a home row': async () => (await get(rowGet, 'horizontal-list', { type: 'playlist', playlistId: PLAYLIST_ID, page: 0, limit: 30 })).currentItems,
  }

  // The sync has written the combined show and not yet said that the library changed
  it.each(Object.entries(inOnePage))('%s: series combined since the last read', async (_, read) => {
    await read()
    emptyLibrary()
    CHANGES['two series become seasons of a third'].to()
    await whole(read, ['Lantern', 'Coast', 'TMDB 77', 'Harbor'])
  })

  // Saved under the library's id, given a TMDB id since, and on the list under that too
  it.each(Object.entries(inOnePage))('%s: a title saved under both its ids', async (_, read) => {
    film('Meadow', 300, { mediaId: 'mid:meadow' })
    save('movie', 'mid:meadow', 'Meadow')
    save('movie', 300, 'Meadow')
    await whole(read, ['Meadow', 'Lantern', 'Coast III', 'Coast II', 'TMDB 77', 'Coast', 'Harbor'])
    expect(mockMongo.collection('Watchlist').docs.filter((item) => item.title === 'Meadow')).toHaveLength(1)
  })
})
