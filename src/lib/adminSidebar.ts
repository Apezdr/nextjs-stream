// src/lib/adminSidebar.ts
// What the admin sidebar shows besides its links: who is watching now, and the
// counts on the menu entries that wait for an admin.
import 'server-only'
import clientPromise from '@src/lib/mongodb'
import { userQueries } from '@src/lib/userQueries'
import { countOpenDeletionRequests } from '@src/utils/accountDeletion'
import { lookupTitles } from '@src/utils/admin/titlesByVideoId'
import { findLiveSessions } from '@src/utils/playbackPresence/live'
import { createLogger } from '@src/lib/logger'
import { getRoom } from './adminLibrary/arrivals'
import { isRoomLow } from './adminLibrary/room'

const log = createLogger('Admin.Sidebar')

export interface Watching {
  userId: string
  name: string
  /** "Heat", or "Dark S1 E4". */
  title: string
  paused: boolean
}

export interface SidebarData {
  /** One entry per person, whatever they have open. */
  watching: Watching[]
  usersToApprove: number
  deletionRequests: number
  /** Days until the media drive is full, only when that is soon. */
  daysOfRoom: number | null
}

function titleOf(doc: any): string {
  if (!doc) return 'A title not in the library'
  if (doc.kind !== 'episode') return doc.title ?? doc.originalTitle
  return `${doc.showTitle ?? doc.originalTitle} S${doc.seasonNumber} E${doc.episodeNumber}`
}

async function whoIsWatching(): Promise<Watching[]> {
  // Ranked, so the first session of each person is the one to show
  const sessionByUser = new Map<string, any>()
  for (const session of await findLiveSessions()) {
    if (!sessionByUser.has(session.userId)) sessionByUser.set(session.userId, session)
  }
  if (sessionByUser.size === 0) return []

  const sessions = [...sessionByUser.values()]
  const db = (await clientPromise).db('Media')
  const [titles, users] = await Promise.all([
    lookupTitles(db, sessions.map((session) => session.normalizedVideoId).filter(Boolean)),
    userQueries.find({ _id: { $in: [...sessionByUser.keys()].map(userQueries.toUserId) } }, { name: 1, email: 1 }),
  ])
  const names = new Map(users.map((user: any) => [String(user._id), user.name || user.email]))
  return sessions.map((session) => ({
    userId: session.userId,
    name: names.get(session.userId) ?? 'Unknown user',
    title: titleOf(titles.get(session.normalizedVideoId)),
    paused: session.state === 'paused',
  }))
}

/** One part of the sidebar. A part that fails is left out: the menu it sits in must still work. */
async function part<T>(name: string, load: Promise<T>, fallback: T): Promise<T> {
  try {
    return await load
  } catch (err) {
    log.error({ err, part: name }, 'Part of the admin sidebar failed to load')
    return fallback
  }
}

export async function getSidebarData(): Promise<SidebarData> {
  const [watching, usersToApprove, deletionRequests, room] = await Promise.all([
    part('watching', whoIsWatching(), []),
    part('usersToApprove', userQueries.count({ approved: false }), 0),
    part('deletionRequests', countOpenDeletionRequests(), 0),
    part('room', getRoom(), null),
  ])
  return { watching, usersToApprove, deletionRequests, daysOfRoom: isRoomLow(room) ? room.days : null }
}
