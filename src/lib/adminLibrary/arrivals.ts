// src/lib/adminLibrary/arrivals.ts
// How much room there is and how fast new media uses it.
import 'server-only'
import clientPromise from '@src/lib/mongodb'
import { getProcessedSystemStatus } from '@src/utils/getProcessedSystemStatus'
import { findRoom, type Room } from './room'

const DAY_MS = 24 * 60 * 60 * 1000
const PACE_DAYS = 7

/**
 * New media a day on each server, over the last week, from the files' own
 * dates. A replaced file counts in full: its new copy took that room, and what
 * the old one gave back is not recorded.
 */
async function newMediaPerDay(now: number): Promise<Record<string, number>> {
  const db = (await clientPromise).db('Media')
  const since = new Date(now - PACE_DAYS * DAY_MS)
  const arrived = await Promise.all(
    ['FlatMovies', 'FlatEpisodes'].map((name) =>
      db
        .collection(name)
        .aggregate<{ _id: string | null; bytes: number }>([
          { $match: { mediaLastModified: { $gte: since } } },
          { $group: { _id: '$videoSource', bytes: { $sum: '$size' } } },
        ])
        .toArray()
    )
  )
  const perDay: Record<string, number> = {}
  for (const { _id, bytes } of arrived.flat()) {
    if (_id) perDay[_id] = (perDay[_id] ?? 0) + bytes / PACE_DAYS
  }
  return perDay
}

/** The room on the media drive that fills first; null when no file server reports a drive. */
export async function getRoom(now = Date.now()): Promise<Room | null> {
  const [status, perDay] = await Promise.all([getProcessedSystemStatus(), newMediaPerDay(now)])
  return findRoom(status?.servers, perDay)
}
