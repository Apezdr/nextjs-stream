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
  metrics?: { disk?: { drives?: Array<{ size?: string; available?: string }> } }
}

/**
 * The room on the server that runs out first. A server's media drive is taken
 * to be its largest: a file server reports its drives but not which of them
 * holds the media.
 *
 * @param servers - `servers` of the processed system status
 * @param perDayByServer - New media a day, by server id
 */
export function findRoom(servers: StatusServer[] | null | undefined, perDayByServer: Record<string, number>): Room | null {
  let tightest: Room | null = null
  for (const server of servers ?? []) {
    if (!server.serverId) continue
    let drive: { freeBytes: number; totalBytes: number } | null = null
    for (const { size, available } of server.metrics?.disk?.drives ?? []) {
      const totalBytes = parseSize(size)
      const freeBytes = parseSize(available)
      if (totalBytes === null || freeBytes === null) continue
      if (!drive || totalBytes > drive.totalBytes) drive = { freeBytes, totalBytes }
    }
    if (!drive) continue
    const perDayBytes = perDayByServer[server.serverId] ?? 0
    const room: Room = { serverId: server.serverId, ...drive, perDayBytes, days: daysOfRoom(drive.freeBytes, perDayBytes) }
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
