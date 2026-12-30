/**
 * @jest-environment node
 *
 * /api/authenticated/media sends `clipBaseURL` on each episode of the season
 * list the TV app gets, and leaves the key out where nothing can make a clip.
 * The delivery choice and the clip are decided apart: an episode that plays from
 * its file still has previews.
 */
const mockSettings = { mode: 'prefer' }
jest.mock('@src/utils/jit/serveSettings', () => ({ getCachedJitServeSettings: async () => mockSettings }))
jest.mock('@src/lib/roles/gates', () => ({
  approvedGate: { route: jest.fn(async () => ({ id: 'user-1' })) },
}))
jest.mock('@src/utils/watchHistoryUtils', () => ({
  addWatchHistoryToItems: jest.fn(async (items) => items.map((item) => ({ ...item, watchHistory: { playbackTime: 60 } }))),
  addWatchHistoryToTitle: jest.fn(async (item) => item),
}))
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({}) }))
jest.mock('@src/lib/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

const JIT = (n) => `https://transcoder.example.com/stream/ZXA${n}/master.m3u8`
const BASE = (n) => `https://transcoder.example.com/stream/ZXA${n}/clip.mp4?priority=low`
const FEATURES = ['clip-file-v1', 'low-priority-v1']

jest.mock('@src/utils/config', () => ({
  ...jest.requireActual('@src/utils/config'),
  getServer: () => ({ syncEndpoint: 'https://files.example.com/node' }),
}))

const mockEpisodes = jest.fn()
jest.mock('@src/utils/flatDatabaseUtils', () => ({
  getFlatRequestedMedia: jest.fn(async ({ season }) => ({
    _id: season ? 'season-1' : 'show-1',
    title: 'A Show',
    originalTitle: 'A Show',
    type: 'tv',
    seasons: [{ seasonNumber: 1 }],
    metadata: {},
  })),
  getFlatTVSeasonWithEpisodes: jest.fn(async () => ({ episodes: mockEpisodes() })),
  getVisibleEpisodeCountBySeason: jest.fn(async () => new Map([[1, 3]])),
}))

import { GET } from '@src/app/api/authenticated/media/route'
import { _resetHealthCacheForTests } from '@src/utils/jit/health'

const episode = (n, overrides = {}) => ({
  episodeNumber: n,
  title: `Episode ${n}`,
  duration: 45 * 60 * 1000,
  videoURL: `https://files.example.com/e${n}.mkv`,
  jitUrl: JIT(n),
  jitEligible: true,
  ...overrides,
})

const seasonList = async () => {
  const query = 'mediaType=tv&mediaTitle=A%20Show&season=1&isTVdevice=true&includeWatchHistory=true'
  const response = await GET(new Request(`https://cinema.example/api/authenticated/media?${query}`))
  return (await response.json()).episodes
}

const answering = (body, status = 200) => jest.fn(async () => new Response(JSON.stringify(body), { status }))
const realFetch = global.fetch

beforeEach(() => {
  mockSettings.mode = 'prefer'
  mockSettings.episodeClipsFromProcessor = false
  _resetHealthCacheForTests()
  global.fetch = answering({ status: 'healthy', features: FEATURES })
  mockEpisodes.mockReturnValue([episode(1), episode(2, { jitEligible: false }), episode(3, { jitUrl: null })])
})

afterEach(() => {
  global.fetch = realFetch
})

it('sends the address for every episode with a transcoder link, however it plays', async () => {
  const [transcoded, fromFile, noLink] = await seasonList()

  expect(transcoded).toMatchObject({ playbackSource: 'jit', videoURL: JIT(1), clipBaseURL: BASE(1) })
  expect(fromFile).toMatchObject({ playbackSource: 'raw', videoURL: 'https://files.example.com/e2.mkv', clipBaseURL: BASE(2) })
  expect(noLink).not.toHaveProperty('clipBaseURL')
  expect(transcoded.watchHistory).toEqual({ playbackTime: 60 })
})

it.each([
  ['delivery is off', () => { mockSettings.mode = 'off' }],
  ['the transcoder is down', () => { global.fetch = answering({}, 503) }],
  ['the transcoder is too old', () => { global.fetch = answering({ status: 'healthy' }) }],
])('leaves the key out when %s, and still sends the list', async (_, arrange) => {
  arrange()
  const episodes = await seasonList()
  expect(episodes.map((e) => e.episodeNumber)).toEqual([1, 2, 3])
  for (const item of episodes) expect(item).not.toHaveProperty('clipBaseURL')
})

it("sends the media processor's address for the others where the admin allows it", async () => {
  mockSettings.episodeClipsFromProcessor = true
  mockEpisodes.mockReturnValue([episode(1, { seasonNumber: 1 }), episode(2, { seasonNumber: 1, jitUrl: null })])
  const [transcoded, noLink] = await seasonList()
  expect(transcoded.clipBaseURL).toBe(BASE(1))
  expect(noLink.clipBaseURL).toBe('https://files.example.com/node/videoClip/tv/A%20Show/1/2/clip.mp4?priority=low')
})
