/**
 * `initialDiscoveryDate` — when a piece of content first entered THIS library.
 *
 * It exists because nothing else answers that question. `mediaLastModified` is
 * the video file's mtime, and it lies in both directions: a quality upgrade
 * (Radarr/Sonarr replacing the file, Tdarr re-encoding it) bumps it on content
 * that has been here for months, while a download that preserves its original
 * mtime arrives already "years old". A prod audit of the top 100 movies by
 * mtime found only 25 within a day of their real add date. "Recently Added"
 * therefore ranks on this field, with mtime as the tiebreak only.
 *
 * One rule, shared by every entity type, so movies and TV cannot drift apart:
 *
 *  1. SEEDED ONCE. A new document is dated `now`. An existing document that
 *     predates the field is healed from its `createdAt`.
 *  2. NEVER LATER. A replaced file, a re-synced title, an admin edit — none of
 *     them are an arrival, and none of them move the date forward. Rule 4 is
 *     the one exception.
 *  3. EARLIER WINS. A backend-published `mediaIdentity.firstSeen` that
 *     PREDATES what we hold replaces it. That date lives in the identity
 *     sidecar on the media volume, so it survives the one thing this database
 *     cannot: a document being deleted and re-created (the orphan add/delete
 *     cycle, a rebuild). Earlier-wins, not replace, because sidecars written
 *     at the identity rollout carry the rollout date for titles that were
 *     already here.
 *  4. AN ARRIVAL IS LATER (movies; `arrivalDate`). A title whose document
 *     holds NO video has not arrived yet, whatever date its folder carries: a
 *     folder kept as a placeholder, or one whose only file was deleted the day
 *     it came. The pass that gives such a title its video takes that server's
 *     `firstSeen`, later than the date held, on two conditions that are both
 *     required:
 *
 *      - the backend says it MOVED its date: the payload carries
 *        `mediaIdentity.replacedFirstSeen`, the date its `firstSeen` replaced
 *        when the video arrived. The backend does that only for a video that
 *        arrives after its grace period and is not the file that went. A
 *        later `firstSeen` alone proves nothing: for every title that was here
 *        before the sidecars were written, the backend's unmoved date (the
 *        rollout's) is already later than ours, and an upgrade caught with the
 *        folder empty would re-date each of them. Nor does a backend that lost
 *        its sidecars carry it;
 *      - the document holds no video before this pass. A title that has one
 *        was never away, whatever a single server's folder went through.
 *
 *     Episodes have no rule 4. An episode without a video is not published
 *     and post-sync cleanup removes its document, so one that comes back is a
 *     new document, seeded now and then dated by rule 3 with the backend's
 *     (moved) date. When cleanup did not remove it during the gap (a server
 *     was not answering, or the cleanup's own guards held it back), the
 *     surviving document keeps its date: nothing moves without the evidence.
 */

// `initialDiscoveryServer` values that are not server ids: 'backfill' and 'manual'.

/**
 * A `firstSeen` further ahead than this is a broken clock on the file server,
 * not an arrival date. It is ignored rather than clamped: a guessed date is
 * worse than none, and the seeded value still stands.
 */
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000

export interface DiscoveryFields {
  createdAt?: Date
  initialDiscoveryDate?: Date
  initialDiscoveryServer?: string
}

function toValidDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(value as string | number)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * Read the backend's first-seen date out of a payload's `mediaIdentity`.
 *
 * Returns null for a payload that does not carry one (an older backend, or a
 * folder whose sidecar could not be written — the backend publishes null there
 * rather than a per-scan timestamp). Null means "no claim", never "now".
 */
export function resolveFirstSeen(mediaIdentity: unknown, now: Date = new Date()): Date | null {
  const raw = (mediaIdentity as { firstSeen?: unknown } | null | undefined)?.firstSeen
  if (typeof raw !== 'string') return null
  const date = toValidDate(raw)
  if (!date) return null
  if (date.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) return null
  return date
}

/**
 * Rules 1 and 2. Mutates `entity`; returns the names of the fields it set so
 * the caller can log a heal. An entity that already carries a date is left
 * exactly as it is.
 */
export function seedDiscovery<T extends DiscoveryFields>(
  entity: T,
  existing: T | null,
  serverId: string,
  now: Date
): string[] {
  if (toValidDate(entity.initialDiscoveryDate)) {
    if (entity.initialDiscoveryServer) return []
    entity.initialDiscoveryServer = serverId
    return ['initialDiscoveryServer']
  }

  // New document: it arrived now. Existing document that predates the field:
  // its creation is the best record we have of when it arrived.
  entity.initialDiscoveryDate = (existing ? toValidDate(existing.createdAt) : null) ?? now
  entity.initialDiscoveryServer = serverId
  return ['initialDiscoveryDate', 'initialDiscoveryServer']
}

/**
 * Rule 3 as a pure decision: the date to write, or null when `incoming` makes
 * no claim or does not predate `current`.
 */
export function pickEarlierDiscovery(current: unknown, incoming: Date | null): Date | null {
  if (!incoming) return null
  const held = toValidDate(current)
  if (held && held.getTime() <= incoming.getTime()) return null
  return incoming
}

/**
 * Rule 3 with several file servers. Each server that has the content is heard
 * in turn, and the result must not depend on the order:
 *
 *  - an EARLIER date is adopted, with the server that holds it ('date');
 *  - the SAME date from a server that outranks the one on record moves only
 *    the server ('server'), so two servers holding the same date always end
 *    on the higher-priority one rather than on whichever synced first.
 *
 * Returns null when `incoming` makes no claim or changes nothing.
 *
 * @param outranksHeld whether the syncing server outranks the server on record
 */
export function claimDiscovery(
  current: unknown,
  heldServer: string | undefined,
  incoming: Date | null,
  serverId: string,
  outranksHeld: (heldServerId: string) => boolean
): 'date' | 'server' | null {
  if (!incoming) return null
  const held = toValidDate(current)
  if (!held || held.getTime() > incoming.getTime()) return 'date'
  if (held.getTime() === incoming.getTime() && heldServer && heldServer !== serverId && outranksHeld(heldServer)) {
    return 'server'
  }
  return null
}

/**
 * Read the date the backend's `firstSeen` replaced out of a payload's
 * `mediaIdentity`: the backend's own statement that it moved its date because
 * a video arrived. Null when the payload does not carry one, which is every
 * title whose date the backend never moved.
 */
export function resolveReplacedFirstSeen(mediaIdentity: unknown): Date | null {
  const raw = (mediaIdentity as { replacedFirstSeen?: unknown } | null | undefined)?.replacedFirstSeen
  return typeof raw === 'string' ? toValidDate(raw) : null
}

/**
 * Rule 4 as a pure decision: the date a movie ARRIVES with when its
 * `firstSeen`, later than the date held, is the title arriving; null when it
 * is not, and rules 2 and 3 apply (`claimDiscovery`).
 *
 * It is an arrival only when the backend says it moved its date (`replaced`,
 * earlier than `incoming`), and only in the pass that gives a title with no
 * video its video: the stored document holds none, and this pass writes one.
 * The date is decided once, in that same write. Any other server that has the
 * video is heard again after it (a pass that changes the document drops the
 * other servers' gates, core/syncGate), and rule 3 weighs its date against
 * the result, so the title ends on the earliest date a server with the video
 * holds whichever server was synced first.
 *
 * The backend publishes `replaced` only until its folder is next found
 * without a video, so with one server the statement describes the gap this
 * pass ends, never an older one. With several it describes that SERVER's last
 * gap, which is not always the document's: a server whose arrival was not
 * taken because another server held the video at the time still says so, and
 * if the document later loses its video in a run that server does not answer,
 * its next pass moves the date to that older arrival. The date it moves to is
 * still a real arrival of a server that has the video.
 *
 * The date is `incoming`, or `now` when a backend whose clock runs ahead dated
 * the arrival after this pass: a title cannot have arrived later than the pass
 * that writes its video. (Rule 3 can never store a future date; without this
 * rule 4 could.)
 */
export function arrivalDate({
  current,
  incoming,
  replaced,
  titleHasVideo,
  bringsVideo,
  now = new Date(),
}: {
  /** The date the document holds. */
  current: unknown
  /** This server's first-seen date (`resolveFirstSeen`). */
  incoming: Date | null
  /** The date the backend says `incoming` replaced (`resolveReplacedFirstSeen`). */
  replaced: Date | null
  /** Whether the stored document holds a video, before this pass writes anything. */
  titleHasVideo: boolean
  /** Whether this pass leaves the document with a video it writes. */
  bringsVideo: boolean
  now?: Date
}): Date | null {
  if (!incoming || !replaced || titleHasVideo || !bringsVideo) return null
  if (replaced.getTime() >= incoming.getTime()) return null
  const held = toValidDate(current)
  const arrived = incoming.getTime() > now.getTime() ? now : incoming
  return held && arrived.getTime() > held.getTime() ? arrived : null
}

/**
 * Rule 3 applied to an entity that is built by mutation (the TV services).
 * Returns whether the date or its server moved.
 */
export function applyFirstSeen<T extends DiscoveryFields>(
  entity: T,
  mediaIdentity: unknown,
  serverId: string,
  now: Date = new Date(),
  outranksHeld: (heldServerId: string) => boolean = () => false
): boolean {
  const incoming = resolveFirstSeen(mediaIdentity, now)
  const claim = claimDiscovery(entity.initialDiscoveryDate, entity.initialDiscoveryServer, incoming, serverId, outranksHeld)
  if (!claim) return false
  if (claim === 'date') entity.initialDiscoveryDate = incoming!
  entity.initialDiscoveryServer = serverId
  return true
}
