/**
 * @jest-environment node
 *
 * GET /api/authenticated/media/cast: one group of a title's people, a page at
 * a time, over an in-memory Media database.
 *
 * The apps hold the first 24 from /api/authenticated/media and ask here from
 * offset=24, so the cases that matter are the ones that would skip or repeat
 * a person: every title below is asked of both routes and the answers compared.
 */

const { createMemoryMongo } = require('../helpers/memoryMongo')

const mockMongo = createMemoryMongo()
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve(mockMongo.client) }))

const mockGate = jest.fn()
jest.mock('@src/lib/roles/gates', () => ({ approvedGate: { route: (...args) => mockGate(...args) } }))
const mockAccessFor = jest.fn()
jest.mock('@src/lib/roles/libraryAccess', () => ({ libraryAccessFor: (...args) => mockAccessFor(...args) }))
const mockLog = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
jest.mock('@src/lib/logger', () => ({ __esModule: true, createLogger: () => mockLog }))
jest.mock('@src/utils/jit/preference', () => ({ applyJitPreference: jest.fn(async () => {}) }))
jest.mock('@src/utils/watchHistoryUtils', () => ({
  addWatchHistoryToItems: jest.fn(async (items) => items),
  addWatchHistoryToTitle: jest.fn(async (item) => item),
}))
// The proxy's own collaborators (it is only asked what it does to Cache-Control)
jest.mock('@src/lib/auth', () => ({ auth: { api: { getSession: jest.fn() } } }))
jest.mock('@src/utils/config', () => ({ ...jest.requireActual('@src/utils/config'), getAllServers: () => [] }))

const { GET } = require('@src/app/api/authenticated/media/cast/route')
const { GET: getMedia } = require('@src/app/api/authenticated/media/route')
const { FULL_LIBRARY } = require('@src/lib/roles/libraryScope')
const { NextRequest } = require('next/server')
const { proxy } = require('@src/proxy')

const FILM = '64b7f0c2a1b2c3d4e5f60701'
const SHOW = '64b7f0c2a1b2c3d4e5f60702'
const SEASON = '64b7f0c2a1b2c3d4e5f60703'
const EPISODE = '64b7f0c2a1b2c3d4e5f60704'
const BARE = '64b7f0c2a1b2c3d4e5f60705'
const URL_CAST = 'https://app.example/api/authenticated/media/cast'

const people = (n, from = 1) =>
  Array.from({ length: n }, (_, i) => ({
    id: from + i,
    name: `Person ${from + i}`,
    character: `Role ${from + i}`,
    profile_path: (from + i) % 2 ? `/p${from + i}.jpg` : null,
    roles: [{ credit_id: `c${from + i}`, episode_count: 2 }],
    total_episode_count: 2,
    type: 'main',
    known_for_department: 'Acting',
  }))
const ids = (list) => list.map((person) => person.id)

const get = (query, headers = {}) => GET(new Request(`${URL_CAST}?${query}`, { headers }))
const page = async (query) => (await get(query)).json()
const mediaOf = async (query) =>
  (await getMedia(new Request(`https://app.example/api/authenticated/media?${query}`))).json()

const FILM_QUERY = `mediaType=movie&mediaId=${FILM}`
const SHOW_QUERY = `mediaType=tv&mediaId=${SHOW}`
const EPISODE_QUERY = `${SHOW_QUERY}&season=1&episode=3`

// The episode's guests: 24 people of the show's cast and 6 of its own
const GUESTS = [...people(24, 101), ...people(6, 9001)]

beforeEach(() => {
  jest.clearAllMocks()
  mockGate.mockImplementation(async () => ({ id: 'user-1' }))
  mockAccessFor.mockImplementation(async () => FULL_LIBRARY)
  const col = (name) => mockMongo.collection('Media', name)
  for (const name of ['FlatMovies', 'FlatTVShows', 'FlatSeasons', 'FlatEpisodes']) col(name).docs.length = 0
  col('FlatMovies').docs.push(
    // One person in two roles, which TMDB lists as two entries
    { _id: FILM, title: 'A Film', originalTitle: '100% Film (2001)', metadata: { rating: 'R', cast: [...people(60), { ...people(1)[0], character: 'Second role' }] } },
    { _id: BARE, title: 'Bare', originalTitle: 'Bare (2001)', metadata: { rating: 'G' } }
  )
  col('FlatTVShows').docs.push({ _id: SHOW, title: 'A Show', originalTitle: 'A Show', metadata: { cast: people(183) } })
  col('FlatSeasons').docs.push({ _id: SEASON, showId: SHOW, seasonNumber: 1 })
  col('FlatEpisodes').docs.push({
    _id: EPISODE, showId: SHOW, seasonId: SEASON, seasonNumber: 1, episodeNumber: 3, title: 'Three', metadata: { guest_stars: GUESTS },
  })
})

describe('continues the list /media cuts', () => {
  it.each([
    ['a film', FILM_QUERY, 'cast', 61],
    ['a show', SHOW_QUERY, 'cast', 183],
    ['an episode’s series cast', EPISODE_QUERY, 'cast', 159],
    ['an episode’s guest stars', EPISODE_QUERY, 'guestStars', 30],
  ])('%s: the same first 24 and the same count', async (_name, query, group, count) => {
    const media = await mediaOf(query)
    const first = await page(`${query}&group=${group}&offset=0&limit=24`)

    expect(first.people).toHaveLength(24)
    expect(first.people).toEqual(media[group])
    expect(first.total).toBe(count)
    expect(media[`${group}Count`]).toBe(count)
    // The TV app's own shape of /media
    const tv = await mediaOf(`${query}&isTVdevice=true`)
    expect(tv[group]).toEqual(first.people)
    expect(tv[`${group}Count`]).toBe(count)
  })

  it('walks a long group from where /media stopped: everyone once, in order', async () => {
    const seen = ids((await mediaOf(EPISODE_QUERY)).cast)
    let total
    do {
      const next = await page(`${EPISODE_QUERY}&group=cast&offset=${seen.length}`)
      total = next.total
      expect(next.people.length).toBeGreaterThan(0)
      seen.push(...ids(next.people))
    } while (seen.length < total)

    const guests = new Set(ids(GUESTS))
    expect(seen).toEqual(ids(people(183)).filter((id) => !guests.has(id)))
  })
})

describe('what it sends', () => {
  it('holds total and people only, each person in four fields', async () => {
    const body = await page(`${SHOW_QUERY}&group=cast&offset=24&limit=2`)

    expect(body).toEqual({
      total: 183,
      people: [
        { id: 25, name: 'Person 25', character: 'Role 25', profile_path: '/p25.jpg' },
        { id: 26, name: 'Person 26', character: 'Role 26', profile_path: null },
      ],
    })
  })

  it('a show’s list is the one stored on the show: an episode’s guests are not added to it', async () => {
    const last = await page(`${SHOW_QUERY}&group=cast&offset=135`)
    expect(last.total).toBe(183)
    expect(ids(last.people)).toEqual(ids(people(48, 136)))
  })

  it('48 people when no limit is asked for', async () => {
    const body = await page(`${SHOW_QUERY}&group=cast`)
    expect(ids(body.people)).toEqual(ids(people(48)))
  })

  it.each([
    ['a film has no guest stars', `${FILM_QUERY}&group=guestStars`],
    ['nor does a show, only its episodes', `${SHOW_QUERY}&group=guestStars`],
    ['a title with no cast stored', `mediaType=movie&mediaId=${BARE}&group=cast`],
  ])('an empty group is a 200: %s', async (_name, query) => {
    const response = await get(query)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ total: 0, people: [] })
  })

  it.each([183, 5000])('offset=%s, at or past the end, still says how many there are', async (offset) => {
    expect(await page(`${SHOW_QUERY}&group=cast&offset=${offset}`)).toEqual({ total: 183, people: [] })
  })

  it.each([
    ['offset=-5&limit=3', [1, 2, 3]],
    ['offset=x&limit=3', [1, 2, 3]],
    ['offset=&limit=0', [1]],
    ['limit=-1', [1]],
    ['limit=many', ids(people(48))],
    ['limit=100000', ids(people(100))],
  ])('brings %s into range', async (range, expected) => {
    const response = await get(`${SHOW_QUERY}&group=cast&${range}`)
    expect(response.status).toBe(200)
    expect(ids((await response.json()).people)).toEqual(expected)
  })
})

describe('which title', () => {
  it('takes the originalTitle too, one with a percent sign included, and prefers it to an id', async () => {
    const title = encodeURIComponent('100% Film (2001)')
    expect((await page(`mediaType=movie&mediaOriginalTitle=${title}&group=cast`)).total).toBe(61)
    expect((await page(`mediaType=movie&mediaId=${BARE}&mediaOriginalTitle=${title}&group=cast`)).total).toBe(61)
  })

  it.each([
    ['no group', FILM_QUERY],
    ['an unknown group', `${FILM_QUERY}&group=crew`],
    ['a season without an episode', `${SHOW_QUERY}&season=1&group=cast`],
    ['an episode without a season', `${SHOW_QUERY}&episode=3&group=cast`],
    ['no title', 'mediaType=movie&group=cast'],
    ['no media type', `mediaId=${FILM}&group=cast`],
    ['an unknown media type', `mediaType=book&mediaId=${FILM}&group=cast`],
  ])('400 for %s', async (_name, query) => {
    const response = await get(query)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
  })

  it.each([
    ['a missing title', 'mediaType=movie&mediaId=64b7f0c2a1b2c3d4e5f607ff'],
    ['an id that is no id', 'mediaType=movie&mediaId=nonsense'],
    ['a missing episode', `${SHOW_QUERY}&season=1&episode=99`],
  ])('404 for %s', async (_name, query) => {
    const response = await get(`${query}&group=cast`)
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
  })
})

describe('who may ask', () => {
  it('a title outside the caller’s library scope is a 404, like a missing one', async () => {
    mockAccessFor.mockImplementation(async () => ({
      id: 'scope-kids',
      scope: { movieRatingCap: 'PG', tvRatingCap: 'TV-Y7', titles: [] },
      showIds: [],
    }))
    for (const query of [FILM_QUERY, SHOW_QUERY, EPISODE_QUERY]) {
      expect((await get(`${query}&group=cast`)).status).toBe(404)
    }
    // A film the scope holds still answers
    expect((await get(`mediaType=movie&mediaId=${BARE}&group=cast`)).status).toBe(200)
  })

  it('a caller the gate refuses gets the gate’s answer, and nothing is read', async () => {
    mockGate.mockImplementation(async () => new Response('{"code":"AUTH_REQUIRED"}', { status: 401 }))
    const response = await get(`${FILM_QUERY}&group=cast`)
    expect(response.status).toBe(401)
    expect(mockAccessFor).not.toHaveBeenCalled()
  })

  it('a failed read is a 500, never an empty cast', async () => {
    mockAccessFor.mockImplementation(async () => {
      throw new Error('the database is down')
    })
    const response = await get(`${FILM_QUERY}&group=cast`)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to read the cast' })
    expect(mockLog.error).toHaveBeenCalledTimes(1)
  })
})

describe('caching', () => {
  it('answers an unchanged page with a 304, and a changed one with a new ETag', async () => {
    const query = `${FILM_QUERY}&group=cast&offset=24`
    const first = await get(query)
    const etag = first.headers.get('etag')
    expect(etag).toMatch(/^W\/"/)
    expect(first.headers.get('cache-control')).toBe('private, no-cache')

    const again = await get(query, { 'If-None-Match': etag })
    expect(again.status).toBe(304)
    expect(again.headers.get('cache-control')).toBe('private, no-cache')

    mockMongo.collection('Media', 'FlatMovies').docs[0].metadata.cast[30].character = 'Recast'
    const changed = await get(query, { 'If-None-Match': etag })
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).not.toBe(etag)
  })

  it('the proxy leaves this route’s Cache-Control alone, and /media’s stays no-store', async () => {
    const cast = await proxy(new NextRequest(`${URL_CAST}?${FILM_QUERY}&group=cast`))
    expect(cast.headers.get('cache-control')).toBeNull()
    for (const path of ['media', 'media/direct-info']) {
      const other = await proxy(new NextRequest(`https://app.example/api/authenticated/${path}?${FILM_QUERY}`))
      expect(other.headers.get('cache-control')).toBe('no-store, private')
    }
  })
})
