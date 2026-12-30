/**
 * @jest-environment node
 *
 * chooseMovieClip: whether a movie's preview clip comes from its JIT
 * transcoder or from the media processor. A transcoder is optional per server,
 * so every condition that isn't met leaves the clip where it always was.
 * episodeClipBaseURL: the address the TV app cuts an episode's previews from,
 * by the same conditions, except that the media processor has to be allowed to.
 */
const mockSettings = { mode: 'prefer' }
jest.mock('@src/utils/jit/serveSettings', () => ({ getCachedJitServeSettings: async () => mockSettings }))
jest.mock('@src/utils/config', () => ({
  getServer: jest.fn((id) => ({ syncEndpoint: `https://${id}.example.com/node` })),
}))
jest.mock('@src/lib/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

import { chooseMovieClip, episodeClipBaseURL, leaveClipsToProcessor } from '@src/utils/jit/clipSource'
import { _resetHealthCacheForTests, invalidateTranscoderHealthCache } from '@src/utils/jit/health'
import { getServer } from '@src/utils/config'

const ORIGIN = 'https://transcoder.example.com'
const JIT = `${ORIGIN}/stream/a2V5/master.m3u8`
const FEATURES = [
  'clip-file-v1',
  'low-priority-v1',
  'master-clip-window-v1',
  'master-min-height-v1',
  'master-video-range-filter-v1',
  'something-else-v1',
]
const FROM_PROCESSOR = {
  url: 'https://default.example.com/node/videoClip/movie/A%20Film?start=3200&end=3250&useOriginalVideo=true',
  source: 'processor',
}
const FROM_TRANSCODER = { url: `${JIT}?range=sdr&min_height=1080&start=3200&end=3250&priority=low`, source: 'transcoder' }

const movie = (overrides = {}) => ({
  title: 'A Pretty Name',
  originalTitle: 'A Film',
  videoURL: 'https://files.example.com/a.mkv',
  duration: 2 * 60 * 60 * 1000,
  jitUrl: JIT,
  ...overrides,
})

const answering = (body, status = 200) => jest.fn(async () => new Response(JSON.stringify(body), { status }))
const realFetch = global.fetch

beforeEach(() => {
  mockSettings.mode = 'prefer'
  mockSettings.episodeClipsFromProcessor = false
  leaveClipsToProcessor([])
  _resetHealthCacheForTests()
  global.fetch = answering({ status: 'healthy', features: FEATURES })
})

afterEach(() => {
  global.fetch = realFetch
  jest.useRealTimers()
})

describe('the transcoder makes the clip', () => {
  it('as a short, low-priority SDR window of the title', async () => {
    expect(await chooseMovieClip(movie())).toEqual(FROM_TRANSCODER)
  })

  it.each(['prefer', 'rescue'])('in %s mode, though the browser could play the file', async (mode) => {
    mockSettings.mode = mode
    expect(await chooseMovieClip(movie({ videoURL: 'https://files.example.com/a.mp4' }))).toEqual(FROM_TRANSCODER)
  })

  it('for a title playback would not send there on its own (jitEligible: false)', async () => {
    expect(await chooseMovieClip(movie({ jitEligible: false }))).toEqual(FROM_TRANSCODER)
  })

  it('at the same moment as the processor would', async () => {
    const short = movie({ duration: 22 * 60 * 1000 })
    const range = (url) => ['start', 'end'].map((name) => new URL(url).searchParams.get(name))
    const fromTranscoder = await chooseMovieClip(short)
    mockSettings.mode = 'off'
    const fromProcessor = await chooseMovieClip(short)

    expect(fromTranscoder.source).toBe('transcoder')
    expect(fromProcessor.source).toBe('processor')
    expect(range(fromTranscoder.url)).toEqual(['440', '490'])
    expect(range(fromProcessor.url)).toEqual(['440', '490'])
  })

  it('and a query the jitUrl already has is kept, each parameter sent once', async () => {
    const { url } = await chooseMovieClip(movie({ jitUrl: `${JIT}?v=7&range=pq&start=1` }))
    const parsed = new URL(url)

    expect(parsed.origin + parsed.pathname).toBe(JIT)
    expect([...parsed.searchParams]).toEqual([
      ['v', '7'],
      ['range', 'sdr'],
      ['start', '3200'],
      ['min_height', '1080'],
      ['end', '3250'],
      ['priority', 'low'],
    ])
  })
})

describe('the media processor makes the clip', () => {
  it.each([[undefined], [null], ['']])('when the movie has no transcoder link (%p), without asking for one', async (jitUrl) => {
    expect(await chooseMovieClip(movie({ jitUrl }))).toEqual(FROM_PROCESSOR)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('when the link is not a URL', async () => {
    expect(await chooseMovieClip(movie({ jitUrl: '/stream/a2V5/master.m3u8' }))).toEqual(FROM_PROCESSOR)
  })

  it('when delivery is turned off for the whole app', async () => {
    mockSettings.mode = 'off'
    expect(await chooseMovieClip(movie({ jitServeOverride: 'on' }))).toEqual(FROM_PROCESSOR)
  })

  it('when it is turned off for this movie', async () => {
    expect(await chooseMovieClip(movie({ jitServeOverride: 'off' }))).toEqual(FROM_PROCESSOR)
  })

  it('when the transcoder is not healthy', async () => {
    global.fetch = answering({}, 503)
    expect(await chooseMovieClip(movie())).toEqual(FROM_PROCESSOR)
  })

  it('when the transcoder does not answer', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('connect ECONNREFUSED')
    })
    expect(await chooseMovieClip(movie())).toEqual(FROM_PROCESSOR)
  })

  it.each(['master-clip-window-v1', 'low-priority-v1', 'master-video-range-filter-v1', 'master-min-height-v1'])(
    'when the transcoder does not advertise %s',
    async (missing) => {
      global.fetch = answering({ features: FEATURES.filter((feature) => feature !== missing) })
      expect(await chooseMovieClip(movie())).toEqual(FROM_PROCESSOR)
    }
  )

  it('when the transcoder is older than the feature list', async () => {
    global.fetch = answering({ status: 'healthy' })
    expect(await chooseMovieClip(movie())).toEqual(FROM_PROCESSOR)
  })
})

it('has no clip for a movie without a video or a length, whoever would make it', async () => {
  expect(await chooseMovieClip(movie({ videoURL: null }))).toBeNull()
  expect(await chooseMovieClip(movie({ duration: undefined }))).toBeNull()
  expect(await chooseMovieClip(movie({ duration: 900 }))).toBeNull()
  expect(await chooseMovieClip(null)).toBeNull()
})

it('asks for the health of one transcoder once, over a list of its movies', async () => {
  for (const n of [1, 2, 3]) await chooseMovieClip(movie({ jitUrl: `${ORIGIN}/stream/k${n}/master.m3u8` }))
  expect(global.fetch).toHaveBeenCalledTimes(1)
  expect(global.fetch.mock.calls[0][0]).toBe(`${ORIGIN}/health`)
})

describe('for a caller with somebody waiting (healthWithinMs)', () => {
  const WAIT = 60
  const answers = []
  /** A /health that says nothing until told to. */
  const hanging = () =>
    jest.fn(() => new Promise((resolve) => answers.push(() => resolve(new Response(JSON.stringify({ features: FEATURES }))))))
  const list = async () => {
    const chosen = []
    for (let n = 0; n < 8; n++) {
      chosen.push(await chooseMovieClip(movie({ jitUrl: `${ORIGIN}/stream/k${n}/master.m3u8` }), { healthWithinMs: WAIT }))
    }
    return chosen.map(({ source }) => source)
  }

  beforeEach(() => {
    answers.length = 0
  })

  it('a transcoder that hangs costs a whole list one short wait, and lists asked for together one probe', async () => {
    global.fetch = hanging()
    const startedAt = performance.now()
    const lists = await Promise.all([list(), list(), list()])
    const took = performance.now() - startedAt

    expect(lists.flat()).toEqual(Array(24).fill('processor'))
    expect(global.fetch).toHaveBeenCalledTimes(1)
    // Far from eight waits, and from the 1.5 s the probe itself is given
    expect(took).toBeLessThan(WAIT * 5)
    answers.forEach((answer) => answer())
  })

  it('an answer that comes too late is there for the next caller', async () => {
    global.fetch = hanging()
    expect((await list())[0]).toBe('processor')
    answers[0]()
    await new Promise((resolve) => setImmediate(resolve))

    expect((await list())[0]).toBe('transcoder')
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('a transcoder that answers in time makes the clip', async () => {
    expect(await chooseMovieClip(movie(), { healthWithinMs: WAIT })).toEqual(FROM_TRANSCODER)
  })

  it('a policy that changed meanwhile is asked about afresh', async () => {
    global.fetch = hanging()
    await list()
    invalidateTranscoderHealthCache()
    const again = list()
    await new Promise((resolve) => setImmediate(resolve))
    expect(global.fetch).toHaveBeenCalledTimes(2)
    answers.forEach((answer) => answer())
    expect((await again)[0]).toBe('transcoder')
  })
})

describe('a clip the transcoder did not make when asked', () => {
  const OTHER = `${ORIGIN}/stream/b3RoZXI/master.m3u8`

  it('is the processor’s, and says what it stands in for; the other clips stay', async () => {
    leaveClipsToProcessor([FROM_TRANSCODER.url])

    expect(await chooseMovieClip(movie())).toEqual({ ...FROM_PROCESSOR, insteadOf: FROM_TRANSCODER.url })
    expect((await chooseMovieClip(movie({ jitUrl: OTHER }))).source).toBe('transcoder')
  })

  it('stays the processor’s however long it takes until somebody has seen the transcoder make it', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-25T12:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    leaveClipsToProcessor([FROM_TRANSCODER.url])
    jest.setSystemTime(Date.now() + 30 * 24 * 60 * 60_000)
    expect((await chooseMovieClip(movie())).source).toBe('processor')

    // Each list takes the place of the last
    leaveClipsToProcessor([])
    expect(await chooseMovieClip(movie())).toEqual(FROM_TRANSCODER)
  })

  it('stands in for nothing while the transcoder could not be asked anyway', async () => {
    leaveClipsToProcessor([FROM_TRANSCODER.url])
    global.fetch = answering({}, 503)
    expect(await chooseMovieClip(movie())).toEqual(FROM_PROCESSOR)
  })

  it('is asked for again once its range changed', async () => {
    leaveClipsToProcessor([FROM_TRANSCODER.url])
    expect((await chooseMovieClip(movie({ duration: 22 * 60 * 1000 }))).source).toBe('transcoder')
  })

  it('is known to every copy of the module: the build loads one per bundle', async () => {
    leaveClipsToProcessor([FROM_TRANSCODER.url])
    let otherCopy
    jest.isolateModules(() => {
      otherCopy = require('@src/utils/jit/clipSource')
    })
    expect(otherCopy.chooseMovieClip).not.toBe(chooseMovieClip)
    expect((await otherCopy.chooseMovieClip(movie())).source).toBe('processor')
  })
})

describe('the address a client cuts an episode clip from', () => {
  const BASE = `${ORIGIN}/stream/a2V5/clip.mp4?priority=low`
  const episode = (overrides = {}) => ({
    title: 'An Episode',
    videoURL: 'https://files.example.com/s01e01.mkv',
    duration: 45 * 60 * 1000,
    jitUrl: JIT,
    jitEligible: true,
    seasonNumber: 1,
    episodeNumber: 1,
    ...overrides,
  })
  const addressOf = (item, options) => episodeClipBaseURL(item, { showTitle: 'A Show', ...options })

  it("is the transcoder's clip file with everything set but the window", async () => {
    expect(await addressOf(episode())).toBe(BASE)
  })

  it('carries no window of its own, nor anything else meant for the playlist', async () => {
    expect(await addressOf(episode({ jitUrl: `${JIT}?range=pq&start=1&end=2` }))).toBe(BASE)
  })

  it('needs nothing of the transcoder that only a playlist does', async () => {
    global.fetch = answering({ features: ['clip-file-v1', 'low-priority-v1'] })
    expect(await addressOf(episode())).toBe(BASE)
    expect((await chooseMovieClip(movie())).source).toBe('processor')
  })

  it.each([
    ['plays from its file in rescue mode', 'rescue', { videoURL: 'https://files.example.com/s01e01.mp4' }],
    ['loses something through the transcoder', 'prefer', { jitEligible: false }],
    ['has no known length', 'prefer', { duration: undefined }],
  ])('is there for an episode that %s', async (_, mode, overrides) => {
    mockSettings.mode = mode
    expect(await addressOf(episode(overrides))).toBe(BASE)
  })

  it.each([
    ['no transcoder link', { jitUrl: null }],
    ['a link that is not a URL', { jitUrl: '/stream/a2V5/master.m3u8' }],
    ['a link that is not a master playlist', { jitUrl: `${ORIGIN}/stream/a2V5/file` }],
    ['delivery turned off for it', { jitServeOverride: 'off' }],
  ])('is not there for an episode with %s', async (_, overrides) => {
    expect(await addressOf(episode(overrides))).toBeNull()
  })

  it('is not there when delivery is off for the whole app', async () => {
    mockSettings.mode = 'off'
    expect(await addressOf(episode({ jitServeOverride: 'on' }))).toBeNull()
  })

  it('is not there when the transcoder is down', async () => {
    global.fetch = answering({}, 503)
    expect(await addressOf(episode())).toBeNull()
  })

  it.each(['clip-file-v1', 'low-priority-v1'])('is not there when the transcoder does not advertise %s', async (missing) => {
    global.fetch = answering({ features: FEATURES.filter((feature) => feature !== missing) })
    expect(await addressOf(episode())).toBeNull()
  })

  it('is not waited for longer than the caller allows', async () => {
    global.fetch = jest.fn(() => new Promise(() => {}))
    expect(await addressOf(episode(), { healthWithinMs: 20 })).toBeNull()
  })

  describe('where the admin lets the media processor make them', () => {
    const FROM_THE_PROCESSOR = 'https://default.example.com/node/videoClip/tv/A%20Show/1/1/clip.mp4?priority=low'
    beforeEach(() => {
      mockSettings.episodeClipsFromProcessor = true
    })

    it("is still the transcoder's when that can make one", async () => {
      expect(await addressOf(episode())).toBe(BASE)
    })

    it.each([
      ['has no transcoder link', () => ({ jitUrl: null })],
      ['is not to be played through the transcoder', () => ({ jitServeOverride: 'off' })],
      ['has a transcoder that is down', () => { global.fetch = answering({}, 503) }],
      ['has a transcoder that is too old', () => { global.fetch = answering({ features: ['low-priority-v1'] }) }],
      ['is in an app with delivery turned off', () => { mockSettings.mode = 'off' }],
    ])("is the processor's for an episode that %s", async (_, arrange) => {
      expect(await addressOf(episode(arrange()))).toBe(FROM_THE_PROCESSOR)
    })

    it('is on the server that has the file, by the folder of the show, whatever is in its name', async () => {
      const item = episode({ jitUrl: null, videoSource: 'attic', seasonNumber: 0, episodeNumber: 12 })
      expect(await addressOf(item, { showTitle: 'Who? 100% #1' })).toBe(
        'https://attic.example.com/node/videoClip/tv/Who%3F%20100%25%20%231/0/12/clip.mp4?priority=low'
      )
    })

    it.each([
      ['no video', { videoURL: null }],
      ['no number', { episodeNumber: undefined }],
    ])('is not there for an episode with %s', async (_, overrides) => {
      expect(await addressOf(episode({ jitUrl: null, ...overrides }))).toBeNull()
    })

    it('is not there for an episode of a server that is no longer configured, which fails nothing else', async () => {
      getServer.mockImplementationOnce((id) => {
        throw new Error(`No server found with ID: ${id}`)
      })
      expect(await addressOf(episode({ jitUrl: null, videoSource: 'gone' }))).toBeNull()
    })
  })
})
