/**
 * @jest-environment node
 *
 * src/lib/clipWarmUp/run.ts over an in-memory database: whose banners are
 * looked at, which clips are due, one run at a time, and what a clip that
 * can't be made does to the others (nothing).
 */
const { createMemoryMongo } = require('../../helpers/memoryMongo')

const mockMongo = createMemoryMongo()
jest.mock('@src/lib/mongodb', () => ({
  __esModule: true,
  default: Promise.resolve(mockMongo.client),
  mongoClient: mockMongo.client,
}))
jest.mock('@src/lib/authSessionStore', () => ({ forgetUserSessions: jest.fn() }))
const mockLog = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
jest.mock('@src/lib/logger', () => ({ __esModule: true, createLogger: () => mockLog }))
jest.mock('@src/utils/config', () => ({
  getServer: (id) => {
    if (id === 'removed') throw new Error('No such server')
    return { syncEndpoint: 'https://default.example.com/node' }
  },
}))

// A user's scope is read off the fixture; working one out from roles is libraryAccess.test.js's
jest.mock('@src/lib/roles/libraryAccess', () => ({
  libraryAccessFor: async (user) => ({ id: user.roles?.[0] ?? 'all', scope: null, showIds: null }),
}))
const mockBanners = {}
const mockQueryBannerMovies = jest.fn(async (access) => mockBanners[access.id])
jest.mock('@src/utils/flatDatabaseUtils', () => ({ queryBannerMovies: (access) => mockQueryBannerMovies(access) }))

const { FRESH_FOR_MS, MAX_CLIPS_PER_RUN, runClipWarmUp } = require('@src/lib/clipWarmUp/run')
const { chooseMovieClip } = require('@src/utils/jit/clipSource')
const { LEASE_MS, TV_IN_USE_MS } = require('@src/lib/clipWarmUp/record')
const { RUN_EVERY_MS } = require('@src/lib/clipWarmUp/schedule')
const { _resetHealthCacheForTests } = require('@src/utils/jit/health')
const { createPlaybackDeviceInfo } = require('@src/utils/deviceDetection')

const ORIGIN = 'https://transcoder.example.com'
const FEATURES = ['master-clip-window-v1', 'low-priority-v1', 'master-video-range-filter-v1', 'master-min-height-v1']
const HOUR = 60 * 60_000

const TV = 'NextJSStreamTVApp/1.0.0 (android; tv; Brand Model)'
const PHONE = 'NextJSStreamTVApp/1.0.0 (android; mobile; Brand Model)'
const TV_BROWSER = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 WebAppManager'

/** What the playback route stores of a write from this device. */
const played = (userAgent, at = Date.now()) => ({ deviceInfo: createPlaybackDeviceInfo(userAgent), lastUpdated: new Date(at).toISOString() })
const history = () => mockMongo.collection('Media', 'WatchHistory')
const records = () => mockMongo.collection('app_config', 'clipWarmUp')
const record = () => records().docs[0]
const users = () => mockMongo.collection('Users', 'user')

const onProcessor = (id) => ({ id, title: `Film ${id}`, originalTitle: id, videoURL: `https://files.example.com/${id}.mkv`, duration: 7_200_000 })
const onTranscoder = (id) => ({ ...onProcessor(id), jitUrl: `${ORIGIN}/stream/${id}/master.m3u8` })

/** The clips asked for, in order: 't:<id>' at a master, 'p:<id>' at the processor. Segments are counted apart. */
let asked
let segments
/** Status codes by the names above, or 's:<id>' for a title's segment: first to last, then 200. */
let answers
let features
const realFetch = global.fetch

/** What a TV asking for the banner is given for the movie, now. */
const servedBy = async (movie) => (await chooseMovieClip(movie)).source
/** The process starts again: what it held in memory is gone. */
const restart = () => {
  delete globalThis[Symbol.for('nextjs-stream.jit.clipsLeftToProcessor')]
  _resetHealthCacheForTests()
}

const wait = jest.fn(async () => {})
const run = () => runClipWarmUp({ wait })
const NOTHING = { skipped: null, made: 0, fresh: 0, failed: 0, busy: 0, left: 0 }

beforeEach(async () => {
  jest.clearAllMocks()
  jest.useFakeTimers({
    now: new Date('2026-12-25T12:00:00Z'),
    doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
  })
  restart()
  for (const key of Object.keys(mockBanners)) delete mockBanners[key]
  users().docs = [{ _id: 'u1', role: 'admin' }]
  history().docs = [played(TV)]
  records().docs = []
  asked = []
  segments = []
  answers = {}
  features = FEATURES

  global.fetch = jest.fn(async (url) => {
    const { origin, pathname } = new URL(url)
    if (pathname === '/health') return Response.json({ status: 'healthy', features })
    const answer = (name, body) => {
      const next = answers[name]?.shift()
      if (next instanceof Error) throw next
      return new Response(next === undefined || next === 200 ? body : null, { status: next ?? 200 })
    }
    if (origin !== ORIGIN) {
      const id = pathname.split('/').at(-1)
      asked.push(`p:${id}`)
      return answer(`p:${id}`)
    }
    const [, , id, file] = pathname.split('/')
    if (file === 'master.m3u8') {
      asked.push(`t:${id}`)
      return answer(`t:${id}`, `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/stream/${id}/v.m3u8`)
    }
    if (file === 'v.m3u8') return new Response(`#EXTM3U\n#EXTINF:6,\n/stream/${id}/533.m4s?clip=533-533&priority=low`)
    segments.push(id)
    return answer(`s:${id}`)
  })
})

afterEach(() => {
  jest.useRealTimers()
  global.fetch = realFetch
})

describe('where no TV plays the clips', () => {
  it.each([
    ['nothing was ever played', () => []],
    ['only the phone app is used: it asks for the same banner, and shows no clip', () => [played(PHONE)]],
    ['the TV is only used for the website', () => [played(TV_BROWSER)]],
    ['the app was last used on a TV over two weeks ago', () => [played(TV, Date.now() - TV_IN_USE_MS - 1000), played(PHONE)]],
  ])('nothing is made or even looked up: %s', async (_when, rows) => {
    mockBanners.all = [onTranscoder('a'), onProcessor('b')]
    history().docs = rows()

    expect(await run()).toEqual({ ...NOTHING, skipped: 'no-tv' })
    expect(global.fetch).not.toHaveBeenCalled()
    expect(mockQueryBannerMovies).not.toHaveBeenCalled()
    expect(records().docs).toEqual([])
  })

  it('a TV two weeks ago still counts', async () => {
    mockBanners.all = [onProcessor('a')]
    history().docs = [played(PHONE), played(TV, Date.now() - TV_IN_USE_MS + 1000)]
    expect(await run()).toMatchObject({ skipped: null, made: 1 })
  })
})

describe('whose banners', () => {
  it('those of every scope in use, the one most people have first, each movie once', async () => {
    users().docs = [
      { _id: 'u1', roles: ['kids'] },
      { _id: 'u2', role: 'admin' },
      { _id: 'u3', approved: true, roles: ['kids'] },
      { _id: 'u4', approved: false, roles: ['waiting'] },
    ]
    mockBanners.kids = [onProcessor('k1'), onProcessor('both')]
    mockBanners.all = [onProcessor('both'), onProcessor('a1')]

    expect(await run()).toEqual({ ...NOTHING, made: 3 })
    expect(asked).toEqual(['p:k1', 'p:both', 'p:a1'])
    expect(mockQueryBannerMovies.mock.calls.map(([access]) => access.id)).toEqual(['kids', 'all'])
  })

  it('one that cannot be read does not hold up the others, nor forget its clips', async () => {
    users().docs = [{ _id: 'u1' }, { _id: 'u2', roles: ['kids'] }]
    mockBanners.all = [onProcessor('a')]
    mockBanners.kids = [onProcessor('k')]
    await run()
    expect(asked).toEqual(['p:a', 'p:k'])

    mockQueryBannerMovies.mockRejectedValueOnce(new Error('connection reset'))
    expect(await run()).toEqual({ ...NOTHING, fresh: 1 })
    expect(mockLog.error).toHaveBeenCalledTimes(1)
    expect(await run()).toEqual({ ...NOTHING, fresh: 2 })
  })
})

describe('who makes each clip', () => {
  it('the maker the TV app is sent to, one clip after another', async () => {
    mockBanners.all = [onTranscoder('a'), onProcessor('b'), onTranscoder('c'), { ...onProcessor('no-length'), duration: null }]

    expect(await run()).toEqual({ ...NOTHING, made: 3 })
    expect(asked).toEqual(['t:a', 'p:b', 't:c'])
    expect(segments).toEqual(['a', 'c'])
  })

  it('the processor alone on a host whose transcoder is too old', async () => {
    features = ['master-video-range-filter-v1']
    mockBanners.all = [onTranscoder('a')]
    await run()
    expect(asked).toEqual(['p:a'])
  })

})

describe('a clip the transcoder does not make', () => {
  const forGood = (answer) => Array.from({ length: 100 }, () => answer)
  const heartbeat = async () => {
    jest.setSystemTime(Date.now() + RUN_EVERY_MS)
    asked = []
    return run()
  }

  it.each([
    ['its master fails', 't:a', 500],
    ['a segment fails', 's:a', 500],
    ['a segment is refused', 's:a', 501],
    ['nothing answers', 't:a', new Error('socket hang up')],
  ])('is the processor’s from the same run on, for as long as it goes on: %s', async (_what, name, answer) => {
    const [a, b] = [onTranscoder('a'), onTranscoder('b')]
    mockBanners.all = [a, b]
    answers[name] = forGood(answer)

    expect(await run()).toEqual({ ...NOTHING, made: 2 })
    expect(asked).toEqual(['t:a', 'p:a', 't:b'])
    expect([await servedBy(a), await servedBy(b)]).toEqual(['processor', 'transcoder'])

    // Each heartbeat tries the transcoder again, and the processor's clip is
    // used as well, or it would be deleted under the TV that plays it
    for (let day = 0; day < 3; day++) {
      expect(await heartbeat()).toEqual({ ...NOTHING, made: 2 })
      expect(asked.sort()).toEqual(['p:a', 't:a', 't:b'])
      expect(await servedBy(a)).toBe('processor')
    }
  })

  it('goes back to the transcoder once a run has seen it made there, and not before', async () => {
    const a = onTranscoder('a')
    mockBanners.all = [a]
    answers['s:a'] = [500]
    await run()

    jest.setSystemTime(Date.now() + RUN_EVERY_MS - 1000)
    expect(await servedBy(a)).toBe('processor')
    jest.setSystemTime(Date.now() + 1000)
    asked = []
    expect(await run()).toEqual({ ...NOTHING, made: 1 })
    expect(asked).toEqual(['t:a'])
    expect(await servedBy(a)).toBe('transcoder')
    expect(record().leftToProcessor).toEqual([])
  })

  it('is not asked of a transcoder that refused it for a day, and a TV is not sent there when the day is over', async () => {
    const a = onTranscoder('a')
    mockBanners.all = [a]
    answers['t:a'] = [406, 406]
    expect(await run()).toEqual({ ...NOTHING, made: 1 })
    expect(asked).toEqual(['t:a', 'p:a'])

    for (let beat = 1; beat < 6; beat++) {
      await heartbeat()
      expect(asked).toEqual(['p:a'])
    }
    jest.setSystemTime(Date.now() + RUN_EVERY_MS)
    expect(await servedBy(a)).toBe('processor')
    asked = []
    await run()
    expect(asked).toEqual(['t:a', 'p:a'])
    expect(await servedBy(a)).toBe('processor')
  })

  it('is still known after a restart, once the first run has looked', async () => {
    const a = onTranscoder('a')
    mockBanners.all = [a]
    answers['s:a'] = forGood(500)
    await run()
    restart()
    asked = []

    expect(await run()).toEqual({ ...NOTHING, fresh: 1 })
    expect(asked).toEqual([])
    expect(await servedBy(a)).toBe('processor')
  })

  it('is not forgotten because the transcoder was down during a run, only when the movie leaves the banners', async () => {
    const a = onTranscoder('a')
    mockBanners.all = [a, onProcessor('b')]
    answers['s:a'] = forGood(500)
    await run()

    const up = features
    features = []
    _resetHealthCacheForTests()
    await heartbeat()
    expect(asked.sort()).toEqual(['p:a', 'p:b'])
    features = up
    _resetHealthCacheForTests()
    expect(await servedBy(a)).toBe('processor')

    mockBanners.all = [onProcessor('b')]
    await run()
    expect(record().leftToProcessor).toEqual([])
  })

  it('has its processor clip used when the transcoder is too busy to try again', async () => {
    mockBanners.all = [onTranscoder('a')]
    answers['s:a'] = [500, ...forGood(429)]
    await run()
    expect(await heartbeat()).toEqual({ ...NOTHING, made: 1 })
    expect(asked).toEqual(['t:a', 'p:a'])
  })
})

describe('a clip that cannot be made', () => {
  it('does not stop the rest', async () => {
    mockBanners.all = [onTranscoder('a'), onProcessor('b'), onTranscoder('c')]
    answers['s:a'] = [500]
    answers['p:a'] = [500]

    expect(await run()).toEqual({ ...NOTHING, made: 2, failed: 1 })
    expect(asked).toEqual(['t:a', 'p:a', 'p:b', 't:c'])
  })

  it('does not stop the rest when even its maker is unknown', async () => {
    mockBanners.all = [{ ...onProcessor('a'), videoSource: 'removed' }, onProcessor('b')]
    expect(await run()).toEqual({ ...NOTHING, made: 1 })
    expect(asked).toEqual(['p:b'])
  })

  it('is not tried again after every sync, only at the next heartbeat', async () => {
    mockBanners.all = [onProcessor('a')]
    answers['p:a'] = [500]
    expect(await run()).toMatchObject({ failed: 1 })
    expect(await run()).toMatchObject({ fresh: 1 })

    jest.setSystemTime(Date.now() + RUN_EVERY_MS)
    expect(await run()).toMatchObject({ made: 1 })
  })

  it('is logged by the movie’s id, never by its title or a URL', async () => {
    mockBanners.all = [{ ...onTranscoder('a'), id: 'id-1' }]
    answers['s:a'] = [500]
    answers['p:a'] = [new Error('connect ECONNREFUSED')]
    await run()

    expect(mockLog.warn.mock.calls).toEqual([
      [{ movieId: 'id-1', detail: 'segment: 500' }, expect.stringContaining('transcoder')],
      [{ movieId: 'id-1', detail: 'clip: Error' }, expect.stringContaining('media processor')],
    ])
    const logged = JSON.stringify([mockLog.info, mockLog.warn, mockLog.error].flatMap((fn) => fn.mock.calls))
    expect(logged).not.toMatch(/https?:|Film/)
  })
})

describe('a busy transcoder', () => {
  const always429 = () => Array.from({ length: 1000 }, () => 429)

  it('is waited for once a run, and what it did not make is left for the next, however soon that comes', async () => {
    mockBanners.all = [onTranscoder('a'), onTranscoder('b'), onProcessor('c')]
    answers['s:a'] = Array.from({ length: 5 }, () => 429)
    answers['s:b'] = [429]

    expect(await run()).toEqual({ ...NOTHING, made: 1, busy: 2 })
    expect(wait).toHaveBeenCalledTimes(4)
    expect(asked).toEqual(['t:a', 't:b', 'p:c'])

    asked = []
    expect(await run()).toEqual({ ...NOTHING, made: 2, fresh: 1 })
    expect(asked).toEqual(['t:a', 't:b'])
  })

  it('still has the clips it made before used, though a new one never gets its turn', async () => {
    mockBanners.all = [onTranscoder('b'), onTranscoder('c')]
    await run()
    mockBanners.all = [onTranscoder('new'), onTranscoder('b'), onTranscoder('c')]
    answers['s:new'] = always429()

    for (let beat = 0; beat < 3; beat++) {
      jest.setSystemTime(Date.now() + RUN_EVERY_MS)
      asked = []
      segments = []
      // Made already, so they need no room and answer at once
      expect(await run()).toEqual({ ...NOTHING, made: 2, busy: 1 })
      expect(asked).toEqual(['t:new', 't:b', 't:c'])
      expect(segments.slice(-2)).toEqual(['b', 'c'])
    }
  })
})

describe('which clips are due', () => {
  it('only the new ones after a sync, and all of them at a heartbeat', async () => {
    mockBanners.all = [onProcessor('a'), onTranscoder('b')]
    expect(await run()).toEqual({ ...NOTHING, made: 2 })

    jest.setSystemTime(Date.now() + 5 * 60_000)
    mockBanners.all = [onTranscoder('new'), ...mockBanners.all]
    asked = []
    expect(await run()).toEqual({ ...NOTHING, made: 1, fresh: 2 })
    expect(asked).toEqual(['t:new'])

    expect(FRESH_FOR_MS).toBeLessThan(RUN_EVERY_MS)
    jest.setSystemTime(Date.now() + RUN_EVERY_MS)
    expect(await run()).toEqual({ ...NOTHING, made: 3 })
  })

  it('asks for every clip well inside the day the shortest-lived one is kept', () => {
    // Missed twice over, a run still comes in time
    expect(3 * RUN_EVERY_MS + FRESH_FOR_MS).toBeLessThan(24 * HOUR)
  })

  it('stops at a limit, says so, and takes the rest first the next time', async () => {
    const ids = Array.from({ length: MAX_CLIPS_PER_RUN + 3 }, (_, n) => `m${n}`)
    mockBanners.all = ids.map(onProcessor)

    expect(await run()).toEqual({ ...NOTHING, made: MAX_CLIPS_PER_RUN, left: 3 })
    expect(mockLog.warn).toHaveBeenCalledWith({ due: ids.length, limit: MAX_CLIPS_PER_RUN }, expect.any(String))

    asked = []
    jest.setSystemTime(Date.now() + RUN_EVERY_MS)
    await run()
    expect(asked.slice(0, 4)).toEqual(['p:m40', 'p:m41', 'p:m42', 'p:m0'])
  })

  it('forgets the clips that left the banners', async () => {
    mockBanners.all = [onProcessor('a'), onProcessor('b')]
    await run()
    expect(Object.keys(record().askedFor)).toHaveLength(2)
    mockBanners.all = [onProcessor('b')]
    await run()
    expect(Object.keys(record().askedFor)).toHaveLength(1)
  })
})

describe('one run at a time, whichever process it is in', () => {
  it('a second does nothing while the first has the work, and the work is let go of after', async () => {
    mockBanners.all = [onProcessor('a')]
    const [first, second] = await Promise.all([run(), run()])

    expect(first).toEqual({ ...NOTHING, made: 1 })
    expect(second).toEqual({ ...NOTHING, skipped: 'held' })
    expect(asked).toEqual(['p:a'])
    expect(record()).not.toHaveProperty('leaseUntil')
    expect(record()).not.toHaveProperty('leaseOwner')
  })

  it('the work of a process that was cut off is taken up once its lease has run out', async () => {
    mockBanners.all = [onProcessor('a')]
    records().docs = [{ _id: 'banner', leaseOwner: 'gone', leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() }]
    expect(await run()).toMatchObject({ skipped: 'held' })

    jest.setSystemTime(Date.now() + LEASE_MS)
    expect(await run()).toMatchObject({ skipped: null, made: 1 })
  })

  it('a long run renews its lease, and one that lost it stops without touching the new holder’s', async () => {
    mockBanners.all = [onProcessor('a'), onProcessor('b'), onProcessor('c')]
    const answer = global.fetch
    global.fetch = jest.fn(async (...args) => {
      // Each clip takes four minutes, so the three outlast one lease
      jest.setSystemTime(Date.now() + 4 * 60_000)
      const response = await answer(...args)
      expect(new Date(record().leaseUntil).getTime()).toBeGreaterThan(Date.now())
      if (asked.at(-1) === 'p:b') record().leaseOwner = 'someone-else'
      return response
    })

    await run()
    expect(asked).toEqual(['p:a', 'p:b'])
    expect(record().leaseOwner).toBe('someone-else')
    expect(mockLog.warn).toHaveBeenCalledWith('Another process took over the clip warm-up; this one stopped')
  })

  it('never throws, and lets go of the work, when the database gives out half-way', async () => {
    mockBanners.all = [onProcessor('a')]
    const find = jest.spyOn(users(), 'find').mockImplementationOnce(() => {
      throw new Error('connection reset')
    })
    expect(await run()).toEqual(NOTHING)
    expect(mockLog.error).toHaveBeenCalledTimes(1)
    expect(record()).not.toHaveProperty('leaseUntil')
    find.mockRestore()

    const claim = jest.spyOn(records(), 'findOneAndUpdate').mockRejectedValueOnce(new Error('connection reset'))
    expect(await run()).toEqual(NOTHING)
    claim.mockRestore()
  })
})
