import 'server-only'

import { askProcessors } from '@src/lib/captions/askProcessors'

/** The media processor's route that episodeClipBaseURL points the TV app at. */
const ROUTE = '/videoClip/tv/:showName/:season/:episode/clip.mp4'

/** The media processors that can't make episode previews, and why. Never throws. */
export async function getProcessorsWithoutPreviews(): Promise<{ id: string; label: string; problem: string }[]> {
  const answers = await askProcessors('/') // its own description, routes included
  return answers.flatMap(({ id, label, error, body }) => {
    if (!error && body?.endpoints?.clips?.routes?.includes(ROUTE)) return []
    return [{ id, label, problem: error ?? 'Its media processor is too old to make episode previews: update it' }]
  })
}
