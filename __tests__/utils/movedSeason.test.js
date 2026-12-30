/**
 * @jest-environment node
 *
 * A link to a show whose season is listed with another show now (a
 * notification from before, a bookmark) leads to the season there.
 */

const { createMemoryMongo } = require('../helpers/memoryMongo')

const mockMongo = createMemoryMongo()
jest.mock('@src/lib/mongodb', () => ({
  __esModule: true,
  default: Promise.resolve({ db: (dbName) => ({ collection: (name) => mockMongo.collection(dbName, name) }) }),
}))
jest.mock('next/cache', () => ({ cacheLife: jest.fn(), cacheTag: jest.fn() }))
jest.mock('@src/utils/jit/preference', () => ({ applyJitPreference: jest.fn() }))
jest.mock('@src/lib/roles/libraryAccess', () => ({ libraryAccessById: async (id) => ({ id }) }))
// The library as a viewer sees it: `kids` may not see this show
const mockShows = [{ _id: 'tides', originalTitle: 'Tides', title: 'Tides' }]
jest.mock('@src/utils/flatDatabaseUtils', () => ({
  getFlatRequestedMedia: jest.fn(async ({ access, title, id }) =>
    access.id === 'kids' ? null : (mockShows.find((s) => (id ? s._id === id : s.originalTitle === title)) ?? null)),
}))

const { getCachedMediaWithRedirect } = require('@src/utils/cache/mediaFetching')

const episode = (folder, inFolder, seasonNumber, episodeNumber) => ({
  _id: `${folder}-${inFolder}-${episodeNumber}`, showId: 'tides', seasonNumber, episodeNumber,
  videoURL: `https://files.example/media/tv/${encodeURIComponent(folder)}/${encodeURIComponent(inFolder)}/${episodeNumber}.mp4`,
})
const open = (mediaTitle, mediaSeason, mediaEpisode, { isPlayerPage = false, scope = 'all' } = {}) =>
  getCachedMediaWithRedirect({ mediaType: 'tv', mediaTitle, mediaSeason, mediaEpisode, isPlayerPage }, scope)

beforeAll(() => {
  mockMongo.collection('Media', 'FlatEpisodes').docs.push(
    episode('Tides', 'Season 1', 1, 1),
    episode('Tides (Again?)', 'Season 2', 3, 1),
    episode('Tides (Again?)', 'Season 01', 2, 1),
    episode('Tides (Again?)', 'Season 11', 4, 1),
  )
})

it.each([
  ['the show: its first season', [undefined, undefined], '/list/tv/Tides/2'],
  ['a season', ['2', undefined], '/list/tv/Tides/3'],
  ['a season whose folder is numbered with a zero', ['1', undefined], '/list/tv/Tides/2'],
  ['an episode', ['1', '5'], '/list/tv/Tides/2/5'],
  ['the player', ['1', '5', { isPlayerPage: true }], '/list/tv/Tides/2/5/play'],
])('leads to where it is now: %s', async (_what, [season, episodeNumber, options], url) => {
  expect(await open('Tides (Again?)', season, episodeNumber, options)).toMatchObject({ redirectUrl: url, notFoundType: null })
})

it.each([
  ['a season that folder does not have', ['Tides (Again?)', '7']],
  ['a season that is no number', ['Tides (Again?)', 'extras']],
  ['a show the library never had', ['Tide', '1']],
  ['a show this viewer may not see', ['Tides (Again?)', '1', undefined, { scope: 'kids' }]],
])('is not found: %s', async (_what, args) => {
  expect(await open(...args)).toEqual({ media: null, redirectUrl: null, notFoundType: 'show' })
})

it('leaves a show that is there alone', async () => {
  expect(await open('Tides')).toMatchObject({ media: { _id: 'tides' }, redirectUrl: null })
})
