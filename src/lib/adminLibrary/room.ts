// src/lib/adminLibrary/room.ts
// How long the media drive lasts at the pace new media arrives. Pure: the
// drives come from the file servers' status, the pace from arrivals.ts.

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/** Below this many days the menu and the Library page say how many are left. */
export const LOW_ROOM_DAYS = 14

/** Bytes from a file server's size text ("1.23 TB", 1024-based); null when it is not one. */
export function parseSize(text: unknown): number | null {
  const match = typeof text === 'string' ? text.trim().match(/^([\d.]+)\s*([KMGTP]?B)$/i) : null
  if (!match) return null
  const value = Number.parseFloat(match[1])
  return Number.isFinite(value) ? value * 1024 ** UNITS.indexOf(match[2].toUpperCase()) : null
}

export interface Room {
  serverId: string
  freeBytes: number
  totalBytes: number
  /** New media a day, over the last week. */
  perDayBytes: number
  /** Whole days until the drive is full at that pace; null when nothing arrived. */
  days: number | null
}

export const daysOfRoom = (freeBytes: number, perDayBytes: number): number | null =>
  perDayBytes > 0 ? Math.floor(freeBytes / perDayBytes) : null

interface StatusServer {
  serverId?: string
  metrics?: { disk?: { drives?: Array<{ type?: string; size?: string; available?: string }> } }
}

interface Drive {
  freeBytes: number
  totalBytes: number
  isPool: boolean
}

/** Several drives shown as one: its free space is the sum of theirs, one of which can be full. */
const POOL_TYPE = /mergerfs|unionfs|mhddfs/i

/** A real drive before a pool, then the larger one. */
const isLikelierMediaDrive = (a: Drive, b: Drive): boolean =>
  a.isPool === b.isPool ? a.totalBytes > b.totalBytes : b.isPool

/**
 * The room on the server that runs out first. A server's media drive is taken
 * to be its largest real one: a file server reports its drives but not which of
 * them holds the media, and reports pools beside the drives they are made of. A
 * pool counts only on a server that reports nothing else.
 *
 * @param servers - `servers` of the processed system status
 * @param perDayByServer - New media a day, by server id
 */
export function findRoom(servers: StatusServer[] | null | undefined, perDayByServer: Record<string, number>): Room | null {
  let tightest: Room | null = null
  for (const server of servers ?? []) {
    if (!server.serverId) continue
    let drive: Drive | null = null
    for (const { type, size, available } of server.metrics?.disk?.drives ?? []) {
      const totalBytes = parseSize(size)
      const freeBytes = parseSize(available)
      if (totalBytes === null || freeBytes === null) continue
      const candidate: Drive = { freeBytes, totalBytes, isPool: POOL_TYPE.test(type ?? '') }
      if (!drive || isLikelierMediaDrive(candidate, drive)) drive = candidate
    }
    if (!drive) continue
    const perDayBytes = perDayByServer[server.serverId] ?? 0
    const { freeBytes, totalBytes } = drive
    const room: Room = { serverId: server.serverId, freeBytes, totalBytes, perDayBytes, days: daysOfRoom(freeBytes, perDayBytes) }
    if (!tightest || runsOutFirst(room, tightest)) tightest = room
  }
  return tightest
}

function runsOutFirst(a: Room, b: Room): boolean {
  if (a.days !== null && b.days !== null) return a.days < b.days
  if (a.days !== null || b.days !== null) return a.days !== null
  return a.freeBytes < b.freeBytes
}

export const isRoomLow = (room: Room | null): room is Room & { days: number } =>
  room !== null && room.days !== null && room.days < LOW_ROOM_DAYS

/** "7 days left", "Under a day left". */
export const formatDaysLeft = (days: number): string =>
  days < 1 ? 'Under a day left' : `${days} ${days === 1 ? 'day' : 'days'} left`
