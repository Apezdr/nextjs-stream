import { getAllServers } from '@src/utils/config'
import { getWebhookIdForServer } from '@src/utils/webhookServer'
import { httpGet } from '@src/lib/httpHelper'
import { getLatestSystemStatus, getSystemStatusMessage } from '@src/utils/admin_utils'
import { formatServerLabel } from '@src/utils/serverLabel'
import { isAdminUser } from '@src/lib/roles/rules'
import { memberServerStatus } from './memberServerStatus'

const SERVER_ENDPOINT = '/api/system-status'
const DEFAULTS = {
  GLOBAL_TIMEOUT: 5000, // ms
  SERVER_TIMEOUT: 2000, // ms per-server
  HTTP_GET: {
    timeout: 1500,
    http2: true,
    retry: { limit: 2, baseDelay: 200 },
  },
  // The result is the same for every user (getSystemStatusFor narrows it after
  // this cache), and each computation probes every
  // file server and reads Mongo. Every signed-in tab polls system-status
  // every 30 s and the (styled) layout's banner calls this on every render,
  // so one computation serves all of them for this long.
  CACHE_TTL: 15_000, // ms
  // Two missed checks are in a row when they are no further apart than this,
  // and a server's last answer stands in for one missed check for as long.
  // Open tabs ask every 30 s; with nobody on the site, hours can pass between
  // two checks, and those say nothing about each other.
  RECENT: 2 * 60_000, // ms
}

/**
 * What the checks remember. On globalThis because the build holds this module
 * twice, for the pages (the banner) and for the API routes (the poll). With
 * one each, both would probe the file server within the same slow second, and
 * each would need two misses of its own.
 * `servers`: server id -> { answer, answeredAt, missedAt }
 */
const STORE = Symbol.for('nextjs-stream.systemStatus')
const memory = (globalThis[STORE] ??= { cached: null, inFlight: null, servers: new Map() })

/**
 * Worst-level ranking. `unknown` (a file server that did not answer twice in
 * a row) sits above `normal` but below every load level, which is how
 * StatusBannerClient already ranks it: a load level on any server names that
 * server, and only when there is none does `unknown` become the overall level.
 */
const LEVELS = ['normal', 'unknown', 'elevated', 'heavy', 'critical']

/** Wrap any promise to reject after ms with the given message */
function withTimeout(promise, ms, message) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(message)), ms)),
  ])
}

/**
 * Build a uniform status object.
 * If data is null or error is set, returns an 'unknown' status.
 */
function buildStatus(server, data = null, headers = {}, error = null) {
  const base = {
    serverId: server.id,
    // Every signed-in user sees this, so it stays the neutral id-derived label
    // ("Server 2"), never the operator's SERVER_DISPLAY_NAME.
    serverName: formatServerLabel(server.id),
    lastUpdated: headers['last-modified'] ?? new Date().toISOString(),
  }

  if (error) {
    return { ...base, level: 'unknown', message: error, error }
  }
  if (!data) {
    return { ...base, level: 'unknown', message: 'Status information not available' }
  }

  const result = { ...base, ...data, etag: headers.etag ?? null }
  return result
}

/**
 * What to say of a server that missed this check.
 *
 * One miss is not an outage: a file server with busy disks can take longer
 * than SERVER_TIMEOUT once and answer the next check in milliseconds. So the
 * first miss repeats the server's last answer, or says 'unknown' when there is
 * no recent one, and `checkMissed` keeps it out of the overall level (see
 * summarize). A second miss in a row is reported as unreachable.
 */
function missedStatus(server) {
  const now = Date.now()
  const known = memory.servers.get(server.id) ?? {}
  memory.servers.set(server.id, { ...known, missedAt: now })

  if (now - known.missedAt <= DEFAULTS.RECENT) {
    return buildStatus(server, null, {}, 'Server unreachable')
  }
  const answer = now - known.answeredAt <= DEFAULTS.RECENT ? known.answer : buildStatus(server)
  return { ...answer, checkMissed: true }
}

async function fetchAllStatuses(servers) {
  const tasks = servers.map((server) =>
    withTimeout(fetchOneStatus(server), DEFAULTS.SERVER_TIMEOUT, 'Server timeout')
  )
  const settled = await Promise.allSettled(tasks)
  return settled.map((r, i) => {
    if (r.status === 'fulfilled') {
      memory.servers.set(servers[i].id, { answer: r.value, answeredAt: Date.now() })
      return r.value
    }
    // Every signed-in user receives this list, and a transport error can name
    // the internal endpoint (host and port). The reason stays in the log.
    console.warn(`System status: ${servers[i].id} did not answer:`, r.reason?.message)
    return missedStatus(servers[i])
  })
}

async function fetchOneStatus(server) {
  const webhookId = await getWebhookIdForServer(server.id)
  const headers = webhookId ? { 'X-Webhook-ID': webhookId } : {}
  const endpoint = `${server.internalEndpoint || server.syncEndpoint}${SERVER_ENDPOINT}`
  const useHttp2 = endpoint.startsWith('https://')

  // Using internalEndpoint for server-to-server requests; falls back to syncEndpoint if unset.
  const { data, headers: resp } = await httpGet(
    endpoint,
    { ...DEFAULTS.HTTP_GET, headers, http2: useHttp2 }
  )

  return buildStatus(server, data, resp)
}

/** The whole status from its servers: the worst level (see LEVELS for where 'unknown' ranks) and what to say about it. */
function summarize(servers, updatedAt) {
  // One missed check and no earlier answer: nothing to warn about yet
  const known = servers.filter((server) => !(server.checkMissed && server.level === 'unknown'))
  const level = known.reduce(
    (worst, server) => (LEVELS.indexOf(server.level || 'normal') > LEVELS.indexOf(worst) ? server.level : worst),
    'normal'
  )
  return {
    overall: { level, message: getSystemStatusMessage(level, known), updatedAt },
    servers,
    hasActiveIncidents: servers.some((server) => server.isIncidentActive),
  }
}

/**
 * Gets processed system status with proper incident handling
 * This function encapsulates the logic from the API route for reuse.
 * Cached for DEFAULTS.CACHE_TTL; callers arriving while it is computed share
 * that computation.
 * @returns {Promise<Object>} Processed system status data
 */
export async function getProcessedSystemStatus() {
  if (memory.cached && Date.now() < memory.cached.expiresAt) return memory.cached.value
  if (!memory.inFlight) {
    memory.inFlight = computeProcessedSystemStatus()
      .then((value) => {
        memory.cached = { value, expiresAt: Date.now() + DEFAULTS.CACHE_TTL }
        return value
      })
      .finally(() => {
        memory.inFlight = null
      })
  }
  return memory.inFlight
}

/**
 * The status one signed-in user is told. An admin gets all of it. Anyone else
 * hears nothing about drives (memberServerStatus.js): a drive filling up is the
 * admin's to deal with, and slows nothing down for a viewer.
 *
 * @param {import('@src/lib/roles/rules').AccessUser} user
 */
export async function getSystemStatusFor(user) {
  const status = await getProcessedSystemStatus()
  if (isAdminUser(user)) return status
  return summarize(status.servers.map(memberServerStatus), status.overall?.updatedAt)
}

async function computeProcessedSystemStatus() {
  const servers = getAllServers()

  const normalizeServerStatusList = (serversValue) => {
    if (Array.isArray(serversValue)) return serversValue
    if (serversValue && typeof serversValue === 'object') {
      return Object.entries(serversValue).map(([serverId, status]) => ({
        ...status,
        serverId: status?.serverId ?? serverId,
      }))
    }
    return []
  }

  const normalizeIncidents = (incidentsValue) =>
    Array.isArray(incidentsValue) ? incidentsValue : []

  try {
    // Fetch all server statuses in parallel
    const statuses = await withTimeout(
      fetchAllStatuses(servers),
      DEFAULTS.GLOBAL_TIMEOUT,
      'Global operation timeout'
    )

    // Process each server status and handle embedded incidents
    const processed = statuses.map((serverStatus) => {
      // Start with the base server status
      let processedServer = { ...serverStatus }
      
      // Check if server has an embedded incident
      if (serverStatus.incident && !serverStatus.incident.resolvedAt) {
        // If incident exists and isn't resolved, merge incident data into server level
        processedServer = {
          ...processedServer,
          level: serverStatus.status, // Use status as level for incident servers
          message: serverStatus.incident.message || serverStatus.message,
          isIncidentActive: true,
          incidentStartedAt: serverStatus.incident.startTime,
          minDisplayUntil: new Date(Date.now() + 10 * 60 * 1000).toISOString(), // 10 minutes from now
        }
      } else {
        // No active incident: the file server's own status. A server that did
        // not answer has no status, and buildStatus already marked it
        // 'unknown' — keep that rather than reporting it as healthy.
        processedServer = {
          ...processedServer,
          level: serverStatus.status || serverStatus.level || 'unknown',
          isIncidentActive: false,
        }
      }
      
      return processedServer
    })

    // Also check database for any additional incidents (backward compatibility)
    const latestStatus = await getLatestSystemStatus()
    const dbIncidents = normalizeIncidents(
      latestStatus.normalizedActiveIncidents ?? latestStatus.activeIncidents
    ).filter((i) => !i.resolvedAt)
    
    // Merge any database incidents that aren't already handled by embedded incidents
    const merged = processed.map((serverStatus) => {
      // Skip if server already has an active incident
      if (serverStatus.isIncidentActive) {
        return serverStatus
      }
      
      // Check for database incident for this server
      const dbIncident = dbIncidents.find((inc) => 
        inc.serverId === serverStatus.serverId && 
        new Date(inc.minDisplayUntil) > new Date()
      )
      
      if (dbIncident) {
        return {
          ...serverStatus,
          level: dbIncident.level,
          message: dbIncident.message,
          isIncidentActive: true,
          incidentStartedAt: dbIncident.startedAt,
          minDisplayUntil: dbIncident.minDisplayUntil,
        }
      }
      
      return serverStatus
    })

    return summarize(merged, new Date().toISOString())

  } catch (err) {
    console.error('Error getting processed system status:', err)
    
    // Fallback response
    const latestStatus = await getLatestSystemStatus()
    const latest = normalizeServerStatusList(latestStatus.normalizedServers ?? latestStatus.servers)
    const incidents = normalizeIncidents(
      latestStatus.normalizedActiveIncidents ?? latestStatus.activeIncidents
    ).filter((i) => !i.resolvedAt)

    const fallback = servers.map((s) => {
      const cached = latest.find((l) => l.serverId === s.id)
      return cached ?? buildStatus(s, null, {}, 'Global timeout')
    })

    return {
      overall: {
        level: 'unknown',
        message: 'System status temporarily unavailable',
        updatedAt: new Date().toISOString(),
      },
      servers: fallback,
      hasActiveIncidents: incidents.length > 0,
    }
  }
}