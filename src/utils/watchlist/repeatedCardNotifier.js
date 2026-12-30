import 'server-only'

import { ObjectId } from 'mongodb'
import { after } from 'next/server'
import clientPromise from '@src/lib/mongodb'
import { createLogger } from '@src/lib/logger'
import { userQueries } from '@src/lib/userQueries'
import { adminUserEmails } from '@src/utils/config'
import { NotificationManager } from '@src/utils/notifications/NotificationManager.js'
import { getAdminUserIds } from '@src/utils/notifications/notificationDatabase'
import {
  NOTIFICATION_TYPES,
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_CATEGORIES,
} from '@src/utils/notifications/NotificationTypes'

/**
 * An admin notification (the bell) for a playlist that holds two items which
 * became one card. It should never be sent: the lists show a title once however
 * many of its ids they hold (combinedShows.js, getUserWatchlist), so a repeat
 * means a way for two items to be one title that they don't know, which is a
 * fault to fix here and not on the list. getMinimalCardDataForPlaylist leaves
 * the second card out, so nobody sees anything wrong, and without this only the
 * server's log would say so.
 *
 * The library can change between the reads one answer is made of, and the next
 * answer is right. So a repeat counts once a read at least CONFIRM_AFTER_MS
 * after the first still finds it.
 *
 * The apps read a list every few seconds while it is open: a playlist gets at
 * most one notice a day, and a new one replaces an unread one (groupKey).
 *
 * What was seen and told lives in this process, on globalThis so every route
 * bundle shares it. A restart forgets it, at the cost of one more notice.
 */

const CONFIRM_AFTER_MS = 60 * 1000
const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000
// A first sighting this old says nothing about a repeat seen today
const FORGET_AFTER_MS = 7 * 24 * 60 * 60 * 1000

const log = createLogger('Watchlist.RepeatedCardNotifier')

const STATE_KEY = Symbol.for('nextjs-stream.watchlist.repeatedCards')
const state = () => (globalThis[STATE_KEY] ??= { firstSeen: new Map(), toldAt: new Map() })

// The same two items, whichever of them the read's order put first
const pairKey = ({ shownItemId, leftOutItemId }) => [shownItemId, leftOutItemId].sort().join('+')

/** The repeats an earlier read already found, long enough ago. Records the others. */
function confirmed(repeats, now) {
  const { firstSeen } = state()
  for (const [key, at] of firstSeen) if (now - at > FORGET_AFTER_MS) firstSeen.delete(key)
  return repeats.filter((repeat) => {
    const key = pairKey(repeat)
    if (!firstSeen.has(key)) firstSeen.set(key, now)
    return now - firstSeen.get(key) >= CONFIRM_AFTER_MS
  })
}

async function notifyAdmins(playlistId, repeats) {
  const adminIds = await getAdminUserIds(adminUserEmails)
  if (adminIds.length === 0) {
    log.warn({ playlistId }, 'No admin users to notify of a repeated card')
    return
  }

  const client = await clientPromise
  const playlist = await client
    .db('Media')
    .collection('Playlists')
    .findOne({ _id: new ObjectId(playlistId) }, { projection: { name: 1, ownerId: 1 } })
  const owner = playlist?.ownerId ? await userQueries.findById(playlist.ownerId, { name: 1 }) : null

  const titles = [...new Set(repeats.map(({ title }) => title))]
  const others = titles.length - 1
  const what = `“${titles[0]}”${others > 0 ? ` and ${others} more` : ''}`
  // Most lists are called "My Watchlist": the owner's name tells them apart
  const where = `“${playlist?.name ?? 'a deleted list'}”${owner?.name ? ` (${owner.name})` : ''}`

  await NotificationManager.createCustom(
    adminIds,
    {
      type: NOTIFICATION_TYPES.APP_ERROR,
      // Short: the bell shows about 18 characters of the title and 60 of the message
      title: 'Watchlist bug',
      message: `${what} on ${where}. The list still works. Nothing to change on it: this needs a fix in the app.`,
      data: {
        actionUrl: `/watchlist?playlist=${playlistId}`,
        playlistId,
        watchlistItemIds: [...new Set(repeats.flatMap(({ shownItemId, leftOutItemId }) => [shownItemId, leftOutItemId]))],
      },
      priority: NOTIFICATION_PRIORITIES.MEDIUM,
      category: NOTIFICATION_CATEGORIES.ADMIN,
      groupKey: `repeated_card_${playlistId}`,
    },
    true
  )
}

/**
 * Takes note of the repeats a read of a playlist found, and tells the admins,
 * once the response is sent, when they are there to stay. Never throws: the
 * read must not fail because this did.
 * @param {string} playlistId
 * @param {Array<{ title: string, shownItemId: string, leftOutItemId: string }>} repeats
 */
export function reportRepeatedCards(playlistId, repeats) {
  const now = Date.now()
  const { toldAt } = state()
  const lasting = confirmed(repeats, now)
  if (lasting.length === 0 || now - (toldAt.get(playlistId) ?? -Infinity) < NOTICE_EVERY_MS) return
  toldAt.set(playlistId, now)

  const notify = () =>
    notifyAdmins(playlistId, lasting).catch((error) => {
      // Not told after all: the next read tries again
      toldAt.delete(playlistId)
      log.error({ err: error, playlistId }, 'Could not notify admins of a repeated card')
    })
  try {
    after(notify)
  } catch {
    // Outside a request there is no response to wait for
    notify()
  }
}
