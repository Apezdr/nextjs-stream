import 'server-only'

import { askProcessors } from './askProcessors'
import type { CaptionServer } from './captionModels'

/** Ask every media processor which caption models it can run. Never throws: a server that does not answer says why. */
export async function getCaptionServers(): Promise<CaptionServer[]> {
  const answers = await askProcessors('/api/captions/health')
  return answers.map(({ id, label, error, body: health }) => {
    const silent: CaptionServer = {
      id,
      label,
      error,
      status: null,
      statusReason: null,
      gpuBackend: null,
      model: null,
      models: [],
    }
    if (error) return silent
    if (!Array.isArray(health?.models)) {
      return { ...silent, error: 'Its media processor is too old to list its models: update it' }
    }
    return {
      ...silent,
      status: health.status,
      statusReason: health.statusReason,
      gpuBackend: health.engine?.gpuBackend ?? null,
      model: health.engine?.model ?? null,
      models: health.models,
    }
  })
}
