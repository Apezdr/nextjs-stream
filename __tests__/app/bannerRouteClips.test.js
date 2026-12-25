/**
 * @jest-environment node
 *
 * /api/authenticated/banner?isTVdevice=true: each movie's clip and who makes
 * it. The movies are read with two fields that only decide that (jitUrl,
 * jitServeOverride), and no client is sent them: the web banner's body, and so
 * its ETag, is what it was before they were read.
 */
jest.mock('@src/lib/roles/gates', () => ({
  approvedGate: { route: jest.fn(async () => ({ id: 'user-1' })) },
}))
// The signed-in viewer's library access (the whole library)
jest.mock('@src/lib/roles/session', () => ({ viewerLibraryAccess: async () => ({ id: 'all', scope: null, showIds: null }) }))
jest.mock('next/cache', () => ({ cacheLife: jest.fn(), cacheTag: jest.fn() }))
// Loaded for the scope store, and would connect
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({}), mongoClient: {} }))

const mockQueryBannerMovies = jest.fn()
jest.mock('@src/utils/flatDatabaseUtils', () => ({
  queryBannerMovies: (...args) => mockQueryBannerMovies(...args),
}))
const mockChooseMovieClip = jest.fn()
jest.mock('@src/utils/jit/clipSource', () => ({
  chooseMovieClip: (...args) => mockChooseMovieClip(...args),
}))
const mockNoteTvBannerRequest = jest.fn()
jest.mock('@src/lib/clipWarmUp/record', () => ({ noteTvBannerRequest: () => mockNoteTvBannerRequest() }))
// The client half is not under test here
jest.mock('@src/components/Landing/BannerWithVideoContainer', () => ({
  __esModule: true,
  default: function BannerWithVideoContainer() {
    return null
  },
}))

const { GET } = require('@src/app/api/authenticated/banner/route')
const BannerWithVideoWrapper = require('@src/components/Landing/BannerWithVideoWrapper').default
const { generateETag } = require('@src/utils/cache/etagHelpers')

/** What clients are sent of each movie. */
const WEB = [
  { title: 'First', originalTitle: 'First', videoURL: 'https://files.example.com/1.mkv', duration: 7_200_000, videoSource: 'default', id: 'm1' },
  { title: 'Second', originalTitle: 'Second', videoURL: 'https://files.example.com/2.mp4', duration: 7_200_000, id: 'm2' },
  { title: 'No length', originalTitle: 'No length', videoURL: 'https://files.example.com/3.mp4', id: 'm3' },
]
/** What the query reads. */
const READ = [
  { ...WEB[0], jitUrl: 'https://transcoder.example.com/stream/a2V5/master.m3u8', jitServeOverride: 'on' },
  { ...WEB[1], jitServeOverride: null },
  { ...WEB[2], jitUrl: 'https://transcoder.example.com/stream/b3RoZXI/master.m3u8' },
]
const CLIPS = {
  m1: { url: 'https://transcoder.example.com/stream/a2V5/master.m3u8?range=sdr&start=3200&end=3250&priority=low', source: 'transcoder' },
  m2: { url: 'https://default.example.com/node/videoClip/movie/Second?start=3200&end=3250&useOriginalVideo=true', source: 'processor' },
}

const get = (query = '') => GET(new Request(`https://cinema.example/api/authenticated/banner${query}`))

beforeEach(() => {
  mockNoteTvBannerRequest.mockReset()
  mockQueryBannerMovies.mockReset().mockResolvedValue(READ)
  mockChooseMovieClip.mockReset().mockImplementation(async (movie) => CLIPS[movie.id] ?? null)
})

it('gives the TV app each clip and its source, and never the fields it was chosen from', async () => {
  const body = await (await get('?isTVdevice=true')).json()

  expect(body).toEqual([
    { ...WEB[0], clipVideoURL: CLIPS.m1.url, clipSource: 'transcoder' },
    { ...WEB[1], clipVideoURL: CLIPS.m2.url, clipSource: 'processor' },
    WEB[2],
  ])
  // Chosen from the movie as it was read
  expect(mockChooseMovieClip.mock.calls.map(([movie]) => movie)).toEqual([READ[0], READ[1]])
})

it('sends the web banner byte for byte what it sent before, and chooses no clip', async () => {
  const res = await get()

  expect(await res.text()).toBe(JSON.stringify(WEB))
  expect(res.headers.get('etag')).toBe(generateETag(JSON.stringify(WEB)))
  expect(mockChooseMovieClip).not.toHaveBeenCalled()
})

it('renders /list with the same movies and ETag as the web banner', async () => {
  const element = await BannerWithVideoWrapper()

  expect(JSON.stringify(element.props.initialData)).toBe(JSON.stringify(WEB))
  expect(element.props.initialETag).toBe((await get()).headers.get('etag'))
})

it('does not wait long for a transcoder to say how it is', async () => {
  await get('?isTVdevice=true')
  for (const [, options] of mockChooseMovieClip.mock.calls) expect(options.healthWithinMs).toBeLessThanOrEqual(500)
})

it('notes a request from a TV device, and only that: it is what clips are made ahead of time for', async () => {
  await get()
  await get('?isTVdevice=false')
  expect(mockNoteTvBannerRequest).not.toHaveBeenCalled()
  await get('?isTVdevice=true')
  expect(mockNoteTvBannerRequest).toHaveBeenCalledTimes(1)
})

it('names no source for a movie with no clip to ask for', async () => {
  mockQueryBannerMovies.mockResolvedValue([{ ...READ[0], duration: 900 }])
  mockChooseMovieClip.mockResolvedValue(null)

  const [movie] = await (await get('?isTVdevice=true')).json()
  expect(movie.clipVideoURL).toBeNull()
  expect(movie).not.toHaveProperty('clipSource')
})

it('still sends the banner when one clip cannot be chosen', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  mockChooseMovieClip.mockImplementation(async (movie) => {
    if (movie.id === 'm1') throw new Error('no such server')
    return CLIPS[movie.id]
  })

  const body = await (await get('?isTVdevice=true')).json()
  expect(body[0]).toEqual(WEB[0])
  expect(body[1]).toMatchObject({ clipSource: 'processor' })
  expect(warn).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

it('reports a failed query to the TV app as it does to the web', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  mockQueryBannerMovies.mockRejectedValue(new Error('connection reset'))

  for (const query of ['', '?isTVdevice=true']) {
    const res = await get(query)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed to fetch banner media', details: 'connection reset' })
  }
  error.mockRestore()
})
