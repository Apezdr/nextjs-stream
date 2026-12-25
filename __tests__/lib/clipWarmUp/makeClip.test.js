/**
 * @jest-environment node
 *
 * src/lib/clipWarmUp/makeClip.ts: one clip asked for the way the TV app would,
 * against a pretend transcoder and media processor.
 */
import { makeClip } from '@src/lib/clipWarmUp/makeClip'

const ORIGIN = 'https://transcoder.example.com'
const CLIP = 'range=sdr&min_height=1080&start=3200&end=3250&priority=low'
const MASTER = `${ORIGIN}/stream/a2V5/master.m3u8?${CLIP}`
const WINDOW = 'start=3200&end=3250&priority=low'
const SEGMENT = 'clip=533-534&priority=low'

const master = [
  '#EXTM3U',
  '#EXT-X-INDEPENDENT-SEGMENTS',
  `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English, TYPE=SUBTITLES",LANGUAGE="en",DEFAULT=YES,URI="/stream/a2V5/a/aud/en/index.m3u8?${WINDOW}"`,
  `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",URI="/stream/a2V5/s/en.m3u8"`,
  '#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"',
  `/stream/a2V5/v/0/index.m3u8?${WINDOW}`,
  '',
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aud"',
  // Relative to the master, as a playlist may also write it
  `v/1/index.m3u8?${WINDOW}`,
  `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=200000,URI="/stream/a2V5/v/7/iframe.m3u8?${WINDOW}"`,
].join('\r\n')

const media = (...segments) =>
  ['#EXTM3U', '#EXT-X-MAP:URI="/stream/a2V5/v/0/init.mp4"', ...segments.flatMap((uri) => ['#EXTINF:6.006,', uri]), '#EXT-X-ENDLIST'].join('\n')

const playlists = {
  '/stream/a2V5/master.m3u8': master,
  '/stream/a2V5/v/0/index.m3u8': media(`/stream/a2V5/v/0/533.m4s?${SEGMENT}`, `/stream/a2V5/v/0/534.m4s?${SEGMENT}`),
  '/stream/a2V5/v/1/index.m3u8': media(`533.m4s?${SEGMENT}`, `534.m4s?${SEGMENT}`),
  '/stream/a2V5/a/aud/en/index.m3u8': media(`/stream/a2V5/a/aud/en/600.m4s?${SEGMENT}`),
}

/** What was asked for, in order: "GET /path?query". */
let asked
/** Answers for a path before its ordinary one, first to last. */
let instead
const realFetch = global.fetch

const reply = (status, headers) => () => new Response(null, { status, headers })
const busy = (retryAfter) => reply(429, retryAfter === undefined ? {} : { 'Retry-After': retryAfter })

beforeEach(() => {
  asked = []
  instead = {}
  global.fetch = jest.fn(async (url, init) => {
    const { origin, pathname, search } = new URL(url)
    asked.push(`${init.method} ${origin === ORIGIN ? '' : origin}${pathname}${search}`)
    const answer = instead[pathname]?.shift()
    if (answer) return answer()
    if (init.method === 'HEAD') return new Response(null, { status: 200 })
    return playlists[pathname] ? new Response(playlists[pathname]) : new Response('no', { status: 404 })
  })
})

afterEach(() => {
  global.fetch = realFetch
})

const context = (patient = true) => ({ keep: jest.fn(async () => {}), wait: jest.fn(async () => {}), patient })
const fromTranscoder = (ctx = context()) => makeClip({ url: MASTER, source: 'transcoder' }, ctx)

const PLAYLIST_REQUESTS = [
  `GET /stream/a2V5/master.m3u8?${CLIP}`,
  `GET /stream/a2V5/v/0/index.m3u8?${WINDOW}`,
  `GET /stream/a2V5/v/1/index.m3u8?${WINDOW}`,
  `GET /stream/a2V5/a/aud/en/index.m3u8?${WINDOW}`,
]
const SEGMENT_REQUESTS = [
  `HEAD /stream/a2V5/v/0/533.m4s?${SEGMENT}`,
  `HEAD /stream/a2V5/v/0/534.m4s?${SEGMENT}`,
  `HEAD /stream/a2V5/v/1/533.m4s?${SEGMENT}`,
  `HEAD /stream/a2V5/v/1/534.m4s?${SEGMENT}`,
  `HEAD /stream/a2V5/a/aud/en/600.m4s?${SEGMENT}`,
]

describe('a clip from the transcoder', () => {
  it('is the master, the picture and sound playlists in it, then each of their segments, by HEAD', async () => {
    expect(await fromTranscoder()).toEqual({ result: 'made' })
    // Not the scrubbing playlist, the subtitles or the init segments
    expect(asked).toEqual([...PLAYLIST_REQUESTS, ...SEGMENT_REQUESTS])
  })

  it('is asked for one request at a time, with no credentials', async () => {
    let open = 0
    const answer = global.fetch
    global.fetch = jest.fn(async (url, init) => {
      open += 1
      expect(open).toBe(1)
      await new Promise((resolve) => setImmediate(resolve))
      open -= 1
      return answer(url, init)
    })
    await fromTranscoder()

    for (const [, init] of global.fetch.mock.calls) {
      expect(init).not.toHaveProperty('headers')
      // A redirect could lead to another host
      expect(init.redirect).toBe('error')
    }
  })

  it('keeps the work before every request, and stops where that throws', async () => {
    const ctx = context()
    ctx.keep.mockResolvedValueOnce().mockResolvedValueOnce().mockRejectedValueOnce(new Error('taken over'))
    await expect(fromTranscoder(ctx)).rejects.toThrow('taken over')
    expect(asked).toEqual(PLAYLIST_REQUESTS.slice(0, 2))
  })

  it.each([400, 404, 406, 501])('is refused when the master answers %i', async (status) => {
    instead['/stream/a2V5/master.m3u8'] = [reply(status)]
    expect(await fromTranscoder()).toEqual({ result: 'refused', detail: `master: ${status}` })
    expect(asked).toHaveLength(1)
  })

  it.each([401, 500, 502, 503])('has only failed when the master answers %i', async (status) => {
    instead['/stream/a2V5/master.m3u8'] = [reply(status)]
    expect(await fromTranscoder()).toEqual({ result: 'failed', detail: `master: ${status}` })
  })

  it('has only failed when a segment answers what would refuse the clip from the master', async () => {
    instead['/stream/a2V5/v/0/534.m4s'] = [reply(501)]
    expect(await fromTranscoder()).toEqual({ result: 'failed', detail: 'segment: 501' })
    expect(asked.at(-1)).toBe(SEGMENT_REQUESTS[1])
  })

  it('says what went wrong with a request that got no answer, without the URL', async () => {
    instead['/stream/a2V5/v/1/index.m3u8'] = [
      () => {
        throw Object.assign(new TypeError(`fetch failed for ${MASTER}`), { cause: { code: 'ECONNRESET' } })
      },
    ]
    expect(await fromTranscoder()).toEqual({ result: 'failed', detail: 'playlist: ECONNRESET' })
  })
})

describe('a busy transcoder', () => {
  it('is asked again after the time it names, for the same thing', async () => {
    instead['/stream/a2V5/v/0/533.m4s'] = [busy('7'), busy('2')]
    const ctx = context()

    expect(await fromTranscoder(ctx)).toEqual({ result: 'made' })
    expect(ctx.wait.mock.calls).toEqual([[7000], [2000]])
    expect(asked.filter((request) => request === SEGMENT_REQUESTS[0])).toHaveLength(3)
  })

  it('is left alone after a few busy answers in a row', async () => {
    instead['/stream/a2V5/v/0/534.m4s'] = Array.from({ length: 20 }, () => busy('3'))
    const ctx = context()

    expect(await fromTranscoder(ctx)).toEqual({ result: 'busy', detail: 'segment: 429' })
    expect(ctx.wait).toHaveBeenCalledTimes(4)
    expect(asked.at(-1)).toBe(SEGMENT_REQUESTS[1])
  })

  it('is not waited for without patience: what is made already still answers', async () => {
    const ctx = context(false)
    expect(await fromTranscoder(ctx)).toEqual({ result: 'made' })

    instead['/stream/a2V5/v/1/533.m4s'] = [busy('1')]
    expect(await fromTranscoder(ctx)).toEqual({ result: 'busy', detail: 'segment: 429' })
    expect(asked.at(-1)).toBe(SEGMENT_REQUESTS[2])
    expect(ctx.wait).not.toHaveBeenCalled()
  })

  it('can be busy before every segment and still finish: each answer starts the count over', async () => {
    for (const request of SEGMENT_REQUESTS) {
      instead[request.slice(5).split('?')[0]] = [busy('1'), busy('1'), busy('1')]
    }
    expect(await fromTranscoder()).toEqual({ result: 'made' })
  })

  it.each([
    [undefined, 5000],
    ['soon', 5000],
    ['0', 5000],
    ['-3', 5000],
    ['86400', 60_000],
  ])('Retry-After: %s waits %i ms', async (retryAfter, ms) => {
    instead['/stream/a2V5/master.m3u8'] = [busy(retryAfter)]
    const ctx = context()
    await fromTranscoder(ctx)
    expect(ctx.wait.mock.calls).toEqual([[ms]])
  })
})

describe('what a playlist may name', () => {
  const answerWith = (path, body) => {
    instead[path] = [() => new Response(body)]
  }

  it('no playlist on another origin: nothing in that master is asked for', async () => {
    answerWith('/stream/a2V5/master.m3u8', `${master}\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://elsewhere.example.com/v/0/index.m3u8`)
    expect(await fromTranscoder()).toEqual({ result: 'failed', detail: 'master: a playlist on another origin' })
    expect(asked).toEqual(PLAYLIST_REQUESTS.slice(0, 1))
  })

  it.each(['https://elsewhere.example.com/533.m4s', '//elsewhere.example.com/533.m4s', 'http://transcoder.example.com/533.m4s'])(
    'no segment on another origin: %s',
    async (uri) => {
      answerWith('/stream/a2V5/v/0/index.m3u8', media(`/stream/a2V5/v/0/533.m4s?${SEGMENT}`, uri))
      expect(await fromTranscoder()).toEqual({ result: 'failed', detail: 'playlist: a segment on another origin' })
      expect(asked).toEqual(PLAYLIST_REQUESTS.slice(0, 2))
    }
  )

  it('not the whole title, which a server that ignored the window would list', async () => {
    answerWith('/stream/a2V5/v/0/index.m3u8', media(...Array.from({ length: 1200 }, (_, n) => `/stream/a2V5/v/0/${n}.m4s`)))
    expect(await fromTranscoder()).toEqual({ result: 'failed', detail: 'playlist: 1200 segments is no clip' })
    expect(asked).toEqual(PLAYLIST_REQUESTS.slice(0, 2))
  })

  it('something: a master with nothing in it made no clip', async () => {
    answerWith('/stream/a2V5/master.m3u8', '#EXTM3U\n')
    expect(await fromTranscoder()).toEqual({ result: 'failed', detail: 'no segments' })
  })
})

describe('a clip from the media processor', () => {
  const url = 'https://default.example.com/node/videoClip/movie/A%20Film?start=3200&end=3250&useOriginalVideo=true'
  const fromProcessor = () => makeClip({ url, source: 'processor' }, context())

  it('is one HEAD of the URL the TV app is given', async () => {
    expect(await fromProcessor()).toEqual({ result: 'made' })
    expect(asked).toEqual([`HEAD ${url}`])
  })

  it('is given minutes, for an encode on a slow CPU', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    await fromProcessor()
    expect(timeout).toHaveBeenCalledWith(4 * 60_000)
    timeout.mockRestore()
  })

  it.each([400, 404, 500])('has failed on a %i: there is no one else to make it', async (status) => {
    instead['/node/videoClip/movie/A%20Film'] = [reply(status)]
    expect(await fromProcessor()).toEqual({ result: 'failed', detail: `clip: ${status}` })
  })
})
