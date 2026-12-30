/**
 * @jest-environment node
 *
 * Two items of a list that became one card, as an admin notification
 * (src/utils/watchlist/repeatedCardNotifier.js). The lists see to it that this
 * doesn't happen (watchlistLibraryChanges.test.js), so the notice stands for a
 * fault in them. The list itself stays whole, so without it nobody would know:
 *   - what the lists settle themselves never gets here;
 *   - a repeat that lasts gives one notice a day per list, though the apps read
 *     an open list every few seconds;
 *   - the read never fails, or waits, because of it.
 */
const { ObjectId } = require('mongodb')
const { createListMongo } = require('../helpers/listMongo')

const USER_ID = '64b7f0c2a1b2c3d4e5f60718'
const PLAYLIST_ID = '64b0c0de0000000000aa7c6c'
const SECOND = 1000
const DAY = 24 * 60 * 60 * SECOND

const mockMongo = createListMongo()
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve(mockMongo.client) }))
const mockLog = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((level) => [level, jest.fn()]))
jest.mock('@src/lib/logger', () => ({ createLogger: () => mockLog, logError: jest.fn() }))
jest.mock('@src/lib/cachedAuth.js', () => ({ getSession: async () => null }))
const mockOwner = { name: 'Sam' }
jest.mock('@src/lib/userQueries', () => ({ userQueries: { find: async () => [], findById: async () => mockOwner } }))
jest.mock('@src/utils/tmdb/backendClient', () => ({ fetchTmdbFromBackend: async () => ({ data: null }) }))
jest.mock('@src/utils/config', () => ({ adminUserEmails: ['a@x'] }))
const mockAdminIds = jest.fn()
jest.mock('@src/utils/notifications/notificationDatabase', () => ({ getAdminUserIds: () => mockAdminIds() }))
const mockCreateCustom = jest.fn()
jest.mock('@src/utils/notifications/NotificationManager.js', () => ({
  NotificationManager: { createCustom: (...args) => mockCreateCustom(...args) },
}))
const mockAfter = jest.fn()
jest.mock('next/server', () => ({ after: (work) => mockAfter(work) }))

const { getMinimalCardDataForPlaylist, getUserWatchlist } = require('@src/utils/watchlist/database')
const { FULL_LIBRARY: access } = require('@src/lib/roles/libraryScope')

const docs = (name) => mockMongo.collection(name).docs
const show = (title, id, linked = []) =>
  docs('FlatTVShows').push({
    _id: new ObjectId(), type: 'tvShow', title, originalTitle: title, mediaId: `mid:${title}`,
    metadata: { id, seasons: linked.map((tmdb_id, i) => ({ season_number: i + 2, source: { tmdb_id, season_number: 1 } })) },
  })
let added = 0
const save = (fields) =>
  docs('Watchlist').push({
    _id: new ObjectId(), playlistId: new ObjectId(PLAYLIST_ID), userId: new ObjectId(USER_ID), mediaType: 'tv',
    dateAdded: new Date(2026, 0, ++added), ...fields,
  })
const itemIds = () => docs('Watchlist').map((item) => String(item._id))

let mockNow = Date.now()
const pass = (ms) => { mockNow += ms }
const settle = () => new Promise((resolve) => setImmediate(resolve))

// The list as the apps read it
const readList = async () => {
  const items = await getUserWatchlist({ access, userId: USER_ID, playlistId: PLAYLIST_ID, limit: 30 })
  const cards = await getMinimalCardDataForPlaylist(items, null, true, { access, itemsArePreResolved: true })
  await settle()
  return cards
}
// A reader that forgot to ask which items are one show, as every reader once did
const readWithoutTheRule = async (items = docs('Watchlist')) => {
  const cards = await getMinimalCardDataForPlaylist(items, null, true, { access })
  await settle()
  return cards
}
const readFor = async (ms, read) => {
  for (let passed = 0; passed < ms; passed += 6 * SECOND) {
    await read()
    pass(6 * SECOND)
  }
}
const repeatsLogged = () => mockLog.error.mock.calls.filter(([, message]) => message.includes('became the same card')).length

beforeEach(() => {
  // Past what the last test left: the combined shows' half minute
  pass(DAY)
  jest.spyOn(Date, 'now').mockImplementation(() => mockNow)
  delete globalThis[Symbol.for('nextjs-stream.watchlist.repeatedCards')]
  for (const level of Object.values(mockLog)) level.mockClear()
  mockAdminIds.mockReset().mockResolvedValue(['admin-1', 'admin-2'])
  mockCreateCustom.mockReset().mockResolvedValue([])
  // As outside a request, where after() throws
  mockAfter.mockReset().mockImplementation(() => { throw new Error('outside a request scope') })
  mockOwner.name = 'Sam'
  mockMongo.collection('FlatTVShows').docs = []
  mockMongo.collection('FlatMovies').docs = []
  mockMongo.collection('Watchlist').docs = []
  mockMongo.collection('Playlists').docs = [{ _id: new ObjectId(PLAYLIST_ID), ownerId: new ObjectId(USER_ID), name: 'My Watchlist' }]
})
afterEach(() => jest.restoreAllMocks())

describe('a repeat that lasts', () => {
  beforeEach(() => {
    show('Coast', 10, [11])
    save({ tmdbId: 10 })
    save({ tmdbId: 11 })
  })

  it('gives the admins one notice, naming the title and the list, and linking to it', async () => {
    expect(await readWithoutTheRule()).toHaveLength(1)
    pass(59 * SECOND)
    await readWithoutTheRule()
    expect(mockCreateCustom).not.toHaveBeenCalled()

    pass(1 * SECOND)
    expect(await readWithoutTheRule()).toHaveLength(1)
    expect(mockCreateCustom.mock.calls).toEqual([[
      ['admin-1', 'admin-2'],
      {
        type: 'app_error',
        title: 'Watchlist bug',
        message: '“Coast” on “My Watchlist” (Sam). The list still works. Nothing to change on it: this needs a fix in the app.',
        data: { actionUrl: `/watchlist?playlist=${PLAYLIST_ID}`, playlistId: PLAYLIST_ID, watchlistItemIds: itemIds() },
        priority: 'medium',
        category: 'admin',
        groupKey: `repeated_card_${PLAYLIST_ID}`,
      },
      true,
    ]])
  })

  it('gives no second notice that day, and one the next while it goes on', async () => {
    await readFor(10 * 60 * SECOND, readWithoutTheRule)
    expect(mockCreateCustom).toHaveBeenCalledTimes(1)
    pass(DAY)
    await readFor(10 * 60 * SECOND, readWithoutTheRule)
    expect(mockCreateCustom).toHaveBeenCalledTimes(2)
  })

  it('is the same repeat to a read that sorts the list the other way', async () => {
    await readWithoutTheRule()
    pass(60 * SECOND)
    await readWithoutTheRule([...docs('Watchlist')].reverse())
    expect(mockCreateCustom).toHaveBeenCalledTimes(1)
  })

  it('counts the other titles, and does without the names it can’t find', async () => {
    show('Meadow', 20, [21])
    show('Harbor', 30, [31])
    for (const tmdbId of [20, 21, 30, 31]) save({ tmdbId })
    mockOwner.name = undefined
    await readWithoutTheRule()
    pass(60 * SECOND)
    await readWithoutTheRule()
    expect(mockCreateCustom.mock.calls[0][1].message).toMatch(/^“Coast” and 2 more on “My Watchlist”\. /)
  })

  it('is told once the response is sent', async () => {
    mockAfter.mockReset()
    await readWithoutTheRule()
    pass(60 * SECOND)
    await readWithoutTheRule()
    expect(mockCreateCustom).not.toHaveBeenCalled()
    await mockAfter.mock.calls[0][0]()
    expect(mockCreateCustom).toHaveBeenCalledTimes(1)
  })

  it('doesn’t fail the read when it can’t be told, and the next read tries again', async () => {
    mockCreateCustom.mockRejectedValueOnce(new Error('no database'))
    await readWithoutTheRule()
    pass(60 * SECOND)
    expect(await readWithoutTheRule()).toHaveLength(1)
    expect(mockLog.error).toHaveBeenCalledWith(expect.objectContaining({ playlistId: PLAYLIST_ID }), 'Could not notify admins of a repeated card')
    await readWithoutTheRule()
    expect(mockCreateCustom).toHaveBeenCalledTimes(2)
  })

  it('starts over when it is seen again more than a week later', async () => {
    await readWithoutTheRule()
    pass(8 * DAY)
    await readWithoutTheRule()
    expect(mockCreateCustom).not.toHaveBeenCalled()
  })

  it('says so in the log when there is no admin to tell', async () => {
    mockAdminIds.mockResolvedValue([])
    await readFor(5 * 60 * SECOND, readWithoutTheRule)
    expect(mockCreateCustom).not.toHaveBeenCalled()
    expect(mockLog.warn).toHaveBeenCalledTimes(1)
  })
})

describe('what the lists settle themselves never gets here', () => {
  it('shows combined while the list is open', async () => {
    show('Coast', 10)
    show('Coast II', 11)
    save({ tmdbId: 10 })
    save({ tmdbId: 11 })
    expect(await readList()).toHaveLength(2)
    expect(repeatsLogged()).toBe(0)

    docs('FlatTVShows').length = 0
    show('Coast', 10, [11])
    await readFor(5 * 60 * SECOND, async () => expect(await readList()).toHaveLength(1))
    expect(repeatsLogged()).toBe(0)
    expect(mockCreateCustom).not.toHaveBeenCalled()
  })

  it('a title that has been given a TMDB id, on the list under both', async () => {
    show('Coast', 10)
    save({ libraryMediaId: 'mid:Coast' })
    save({ tmdbId: 10 })
    await readFor(5 * 60 * SECOND, async () => expect(await readList()).toHaveLength(1))
    expect(repeatsLogged()).toBe(0)
    expect(docs('Watchlist')).toHaveLength(1)
    expect(mockCreateCustom).not.toHaveBeenCalled()
  })

})
