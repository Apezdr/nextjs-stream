/**
 * One file server's status as anyone but an admin gets it: without its drives.
 *
 * A file server reports one level for its CPU, its memory and its drives
 * together, and does not say which of them raised it. A drive that is short of
 * room is always named in the message, though ("Drive /data is at 98.9%
 * capacity with 475.1 GB free."), so a message that names none is about load
 * and stays as it is. For one that does, the level is worked out again from
 * CPU and memory alone. Pure.
 */

const NAMES_A_DRIVE = /\bDrive \S.* is at [\d.]+% capacity/

// The file server's own default limits (its routes/systemStatus.mjs)
const LOAD_LIMITS = [
  { level: 'critical', cpu: 95, memory: 90 },
  { level: 'heavy', cpu: 85, memory: 80 },
  { level: 'elevated', cpu: 70, memory: 70 },
]

const LOAD_MESSAGES = {
  normal: 'System is operating normally.',
  elevated: 'System is under moderate load but operating normally.',
  heavy: 'System is under heavy load. User experience may be affected.',
  critical: 'System resources are critically constrained. User experience will be degraded.',
}

function loadLevel(metrics) {
  const cpu = Number.parseFloat(metrics?.cpu?.usage)
  const memory = Number.parseFloat(metrics?.memory?.usage)
  return LOAD_LIMITS.find((limit) => cpu >= limit.cpu || memory >= limit.memory)?.level ?? 'normal'
}

/**
 * @param {Object} server - An entry of the processed status's `servers`
 * @returns {Object}
 */
export function memberServerStatus(server) {
  const { incident, ...rest } = server
  const shown = { ...rest }
  if (rest.metrics) {
    // Mount paths and free space are the admin dashboard's
    const { disk: _disk, ...metrics } = rest.metrics
    shown.metrics = metrics
  }

  const texts = [server.message, incident?.message, ...(incident?.updates ?? []).map((update) => update?.message)]
  if (!texts.some((text) => NAMES_A_DRIVE.test(text ?? ''))) {
    return incident === undefined ? shown : { ...shown, incident }
  }

  if (!NAMES_A_DRIVE.test(server.message ?? '')) {
    // The drive is only in the incident's history: the level now is about load
    return { ...shown, incident: null }
  }
  const level = loadLevel(server.metrics)
  return {
    ...shown,
    level,
    // The file server's own field, which clients read when there is no level
    ...(server.status === undefined ? {} : { status: level }),
    message: LOAD_MESSAGES[level],
    incident: null,
    isIncidentActive: false,
    incidentStartedAt: undefined,
    minDisplayUntil: undefined,
  }
}
