// src/lib/clipWarmUp/makeClip.ts
// Has one clip made, by asking for it the way the TV app would. A HEAD runs the
// encode, waits for it and counts as a use, in both services, so the clip is
// ready, and stays, without its bytes being sent. No request carries a key:
// neither service asks for one here.
import { context } from '@opentelemetry/api'
import { suppressTracing } from '@opentelemetry/core'

export interface Clip {
  url: string
  source: 'transcoder' | 'processor'
  /** The transcoder's URL for a clip it did not make when last asked, which the processor makes meanwhile. */
  insteadOf?: string
}

/**
 * - made: the whole clip was asked for and is there
 * - refused: the transcoder will not make this clip, now or later
 * - busy: the transcoder has no room for low-priority work
 * - failed: anything else
 */
export interface Outcome {
  result: 'made' | 'refused' | 'busy' | 'failed'
  /** What happened, for the log: never a URL, which holds the title. */
  detail?: string
}

export interface ClipContext {
  /** Runs before every request; throws to give the clip up. */
  keep: () => Promise<void>
  wait: (ms: number) => Promise<void>
  /** Whether a busy transcoder is waited for. Without, the first busy answer ends the clip. */
  patient: boolean
}

/**
 * Long enough for a slow encode on the CPU, and for the scan a transcoder makes
 * of a large file before its first playlist. Under the five minutes after
 * which fetch itself gives up on an answer.
 */
const REQUEST_TIMEOUT_MS = 4 * 60_000

/** What a master answers when asking again won't help. 501 is low priority turned off. */
const REFUSALS = new Set([400, 404, 406, 501])

/** How often in a row a busy transcoder is asked again. Each answer that is not "busy" starts the count over. */
const MAX_WAITS = 4
const DEFAULT_WAIT_MS = 5_000
const MAX_WAIT_MS = 60_000

/**
 * More segments than a clip can hold: two minutes, of a second each. A server
 * that ignored the window lists the whole title, which must not be encoded.
 */
const MAX_SEGMENTS = 120

interface Answer {
  /** 0: no answer */
  status: number
  body: string
  retryAfter: string | null
  error?: string
}

async function ask(method: 'GET' | 'HEAD', url: string, redirect: RequestRedirect): Promise<Answer> {
  try {
    // Untraced: a run makes hundreds of these, each a trace of its own, and a
    // client span is named after its URL
    const response = await context.with(suppressTracing(context.active()), () =>
      fetch(url, { method, redirect, cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    )
    const body = method === 'GET' ? await response.text() : ''
    return { status: response.status, body, retryAfter: response.headers.get('retry-after') }
  } catch (error) {
    // The message can hold the URL; the code and the name can't
    const { name, cause } = error as Error & { cause?: { code?: string } }
    return { status: 0, body: '', retryAfter: null, error: cause?.code ?? name }
  }
}

function retryAfterMs(value: string | null): number {
  const seconds = /^\d+$/.test(value ?? '') ? Number(value) : 0
  return seconds > 0 ? Math.min(seconds * 1000, MAX_WAIT_MS) : DEFAULT_WAIT_MS
}

const isOk = ({ status }: Answer) => status >= 200 && status < 300

const failure = (what: string, { status, error }: Answer): Outcome => ({
  result: status === 429 ? 'busy' : 'failed',
  detail: `${what}: ${status || error}`,
})

/** The value of `name` in a playlist tag's attribute list, unquoted. */
function attribute(tag: string, name: string): string | undefined {
  for (const [, key, value] of tag.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^",]*)/g)) {
    if (key === name) return value.replace(/^"|"$/g, '')
  }
  return undefined
}

const lines = (playlist: string) => playlist.split('\n').map((line) => line.trim())
const uris = (playlist: string) => lines(playlist).filter((line) => line && !line.startsWith('#'))

/** The playlists behind the picture and the sound. I-frame ones are for scrubbing, which a preview has none of. */
function playlistUris(master: string): string[] {
  const audio = lines(master)
    .filter((line) => line.startsWith('#EXT-X-MEDIA:') && attribute(line, 'TYPE') === 'AUDIO')
    .map((line) => attribute(line, 'URI'))
    .filter((uri): uri is string => !!uri)
  return [...uris(master), ...audio]
}

/** The URIs as URLs, each once; null when one leaves the transcoder's origin. */
function resolveAll(found: string[], base: string): string[] | null {
  const { origin } = new URL(base)
  const urls = new Set<string>()
  for (const uri of found) {
    if (!URL.canParse(uri, base)) return null
    const url = new URL(uri, base)
    if (url.origin !== origin) return null
    urls.add(url.href)
  }
  return [...urls]
}

/**
 * A clip from the transcoder: its master, every picture and sound playlist in
 * it, then every segment they list, one after another. The init segments are
 * not asked for: the encode writes them with the segments, and the transcoder
 * keeps them for as long.
 *
 * Only the clip's own origin is ever asked: nothing a playlist names elsewhere,
 * and no redirect.
 */
async function askTranscoder(masterUrl: string, { keep, wait, patient }: ClipContext): Promise<Outcome> {
  const maxWaits = patient ? MAX_WAITS : 0
  const patiently = async (method: 'GET' | 'HEAD', url: string): Promise<Answer> => {
    for (let waits = 0; ; waits++) {
      await keep()
      const answer = await ask(method, url, 'error')
      if (answer.status !== 429 || waits === maxWaits) return answer
      await wait(retryAfterMs(answer.retryAfter))
    }
  }

  const master = await patiently('GET', masterUrl)
  if (REFUSALS.has(master.status)) return { result: 'refused', detail: `master: ${master.status}` }
  if (!isOk(master)) return failure('master', master)

  const playlists = resolveAll(playlistUris(master.body), masterUrl)
  if (!playlists) return { result: 'failed', detail: 'master: a playlist on another origin' }

  const segments = new Set<string>()
  for (const playlistUrl of playlists) {
    const playlist = await patiently('GET', playlistUrl)
    if (!isOk(playlist)) return failure('playlist', playlist)
    const listed = resolveAll(uris(playlist.body), playlistUrl)
    if (!listed) return { result: 'failed', detail: 'playlist: a segment on another origin' }
    if (listed.length > MAX_SEGMENTS) return { result: 'failed', detail: `playlist: ${listed.length} segments is no clip` }
    for (const segment of listed) segments.add(segment)
  }
  if (segments.size === 0) return { result: 'failed', detail: 'no segments' }

  for (const segment of segments) {
    const answer = await patiently('HEAD', segment)
    if (!isOk(answer)) return failure('segment', answer)
  }
  return { result: 'made' }
}

async function askProcessor(url: string, { keep }: ClipContext): Promise<Outcome> {
  await keep()
  const answer = await ask('HEAD', url, 'follow')
  return isOk(answer) ? { result: 'made' } : { result: 'failed', detail: `clip: ${answer.status || answer.error}` }
}

/** Has the clip made. Throws only what `keep` throws. */
export function makeClip(clip: Clip, clipContext: ClipContext): Promise<Outcome> {
  return clip.source === 'transcoder' ? askTranscoder(clip.url, clipContext) : askProcessor(clip.url, clipContext)
}
