/**
 * Watch History Database Operations
 * 
 * Centralized MongoDB operations for WatchHistory collection.
 * Handles all CRUD operations for user playback tracking.
 */

import clientPromise from '@src/lib/mongodb'
import { ObjectId } from 'mongodb'
import { generateNormalizedVideoId } from '@src/utils/flatDatabaseUtils'
import { resolveMediaIdForNid } from '@src/utils/watchHistory/mediaIdResolver'
import { createLogger } from '@src/lib/logger'

const log = createLogger('WatchHistory.Database')

/**
 * Positions below this never overwrite a resume point that is already worth
 * keeping.
 *
 * A player reports where it currently is, and every player passes through
 * ~0 on its way to somewhere: on mount before the saved position is seeked,
 * after a source swap, when a Cast provider forces the element back to zero
 * on disconnect. A heartbeat that lands in that window is not a viewing
 * position — it is the player booting — and a blind write turns a two-hour
 * resume point into "1.7 seconds", unrecoverably.
 *
 * The web player has refused to send these since the Cast-disconnect bug
 * (MIN_PERSISTED_POSITION_S in WithPlaybackTracker), but a client-side rule
 * only protects the client that implements it: the RN apps guard on
 * `currentTime > 0`, which lets 0.5s through, and their heartbeat is on a
 * 30-second interval — so an organic write under two seconds essentially
 * cannot happen, while a spurious one destroys the row. Production carried
 * seven such rows on TV devices (0.55s, 0.74s, 0.86s, 1.16s, 1.50s, 1.71s,
 * 1.87s) against ~490 rows from those devices.
 *
 * So the floor lives here, at the write chokepoint every client shares.
 *
 * The cost is one edge: a viewer who deliberately restarts a title and stops
 * again inside the first two seconds keeps their old position until the next
 * heartbeat carries a real one. That is the same trade the web client has
 * been making, and it is the right way round — the alternative loses the
 * position outright.
 */
export const MIN_PERSISTED_POSITION_S = 2

/**
 * No row is born under this many seconds of media time.
 *
 * Opening the wrong title and backing out at once used to put it in Continue
 * Watching on every device. Players start the moment they are ready, before
 * the first frame is on screen, so by the time a viewer presses Back the title
 * is 2 to 5 s in — and the exit flush (`final`) carried that position here,
 * past the resume floor, which only ever protects a row that already exists.
 *
 * So under the threshold a write may update a row but never insert one. It is
 * a rule about creating, not about positions: a viewer who seeks a long-held
 * row back to the opening, or resumes a 9 s row at 7 s (the clients' 2 s
 * resume cushion), still writes. A held write answers exactly as an applied
 * one does; there is nothing for a client to handle.
 *
 * The TV and mobile apps hold their own writes under the same value
 * (WATCH_START_THRESHOLD_S in their src/utils/watchStart.ts). This copy is the
 * one every client meets, including the web player and app builds from before
 * that gate.
 */
export const WATCH_START_THRESHOLD_S = 8

/**
 * Whether a duplicate-key error came from the partial unique index on
 * {userId, mediaId} ('mid:…' rows only).
 */
function isMediaIdUniqueViolation(error) {
  return (
    error?.code === 11000 &&
    (error?.keyPattern?.mediaId !== undefined ||
      String(error?.message || '').includes('userId_mediaId_unique'))
  )
}

/**
 * Quality-swap merge. The catalog re-keyed a title (same folder, new file →
 * new nid, same durable mediaId) and this write tried to INSERT a second row
 * for that identity. Move the existing row to the new nid and apply the write
 * to it, instead of deleting it and inserting fresh: lastUpdated ordering and
 * device history survive, and the resume floor still applies — a position
 * under 2 s (a player booting on the new file) never replaces the old
 * resume point. Pre-backfill duplicates (several rows, one identity) collapse
 * to the newest. A stated position (`stated`, a `mark` write) is no player
 * booting, so the floor does not hold it back here either.
 *
 * @returns {Promise<Object|null>} the update result, or null when no sibling existed
 */
async function rekeySiblingAndApply(collection, { userIdObj, mediaId, normalizedVideoId, update, stated = false }) {
  const siblings = await collection
    .find({ userId: userIdObj, mediaId, normalizedVideoId: { $ne: normalizedVideoId } })
    .sort({ lastUpdated: -1 })
    .toArray()
  if (siblings.length === 0) return null

  const [keep, ...rest] = siblings
  if (rest.length > 0) {
    await collection.deleteMany({ _id: { $in: rest.map((r) => r._id) } })
  }

  const $set = { ...(update.$set || {}), normalizedVideoId }
  if (
    !stated &&
    Number.isFinite($set.playbackTime) &&
    $set.playbackTime < MIN_PERSISTED_POSITION_S &&
    (keep.playbackTime ?? 0) >= MIN_PERSISTED_POSITION_S
  ) {
    delete $set.playbackTime
  }
  return collection.updateOne({ _id: keep._id }, { ...update, $set })
}

/**
 * Upsert a single playback entry for a user
 * Atomic operation: updates existing or creates new
 * 
 * @param {Object} options
 * @param {string|ObjectId} options.userId - User ID
 * @param {string} options.videoId - Video URL
 * @param {number} options.playbackTime - Current playback position
 * @param {Object} options.metadata - Media metadata (type, id, season, episode, etc)
 * @param {Object} options.deviceInfo - Device information from User-Agent
 * @param {string} [options.ipAddress] - Server-observed client IP (proxy-aware)
 * @param {string} [options.localIp] - Optional device-reported local/LAN IP
 * @param {boolean} [options.stated] - The viewer stated this position (a
 *   `mark` write, see writeKinds.js); no player reported it. The resume floor
 *   and the start threshold guard against a player starting up, so neither
 *   applies: the write creates a row at any position and replaces a stored one
 * @returns {Promise<Object>} the update result, plus `outcome`: 'created' |
 *   'updated' | 'held' (under WATCH_START_THRESHOLD_S with no row to update),
 *   and `savedAt`: the `lastUpdated` this write gave the row (the server's
 *   clock), or null when it was held and there is no row
 */
export async function upsertPlayback({
  userId,
  videoId,
  playbackTime,
  metadata = {},
  deviceInfo = null,
  ipAddress = null,
  localIp = null,
  isPaused = false,
  stated = false
}) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId
    const normalizedVideoId = generateNormalizedVideoId(videoId)

    // P5 identity cutover: stamp the durable content identity, resolved
    // server-side from the played URL's hash (cached; fail-open). The upsert
    // KEY stays {userId, normalizedVideoId} — mediaId is additive.
    const resolved = await resolveMediaIdForNid(normalizedVideoId)

    // The row's `mediaId` field is DURABLE-IDENTITY-ONLY ('mid:…') from the
    // cutover on. extractPlaybackMetadata still emits a legacy `mediaId`
    // (client-sent churning hex _id, or null) — it must NEVER reach $set:
    // when resolution misses a beat, spreading it would clobber a
    // previously backfilled durable id and flip-flop the row's identity.
    // TV hydration fallbacks use the separate showId/season/episode fields.
    //
    // Nulls never reach $set either. A heartbeat that omits showId/season/
    // episode (the contract marks them optional) means "unchanged", and an
    // explicit null in $set would erase the grouping the Continue Watching
    // rail and the sessions view read off the row.
    const { mediaId: _legacyClientMediaId, ...rawMetadata } = metadata || {}
    const safeMetadata = Object.fromEntries(
      Object.entries(rawMetadata).filter(([, v]) => v !== null && v !== undefined)
    )

    const updateDoc = {
      $set: {
        videoId,
        playbackTime,
        isPaused: isPaused === true,
        lastUpdated: new Date(),
        ...safeMetadata,
        ...(resolved?.mediaId && { mediaId: resolved.mediaId }),
        ...(deviceInfo && { deviceInfo }),
        ...(ipAddress && { ipAddress }),
        ...(localIp && { localIp }),
        // Who wrote this row last. Every caller of this function is a player
        // reporting its OWN position — web player, RN TV app — so they are all
        // 'client'. It exists to be told apart from writers that report a
        // position they are not currently rendering (the Cast receiver), which
        // need to know whether a live client owns the row before moving it.
        // Last in the object deliberately: metadata must not override it.
        lastWriter: 'client'
      }
    }
    const filter = { userId: userIdObj, normalizedVideoId }

    // Apply the resume floor (see MIN_PERSISTED_POSITION_S). Only the position
    // is withheld — liveness, pause state and device still update, so the row
    // stays correct about the session that is running; it just does not forget
    // where the viewer was.
    //
    // Read-then-write is safe here because the branch only ever REMOVES a
    // field from the write: two racing sub-threshold beats both keep the
    // stored position, and a real position landing in between is not
    // overwritten by either.
    //
    // A stated position (`stated`) is no player starting up: it is written.
    let update = updateDoc
    if (!stated && playbackTime < MIN_PERSISTED_POSITION_S) {
      const existing = await collection.findOne(filter, { projection: { playbackTime: 1 } })
      if (existing && (existing.playbackTime ?? 0) >= MIN_PERSISTED_POSITION_S) {
        const { playbackTime: _startingUp, ...keepPosition } = updateDoc.$set
        update = { $set: keepPosition }
        log.debug(
          {
            userId: userIdObj.toString(),
            normalizedVideoId,
            reported: playbackTime,
            kept: existing.playbackTime,
          },
          'Sub-threshold position ignored; stored resume point kept'
        )
      }
    }

    let result
    let outcome
    if (!stated && playbackTime < WATCH_START_THRESHOLD_S) {
      // Apply the start threshold (see WATCH_START_THRESHOLD_S): update only.
      // upsert: false is the whole rule, and it holds under races — a row
      // created a moment ago is updated, a missing one is never inserted. A
      // quality swap's sibling (same mediaId, old nid) is a row that exists,
      // so it is moved and updated just as the insert path below would.
      result = await collection.updateOne(filter, update, { upsert: false })
      if (result.matchedCount === 0 && resolved?.mediaId) {
        result =
          (await rekeySiblingAndApply(collection, {
            userIdObj,
            mediaId: resolved.mediaId,
            normalizedVideoId,
            update,
          })) ?? result
      }
      outcome = result.matchedCount > 0 ? 'updated' : 'held'
    } else {
      try {
        result = await collection.updateOne(filter, update, { upsert: true })
      } catch (error) {
        // Once the partial unique index {userId, mediaId} exists, a quality
        // swap (same folder, new file → new nid, same mediaId) makes this
        // upsert INSERT a second row for the same identity and violate it.
        // Merge policy: move the existing row to the new nid and apply this
        // write to it (see rekeySiblingAndApply); retry the plain upsert only
        // if no sibling was found after all.
        if (isMediaIdUniqueViolation(error) && resolved?.mediaId) {
          result =
            (await rekeySiblingAndApply(collection, {
              userIdObj,
              mediaId: resolved.mediaId,
              normalizedVideoId,
              update,
              stated,
            })) ?? (await collection.updateOne(filter, update, { upsert: true }))
        } else {
          throw error
        }
      }
      outcome = result.upsertedCount > 0 ? 'created' : 'updated'
    }

    log.debug(
      {
        userId: userIdObj.toString(),
        normalizedVideoId,
        matched: result.matchedCount,
        upserted: result.upsertedCount,
        outcome,
      },
      'Playback upserted'
    )

    // Every path that wrote (the plain update, the upsert, the quality-swap
    // move) set the same lastUpdated: the row's, and so the write's own time
    const savedAt = outcome === 'held' ? null : updateDoc.$set.lastUpdated

    return { ...result, outcome, savedAt }
  } catch (error) {
    log.error({ error, userId, videoId }, 'Failed to upsert playback')
    throw error
  }
}

/**
 * How long a row must sit untouched before a Cast receiver may move it
 * backwards. Below this, assume a live client owns the position.
 */
const CAST_STALE_GUARD_MS = 60 * 1000

/**
 * Upsert a playback position reported by a Cast receiver.
 *
 * Separate from upsertPlayback because the two writers are not equivalent. A
 * player reports a position it is rendering, so its word is current by
 * definition. The receiver reports a position for a screen the user may have
 * walked away from, and its report can land after a local one — the web player
 * writes every second, the receiver every fifteen. A blind $set would let a
 * late cast report drag a row back over a resume the user just performed.
 *
 * So the write is guarded, and applies only when one of three things holds:
 *
 *   1. the row already belongs to the cast writer — the TV owns this title,
 *      including when the user rewinds with the remote, which is legitimately
 *      backwards;
 *   2. the position moves forward — always safe, and this is what lets the
 *      first report after a handoff take ownership of a row a client wrote a
 *      second ago;
 *   3. nobody has touched the row for a minute — no live client to contradict.
 *
 * Otherwise the report is dropped and `false` comes back. That is a normal
 * outcome, not an error: the receiver never retries, so the next tick carries a
 * freshly read position rather than a stale one. A report under
 * WATCH_START_THRESHOLD_S for a title with no row is dropped the same way.
 *
 * @param {Object} options
 * @param {ObjectId} options.userId
 * @param {string} options.videoId - content URL exactly as the receiver loaded it
 * @param {string} options.normalizedVideoId - from the token's signed claims
 * @param {number} options.playbackTime
 * @param {boolean} [options.isPaused]
 * @param {Object} [options.metadata] - from signed claims only, never from the body
 * @param {Object} [options.deviceInfo]
 * @param {string} [options.ipAddress]
 * @param {string} [options.castSessionId]
 * @returns {Promise<boolean>} whether the write was applied
 */
export async function upsertPlaybackFromCast({
  userId,
  videoId,
  normalizedVideoId,
  playbackTime,
  isPaused = false,
  metadata = {},
  deviceInfo = null,
  ipAddress = null,
  castSessionId = null,
}) {
  const client = await clientPromise
  const db = client.db('Media')
  const collection = db.collection('WatchHistory')

  const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId
  const resolved = await resolveMediaIdForNid(normalizedVideoId)

  // Same rule as upsertPlayback: only a resolved durable identity may be
  // written, never a client-supplied one.
  const { mediaId: _legacyClientMediaId, ...safeMetadata } = metadata

  const $set = {
    videoId,
    playbackTime,
    isPaused: isPaused === true,
    lastUpdated: new Date(),
    ...safeMetadata,
    ...(resolved?.mediaId && { mediaId: resolved.mediaId }),
    ...(deviceInfo && { deviceInfo }),
    ...(ipAddress && { ipAddress }),
    ...(castSessionId && { castSessionId }),
    lastWriter: 'cast',
  }

  const identity = { userId: userIdObj, normalizedVideoId }
  const guard = {
    ...identity,
    $or: [
      { lastWriter: 'cast' },
      { playbackTime: { $lte: playbackTime } },
      { lastUpdated: { $lt: new Date(Date.now() - CAST_STALE_GUARD_MS) } },
    ],
  }

  const guarded = await collection.updateOne(guard, { $set }, { upsert: false })
  if (guarded.matchedCount > 0) {
    log.debug(
      { userId: userIdObj.toString(), normalizedVideoId, playbackTime },
      'Cast playback applied'
    )
    return true
  }

  // No match means one of two things, and they need opposite responses: either
  // the guard rejected a stale report, or there is simply no row yet. Only the
  // second may insert — an upsert here would resurrect a row the guard just
  // refused, which is the exact bug the guard exists to prevent.
  const exists = await collection.countDocuments(identity, { limit: 1 })
  if (exists) {
    log.debug(
      { userId: userIdObj.toString(), normalizedVideoId, playbackTime },
      'Cast playback rejected as stale'
    )
    return false
  }

  // The start threshold holds here too (see WATCH_START_THRESHOLD_S): a cast
  // stopped as soon as it began must not put the title in Continue Watching.
  // Only a quality swap's sibling, a row that already exists, takes it.
  if (playbackTime < WATCH_START_THRESHOLD_S) {
    const merged = resolved?.mediaId
      ? await rekeySiblingAndApply(collection, {
          userIdObj,
          mediaId: resolved.mediaId,
          normalizedVideoId,
          update: { $set },
        })
      : null
    if (!merged) {
      // At info level, like the client writer's line (the updatePlayback
      // route's 'Updating playback status'): the two together are the count
      // of held writes
      log.info(
        { userId: userIdObj.toString(), normalizedVideoId, playbackTime, outcome: 'held' },
        'Cast playback held: under the start threshold with no row'
      )
    }
    return Boolean(merged)
  }

  try {
    await collection.updateOne(identity, { $set }, { upsert: true })
  } catch (error) {
    // Mirrors upsertPlayback: with the partial unique {userId, mediaId} index
    // in place, a quality swap makes this INSERT collide with the sibling row
    // held under the old nid. Move that row to the new nid and apply this
    // report to it.
    if (!isMediaIdUniqueViolation(error) || !resolved?.mediaId) throw error

    const merged = await rekeySiblingAndApply(collection, {
      userIdObj,
      mediaId: resolved.mediaId,
      normalizedVideoId,
      update: { $set },
    })
    if (!merged) await collection.updateOne(identity, { $set }, { upsert: true })
  }

  return true
}

/**
 * Get all playback entries for a user
 * 
 * @param {string|ObjectId} userId - User ID
 * @returns {Promise<Array>} Array of watch history documents
 */
export async function getPlaybackForUser(userId) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    const entries = await collection.find({ userId: userIdObj }).toArray()

    log.debug({ userId: userIdObj.toString(), count: entries.length }, 'Retrieved playback entries')

    return entries
  } catch (error) {
    log.error({ error, userId }, 'Failed to get playback for user')
    throw error
  }
}

/**
 * Get playback entry for a specific video
 * 
 * @param {string|ObjectId} userId - User ID
 * @param {string} videoId - Video URL
 * @returns {Promise<Object|null>} Playback document or null
 */
export async function getPlaybackForVideo(userId, videoId) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId
    const normalizedVideoId = generateNormalizedVideoId(videoId)

    const entry = await collection.findOne({ userId: userIdObj, normalizedVideoId })

    return entry
  } catch (error) {
    log.error({ error, userId, videoId }, 'Failed to get playback for video')
    throw error
  }
}

/**
 * Get recently watched media for a user
 * 
 * @param {Object} options
 * @param {string|ObjectId} options.userId - User ID
 * @param {number} options.limit - Max results
 * @param {number} options.skip - Documents to skip (pagination)
 * @returns {Promise<Array>} Recently watched entries sorted by lastUpdated
 */
export async function getRecentlyWatchedForUser({ userId, limit = 50, skip = 0 }) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    const entries = await collection
      .find({ userId: userIdObj })
      .sort({ lastUpdated: -1 })
      .skip(skip)
      .limit(limit)
      .toArray()

    log.debug({ userId: userIdObj.toString(), count: entries.length, skip, limit }, 'Retrieved recently watched')

    return entries
  } catch (error) {
    log.error({ error, userId, limit, skip }, 'Failed to get recently watched')
    throw error
  }
}

/**
 * Get all users who have watched a specific video
 * 
 * @param {string} videoId - Video URL
 * @returns {Promise<Array>} User IDs who have watched this video
 */
export async function getUsersWhoWatched(videoId) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const normalizedVideoId = generateNormalizedVideoId(videoId)

    const userIds = await collection.distinct('userId', { normalizedVideoId })

    log.debug({ normalizedVideoId, userCount: userIds.length }, 'Retrieved users who watched video')

    return userIds
  } catch (error) {
    log.error({ error, videoId }, 'Failed to get users who watched')
    throw error
  }
}

/**
 * Get count of unique users who have watched a video
 * 
 * @param {string} normalizedVideoId - Normalized video ID
 * @returns {Promise<number>} Count of unique viewers
 */
export async function getViewCount(normalizedVideoId) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const count = await collection.countDocuments({ normalizedVideoId })

    return count
  } catch (error) {
    log.error({ error, normalizedVideoId }, 'Failed to get view count')
    throw error
  }
}

/**
 * Delete all playback entries for a user (e.g., on account deletion)
 *
 * @param {string|ObjectId} userId - User ID
 * @param {Object} session - Optional MongoDB session for transactions
 * @returns {Promise<Object>} DeleteResult with deletedCount
 */
export async function deletePlaybackForUser(userId, session = null) {
  try {
    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId
    // Refused before the delete: a filter on a missing id matches the rows
    // that have no user, not the rows of nobody
    if (!(userIdObj instanceof ObjectId)) {
      throw new Error('deletePlaybackForUser needs a user id')
    }

    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const options = session ? { session } : {}
    const result = await collection.deleteMany({ userId: userIdObj }, options)

    log.info({ userId: userIdObj.toString(), deletedCount: result.deletedCount }, 'Deleted playback for user')

    return result
  } catch (error) {
    log.error({ error, userId }, 'Failed to delete playback for user')
    throw error
  }
}

/**
 * Bulk update validation status for multiple entries
 * Used by: validation processes that need to update many entries atomically
 *
 * @example
 * import { bulkUpdateValidationStatus } from '@src/utils/watchHistory/database'
 * await bulkUpdateValidationStatus([
 *   { userId: 'user1', normalizedVideoId: 'hash1', isValid: { $ne: false } },
 *   { userId: 'user2', normalizedVideoId: 'hash2', isValid: false }
 * ])
 *
 * @param {Array<Object>} updates - Array of update objects
 * @param {string|ObjectId} updates[].userId - User ID
 * @param {string} updates[].normalizedVideoId - Normalized video ID
 * @param {boolean} updates[].isValid - Whether the video is valid
 * @returns {Promise<Object>} BulkWriteResult
 */
export async function bulkUpdateValidationStatus(updates) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const bulkOps = updates.map(({ userId, normalizedVideoId, isValid }) => ({
      updateOne: {
        filter: {
          userId: typeof userId === 'string' ? new ObjectId(userId) : userId,
          normalizedVideoId
        },
        update: {
          $set: {
            isValid,
            lastScanned: new Date().toISOString()
          }
        }
      }
    }))

    const result = await collection.bulkWrite(bulkOps)

    log.info(
      {
        requestedUpdates: updates.length,
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount
      },
      'Bulk validation status updated'
    )

    return result
  } catch (error) {
    log.error({ error, updateCount: updates.length }, 'Failed to bulk update validation status')
    throw error
  }
}

/**
 * Clear validation status for a user's entries
 * Called when media validity needs re-checking
 *
 * @param {string|ObjectId} userId - User ID
 * @returns {Promise<Object>} UpdateResult
 */
export async function clearValidationForUser(userId) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    const result = await collection.updateMany(
      { userId: userIdObj },
      {
        $unset: { isValid: '', lastScanned: '' }
      }
    )

    log.debug({ userId: userIdObj.toString(), modifiedCount: result.modifiedCount }, 'Cleared validation status')

    return result
  } catch (error) {
    log.error({ error, userId }, 'Failed to clear validation')
    throw error
  }
}

/**
 * Update validation status for a specific playback entry
 * 
 * @param {Object} options
 * @param {string|ObjectId} options.userId - User ID
 * @param {string} options.normalizedVideoId - Normalized video ID
 * @param {boolean} options.isValid - Whether the video is valid
 * @returns {Promise<Object>} UpdateResult
 */
export async function updateValidationStatus({ userId, normalizedVideoId, isValid }) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    const result = await collection.updateOne(
      { userId: userIdObj, normalizedVideoId },
      {
        $set: {
          isValid,
          lastScanned: new Date().toISOString()
        }
      }
    )

    log.debug({ userId: userIdObj.toString(), normalizedVideoId, isValid }, 'Updated validation status')

    return result
  } catch (error) {
    log.error({ error, userId, normalizedVideoId, isValid }, 'Failed to update validation status')
    throw error
  }
}

/**
 * Bulk get watch history for multiple users (admin/analytics)
 *
 * @param {Array<string|ObjectId>} userIds - Array of user IDs
 * @returns {Promise<Map>} Map of userId -> array of watch history entries
 */
export async function getBulkPlaybackForUsers(userIds) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObjs = userIds.map(id => (typeof id === 'string' ? new ObjectId(id) : id))

    const entries = await collection.find({ userId: { $in: userIdObjs } }).toArray()

    // Group by userId
    const result = new Map()
    for (const entry of entries) {
      const userId = entry.userId.toString()
      if (!result.has(userId)) {
        result.set(userId, [])
      }
      result.get(userId).push(entry)
    }

    log.debug({ userCount: userIds.length, entriesCount: entries.length }, 'Retrieved bulk playback')

    return result
  } catch (error) {
    log.error({ error, userCount: userIds.length }, 'Failed to get bulk playback')
    throw error
  }
}

/**
 * Count watch history entries for a user with optional filter
 *
 * @example
 * // Count all entries
 * const total = await countPlaybackForUser(userId)
 *
 * @example
 * // Count only valid entries
 * const valid = await countPlaybackForUser(userId, { isValid: { $ne: false } })
 *
 * @param {string|ObjectId} userId - User ID
 * @param {Object} filter - Additional filter criteria (optional)
 * @returns {Promise<number>} Count of matching documents
 */
export async function countPlaybackForUser(userId, filter = {}) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    const count = await collection.countDocuments({ userId: userIdObj, ...filter })

    log.debug({ userId: userIdObj.toString(), filter, count }, 'Counted playback entries')

    return count
  } catch (error) {
    log.error({ error, userId, filter }, 'Failed to count playback for user')
    throw error
  }
}

/**
 * Get distinct user IDs from watch history (for notifications, analytics)
 *
 * @example
 * import { getAllWatchHistoryUserIds } from '@src/utils/watchHistory/database'
 * const userIds = await getAllWatchHistoryUserIds()
 *
 * @returns {Promise<Array<ObjectId>>} Array of unique user IDs
 */
export async function getAllWatchHistoryUserIds() {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIds = await collection.distinct('userId')

    log.debug({ userCount: userIds.length }, 'Retrieved distinct user IDs')

    return userIds
  } catch (error) {
    log.error({ error }, 'Failed to get all watch history user IDs')
    throw error
  }
}

/**
 * Check if user has any watch history (existence check)
 * Used by: flatRecentlyWatchedChecker.js, recommendation systems
 *
 * @example
 * import { hasWatchHistory } from '@src/utils/watchHistory/database'
 * if (await hasWatchHistory(userId)) {
 *   // Show personalized content
 * }
 *
 * @param {string|ObjectId} userId - User ID
 * @returns {Promise<boolean>} True if user has valid watch history
 */
export async function hasWatchHistory(userId) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    const entry = await collection.findOne(
      { userId: userIdObj, isValid: { $ne: false } },
      { projection: { _id: 1 } }
    )

    log.debug({ userId: userIdObj.toString(), hasHistory: !!entry }, 'Checked watch history existence')

    return !!entry
  } catch (error) {
    log.error({ error, userId }, 'Failed to check watch history')
    return false // Return false on error for graceful degradation
  }
}

/**
 * Find watch history with custom query options (for complex queries)
 *
 * @example
 * // Get recent valid entries with projection
 * import { findPlaybackForUser } from '@src/utils/watchHistory/database'
 * const entries = await findPlaybackForUser(userId, {
 *   filter: { isValid: { $ne: false } },
 *   sort: { lastUpdated: -1 },
 *   limit: 10,
 *   projection: { videoId: 1, playbackTime: 1, lastUpdated: 1 }
 * })
 *
 * @param {string|ObjectId} userId - User ID
 * @param {Object} options - Query options
 * @param {Object} options.filter - Additional filter criteria (e.g., { isValid: { $ne: false } })
 * @param {Object} options.projection - Fields to return
 * @param {Object} options.sort - Sort order (e.g., { lastUpdated: -1 })
 * @param {number} options.skip - Documents to skip (pagination)
 * @param {number} options.limit - Maximum documents to return
 * @returns {Promise<Array>} Array of watch history documents
 */
export async function findPlaybackForUser(userId, options = {}) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    const userIdObj = typeof userId === 'string' ? new ObjectId(userId) : userId

    // Build query with user ID and optional filters
    const query = { userId: userIdObj }
    if (options.filter) {
      Object.assign(query, options.filter)
    }

    // Build cursor with projection
    let cursor = collection.find(
      query,
      options.projection ? { projection: options.projection } : {}
    )

    // Apply query modifiers
    if (options.sort) cursor = cursor.sort(options.sort)
    if (options.skip) cursor = cursor.skip(options.skip)
    if (options.limit) cursor = cursor.limit(options.limit)

    const entries = await cursor.toArray()

    log.debug(
      {
        userId: userIdObj.toString(),
        options,
        count: entries.length
      },
      'Found playback entries with custom options'
    )

    return entries
  } catch (error) {
    log.error({ error, userId, options }, 'Failed to find playback for user')
    throw error
  }
}

/**
 * Get ALL playback entries across all users (for analytics, popularity scoring)
 * Use with caution - this queries the entire collection
 *
 * @example
 * // Get all videoIds for popularity analysis
 * import { getAllPlaybackEntries } from '@src/utils/watchHistory/database'
 * const entries = await getAllPlaybackEntries({ projection: { videoId: 1 } })
 *
 * @param {Object} options - Query options
 * @param {Object} [options.filter] - Filter criteria (e.g., { isValid: { $ne: false } })
 * @param {Object} [options.projection] - Fields to return
 * @param {Object} [options.sort] - Sort order
 * @param {number} [options.limit] - Maximum documents to return
 * @returns {Promise<Array>} Array of watch history documents
 */
export async function getAllPlaybackEntries(options = {}) {
  try {
    const client = await clientPromise
    const db = client.db('Media')
    const collection = db.collection('WatchHistory')

    // Build query with optional filters
    const query = options.filter || {}

    // Build cursor with projection
    let cursor = collection.find(
      query,
      options.projection ? { projection: options.projection } : {}
    )

    // Apply query modifiers
    if (options.sort) cursor = cursor.sort(options.sort)
    if (options.limit) cursor = cursor.limit(options.limit)

    const entries = await cursor.toArray()

    log.debug(
      {
        filter: options.filter,
        count: entries.length
      },
      'Retrieved all playback entries'
    )

    return entries
  } catch (error) {
    log.error({ error, options }, 'Failed to get all playback entries')
    throw error
  }
}
