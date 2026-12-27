import 'server-only'

import { getAllServers } from '@src/utils/config'
import { formatServerLabel } from '@src/utils/serverLabel'
import { getWebhookIdForServer } from '@src/utils/webhookServer'

const TIMEOUT_MS = 4000

type ServerConfig = {
  id: string
  displayName?: string
  internalEndpoint?: string
  syncEndpoint?: string
}

/** One processor's answer to a GET. `error` says why there is none, in words fit for the page. */
export interface ProcessorAnswer {
  id: string
  label: string
  error: string | null
  /** The HTTP status, or null when nothing came back */
  httpStatus: number | null
  body: any
}

/** Ask every media processor the same thing. Never throws: a server that does not answer says why. */
export async function askProcessors(path: string): Promise<ProcessorAnswer[]> {
  return Promise.all((getAllServers() as ServerConfig[]).map((server) => askProcessor(server, path)))
}

async function askProcessor(server: ServerConfig, path: string): Promise<ProcessorAnswer> {
  const silent: ProcessorAnswer = {
    id: server.id,
    label: server.displayName || formatServerLabel(server.id),
    error: null,
    httpStatus: null,
    body: null,
  }
  const endpoint = server.internalEndpoint || server.syncEndpoint
  if (!endpoint) return { ...silent, error: 'It has no media processor URL' }

  try {
    const webhookId = await getWebhookIdForServer(server.id)
    const response = await fetch(`${endpoint.replace(/\/+$/, '')}${path}`, {
      headers: { Accept: 'application/json', ...(webhookId ? { 'X-Webhook-ID': webhookId } : {}) },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) {
      return { ...silent, httpStatus: response.status, error: `Its media processor answered ${response.status}` }
    }
    return { ...silent, httpStatus: response.status, body: await response.json() }
  } catch (error) {
    // A transport error can name the internal endpoint: that stays in the log.
    console.warn(
      `${path}: ${server.id} did not answer:`,
      error instanceof Error ? error.message : String(error)
    )
    return { ...silent, error: 'Its media processor did not answer' }
  }
}
