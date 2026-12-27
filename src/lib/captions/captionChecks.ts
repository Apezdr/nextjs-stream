import 'server-only'

import { askProcessors } from './askProcessors'

/** A caption file a processor has something to say about. Those that fit are only counted. */
export interface CaptionCheckItem {
  path: string
  mediaType: 'movie' | 'tv'
  /** The title's folder on the file server */
  title: string
  season: number | null
  episode: number | null
  languageName: string
  /** What is wrong, or why it could not be checked, as a sentence */
  summary: string
  /** false: it could not be checked */
  wouldReject: boolean
  checkedAt: string
}

/** One processor's answer (GET /api/captions/checks), or why there is none. */
export interface CaptionCheckServer {
  id: string
  label: string
  error: string | null
  /** Why it cannot check captions at the moment, or null */
  problem: string | null
  since: string | null
  waiting: number
  counts: { fits: number; wouldReject: number; unchecked: number }
  items: CaptionCheckItem[]
}

/** What the check of new captions found on every media processor. Never throws. */
export async function getCaptionChecks(): Promise<CaptionCheckServer[]> {
  const answers = await askProcessors('/api/captions/checks')
  return answers.map(({ id, label, error, httpStatus, body }) => {
    const tooOld = httpStatus === 404 || (!error && !Array.isArray(body?.items))
    if (error || tooOld) {
      return {
        id,
        label,
        error: tooOld ? 'Its media processor is too old to check captions: update it' : error,
        problem: null,
        since: null,
        waiting: 0,
        counts: { fits: 0, wouldReject: 0, unchecked: 0 },
        items: [],
      }
    }
    const { problem, since, waiting, counts, items } = body
    return { id, label, error: null, problem, since, waiting, counts, items }
  })
}
