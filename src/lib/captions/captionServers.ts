import 'server-only'

import { getAllServers } from '@src/utils/config'
import { formatServerLabel } from '@src/utils/serverLabel'
import { getWebhookIdForServer } from '@src/utils/webhookServer'
import type { CaptionServer } from './captionModels'

const TIMEOUT_MS = 4000

type ServerConfig = {
  id: string
  displayName?: string
  internalEndpoint?: string
  syncEndpoint?: string
}

/** Ask every media processor which caption models it can run. Never throws: a server that does not answer says why. */
export async function getCaptionServers(): Promise<CaptionServer[]> {
  return Promise.all((getAllServers() as ServerConfig[]).map(askServer))
}

async function askServer(server: ServerConfig): Promise<CaptionServer> {
  const silent: CaptionServer = {
    id: server.id,
    label: server.displayName || formatServerLabel(server.id),
    error: null,
    status: null,
    statusReason: null,
    gpuBackend: null,
    model: null,
    models: [],
  }
  const endpoint = server.internalEndpoint || server.syncEndpoint
  if (!endpoint) return { ...silent, error: 'It has no media processor URL' }

  try {
    const webhookId = await getWebhookIdForServer(server.id)
    const response = await fetch(`${endpoint.replace(/\/+$/, '')}/api/captions/health`, {
      headers: { Accept: 'application/json', ...(webhookId ? { 'X-Webhook-ID': webhookId } : {}) },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return { ...silent, error: `Its media processor answered ${response.status}` }

    const health = await response.json()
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
  } catch (error) {
    // A transport error can name the internal endpoint: that stays in the log.
    console.warn(
      `Caption models: ${server.id} did not answer:`,
      error instanceof Error ? error.message : String(error)
    )
    return { ...silent, error: 'Its media processor did not answer' }
  }
}
