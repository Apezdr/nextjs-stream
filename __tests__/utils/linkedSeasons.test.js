/**
 * @jest-environment node
 *
 * A show TMDB lists as a separate series per season goes by all of their ids
 * (src/utils/media/tmdbIds.js). Here: what reads one title by TMDB id, over an
 * in-memory Media database. The watchlist's own reads are in
 * watchlistLibraryKeyed.test.js.
 */
const { createMemoryMongo } = require('../helpers/memoryMongo')

const mockMongo = createMemoryMongo()
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve(mockMongo.client) }))
jest.mock('@src/lib/cachedAuth.js', () => ({ getSession: jest.fn() }))
jest.mock('@src/lib/userQueries', () => ({ userQueries: {} }))
jest.mock('@src/utils/tmdb/backendClient', () => ({ fetchTmdbFromBackend: jest.fn() }))
jest.mock('@src/lib/roles/gates', () => ({ approvedGate: { route: jest.fn(async () => ({ id: 'u1', role: 'admin' })) } }))

const { linkedTmdbIds, titlesByTmdbId } = require('@src/utils/media/tmdbIds')
const { checkCatalog } = require('@src/lib/arr/catalog')
const { POST: findInternal } = require('@src/app/api/authenticated/watchlist/find-internal/route')
const { getFlatRequestedMedia } = require('@src/utils/flatDatabaseUtils')
const { findLibraryTitleIdentity } = require('@src/utils/watchlist/database')
const { FULL_LIBRARY } = require('@src/lib/roles/libraryScope')

const DREAD = '64b7f0c2a1b2c3d4e5f60701'
const OTHER = '64b7f0c2a1b2c3d4e5f60702'
const COMBINED = '64b7f0c2a1b2c3d4e5f60703'
const source = { tmdb_id: 33, season_number: 1 }
const seasons = [{ season_number: 1, name: 'One' }, { season_number: 3, name: 'Salt and Ash', source }]
const dread = { _id: DREAD, title: 'The Dread', originalTitle: 'The Dread', metadata: { id: 10, seasons } }

const insert = (name, ...documents) => mockMongo.client.db('Media').collection(name).insertMany(documents)
beforeAll(async () => {
  // Its second season is linked to a series the library also has on its own
  const combined = { _id: COMBINED, title: 'Combined', originalTitle: 'Combined', metadata: { id: 50, seasons: [{ season_number: 2, source: { tmdb_id: 44, season_number: 1 } }] } }
  await insert('FlatTVShows', dread, combined, { _id: OTHER, title: 'Other', originalTitle: 'Other', metadata: { id: 44 } })
  await insert('FlatMovies', { _id: 'm33', title: 'A Film', originalTitle: 'A Film', metadata: { id: 34 } })
  await insert('FlatSeasons', ...seasons.map((metadata, i) => ({ _id: `s${i}`, showId: DREAD, seasonNumber: metadata.season_number, metadata })))
  await insert('FlatEpisodes', ...seasons.map((metadata, i) => ({
    _id: `e${i}`, showId: DREAD, seasonId: `s${i}`, seasonNumber: metadata.season_number, episodeNumber: 1, title: 'First', videoURL: 'https://files.example/v.mp4', metadata: {},
  })))
})

describe('the ids a title goes by', () => {
  it('its own, and each linked series once', () => {
    const own = { season_number: 4, source: { tmdb_id: 10, season_number: 1 } }
    expect(linkedTmdbIds({ metadata: { id: 10, seasons: [...seasons, { ...seasons[1], season_number: 5 }, own] } })).toEqual([33])
    expect(linkedTmdbIds({ metadata: { id: 10 } })).toEqual([])
    expect(linkedTmdbIds({})).toEqual([])
  })

  it('a title’s own id is that title, whichever comes first', () => {
    const own = { title: 'Salt and Ash', metadata: { id: 33 } }
    for (const titles of [[dread, own], [own, dread]]) {
      expect(titlesByTmdbId(titles).get(33)).toBe(own)
      expect(titlesByTmdbId(titles).get(10)).toBe(dread)
    }
  })
})

describe('sending a title to Sonarr', () => {
  it('a series that is a season of a library show is in the library, and its folder is that show’s', async () => {
    expect(await checkCatalog('tv', 33, 'The Dread')).toEqual({ inLibrary: true, folderTakenBy: null })
    expect(await checkCatalog('tv', 10, 'The Dread')).toEqual({ inLibrary: true, folderTakenBy: null })
  })

  it('any other is not, nor a film with the number', async () => {
    expect(await checkCatalog('tv', 55, 'The Dread')).toEqual({ inLibrary: false, folderTakenBy: { title: 'The Dread' } })
    expect(await checkCatalog('movie', 33, null)).toEqual({ inLibrary: false, folderTakenBy: null })
  })
})

it('find-internal answers with the show', async () => {
  const find = async (body) => (await (await findInternal(new Request('https://cinema.example/', { method: 'POST', body: JSON.stringify(body) }))).json()).media
  expect(await find({ tmdbId: 33, mediaType: 'tv' })).toMatchObject({ id: DREAD, title: 'The Dread', tmdbId: 10 })
  expect(await find({ tmdbId: 55, mediaType: 'tv' })).toBeNull()
  // The title whose own id it is, though the show with a season of it is found first
  expect(await find({ tmdbId: 44, mediaType: 'tv' })).toMatchObject({ id: OTHER, title: 'Other' })
})

it('the library names a show’s linked series beside its own id, for finding an item saved as one', async () => {
  expect(await findLibraryTitleIdentity(DREAD, 'tv', FULL_LIBRARY)).toMatchObject({ tmdbId: 10, linkedIds: [33] })
  expect(await findLibraryTitleIdentity(OTHER, 'tv', FULL_LIBRARY)).toMatchObject({ tmdbId: 44, linkedIds: [] })
})

it('an episode page knows where its season is on TMDB, and only when that is elsewhere', async () => {
  const episode = (season) => getFlatRequestedMedia({ type: 'tv', title: 'The Dread', season: `Season ${season}`, episode: 'Episode 1', access: FULL_LIBRARY })
  expect(await episode(3)).toMatchObject({ showTmdbId: 10, seasonNumber: 3, seasonSource: source })
  expect((await episode(1)).seasonSource).toBeNull()
})
