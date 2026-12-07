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
 *     The new-content notices announce a movie again when it arrives
 *     (run/newContent), and for that the arrival is stamped on the document
 *     as `arrivedAt` (`arrivalOf`), whether or not the date moves. The stamp
 *     asks for more than the date does: the arrival must also be an hour or
 *     more later than the time the document is known to have been without a
 *     video (`withoutVideoSince`, `videoAbsence`), and not dated ahead of the
 *     pass.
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

/**
 * How much later than the document's own gap a movie's arrival must be dated
 * to be announced (`arrivalOf`). The two dates are read from two clocks: the
 * gap's from this sync, the arrival's from the file server. Without a margin,
 * a file server whose clock runs fast dates a file that landed BEFORE the gap
 * after it, and a video that only came back is announced as an arrival.
 *
 * The margin is counted from the document's stamp (`withoutVideoSince`), not
 * from the backend's own record of the gap. A real arrival is the backend's
 * grace period (24 hours by default) later than the gap the BACKEND saw
 * start, and the stamp is normally written a pass or two after that, so an
 * hour costs nothing. It costs a notice when the stamp is that much later
 * than the backend's gap and the file lands within the hour after it: the
 * first pass over a document from before the stamp existed, a sync that was
 * down for most of the gap, a title whose video another server supplied
 * until shortly before. And for a backend whose grace period is set under an
 * hour. Each of them is a notice not sent; the library-add date still moves.
 */
const ARRIVAL_CLOCK_MARGIN_MS = 60 * 60 * 1000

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
  now = new Date(),
  ...pass
}: ArrivalStatement & {
  /** The date the document holds. */
  current: unknown
  now?: Date
}): Date | null {
  const incoming = statedArrival(pass)
  if (!incoming) return null
  const held = toValidDate(current)
  const arrived = incoming.getTime() > now.getTime() ? now : incoming
  return held && arrived.getTime() > held.getTime() ? arrived : null
}

/** What a pass is told, and finds, about a movie that may be arriving (`arrivalDate`, `arrivalOf`). */
export interface ArrivalStatement {
  /** This server's first-seen date (`resolveFirstSeen`). */
  incoming: Date | null
  /** The date the backend says `incoming` replaced (`resolveReplacedFirstSeen`). */
  replaced: Date | null
  /** Whether the stored document holds a video, before this pass writes anything. */
  titleHasVideo: boolean
  /** Whether this pass leaves the document with a video it writes. */
  bringsVideo: boolean
}

/**
 * The two conditions of rule 4: the backend says it moved its date (`replaced`,
 * earlier than `incoming`), and this pass gives a document with no video its
 * video. The backend's date of the arrival, or null.
 */
function statedArrival({ incoming, replaced, titleHasVideo, bringsVideo }: ArrivalStatement): Date | null {
  if (!incoming || !replaced || titleHasVideo || !bringsVideo) return null
  return replaced.getTime() < incoming.getTime() ? incoming : null
}

/**
 * Whether this pass is a movie ARRIVING for the new-content notices, and when:
 * the date to stamp on the document as `arrivedAt`, or null. run/newContent
 * announces a movie again when its `arrivedAt` is later than the last time it
 * was announced.
 *
 * It is stored apart from the library-add date because that date does not say
 * how it came to be held, and can move again (rule 3). And it asks for more
 * than `arrivalDate` does, because a notice sent in error cannot be taken back:
 *
 *  - THE ARRIVAL IS LATER THAN THE DOCUMENT'S OWN GAP. The backend's statement
 *    describes that server's folder, and it stands for as long as the folder
 *    holds a video. A server whose file arrived while another server supplied
 *    the title's video still says so months later; when the document then
 *    loses its video and that server becomes the one to supply it, its pass
 *    meets rule 4 with an arrival that is older than the gap it ends, and the
 *    title only came back. So the document must be KNOWN to have held no video
 *    since a time before the arrival: `withoutVideoSince`, which the pass that
 *    leaves a document without a video stamps (`videoAbsence`). Without that
 *    stamp nothing is known, and it is not an arrival. That covers a document
 *    this pass creates (a folder renamed, a document that went during the
 *    gap), and one whose video was removed by something other than a pass.
 *    "Before" is by `ARRIVAL_CLOCK_MARGIN_MS` or more, because the stamp is
 *    this sync's clock and the arrival is the file server's. A file server
 *    that runs further ahead than the margin can still have such a return
 *    taken for an arrival.
 *
 *  - THE BACKEND DID NOT DATE IT AHEAD OF THIS PASS. The stamp is the
 *    backend's date itself, never a reading of this server's clock, so every
 *    pass that hears the same statement stamps the same value, and a notice
 *    delivered after it is dated later than it. A date clamped to the pass
 *    (as `arrivalDate` does) would be a later value each time the statement
 *    was stamped again. An arrival a file server dates ahead of the pass, its
 *    clock running fast, is therefore not stamped: the movie is not announced
 *    again for it.
 *
 * Only the server that owns the video writes it (`bringsVideo`). A
 * `withoutVideoSince` another server's pass set earlier in the same run is
 * later than any arrival the run was told of, or inside the margin of one a
 * fast clock dated during the run, and with no stamp at all there is no
 * arrival either. So the same arrival is stamped, or none, whichever order
 * the servers are synced in (for passes less than the margin apart).
 */
export function arrivalOf({
  withoutVideoSince,
  now = new Date(),
  ...pass
}: ArrivalStatement & {
  /** The document's `withoutVideoSince`, as stored. */
  withoutVideoSince: unknown
  now?: Date
}): Date | null {
  const incoming = statedArrival(pass)
  if (!incoming) return null
  const since = toValidDate(withoutVideoSince)
  if (!since || incoming.getTime() - since.getTime() < ARRIVAL_CLOCK_MARGIN_MS) return null
  if (incoming.getTime() > now.getTime()) return null
  return incoming
}

/**
 * `withoutVideoSince`: the time a movie's document is known to have held no
 * video since. A document carries it exactly while it holds no video, as far
 * as the sync's own writes go. What this pass does to it:
 *
 *  - a `Date` to set, when the pass leaves the document without a video and
 *    the document does not already say since when: the pass that clears the
 *    video, the pass that creates a document with none, and the first pass
 *    over a document that has none and no stamp (one from before the stamp
 *    existed, or one whose video something other than a pass removed);
 *  - `'remove'`, when the pass leaves the document with a video and the stamp
 *    is still there;
 *  - null, when there is nothing to change.
 *
 * It is this server's clock, not the backend's, and it is compared with the
 * backend's date of an arrival, which is why `arrivalOf` asks for a margin
 * between the two. An arrival is at least the backend's grace period later
 * than the gap it ends. A file server whose clock is BEHIND by about that
 * much has its arrivals go unannounced, which is the side to fail on. One
 * that is AHEAD by more than the margin can have a video that only came back
 * announced (`arrivalOf`).
 */
export function videoAbsence({
  titleHasVideo,
  withoutVideoSince,
  leavesVideo,
  now = new Date(),
}: {
  /** Whether the stored document holds a video, before this pass writes anything. */
  titleHasVideo: boolean
  /** The document's `withoutVideoSince`, as stored. */
  withoutVideoSince: unknown
  /** Whether the document holds a video after this pass's write. */
  leavesVideo: boolean
  now?: Date
}): Date | 'remove' | null {
  const stamped = withoutVideoSince !== undefined && withoutVideoSince !== null
  if (leavesVideo) return stamped ? 'remove' : null
  return titleHasVideo || !toValidDate(withoutVideoSince) ? now : null
}

/**
 * Whether a movie's document holds no video and does not say since when: the
 * next pass over it owes it the stamp (`videoAbsence`), so that pass is not
 * skipped on its gate (MovieSyncService). Without this a document from before
 * the stamp existed would get it only in a pass something else caused, and
 * the first such pass is the one that brings its video.
 */
export function owesVideoAbsenceStamp(movie: { videoURL?: unknown; withoutVideoSince?: unknown } | null | undefined): boolean {
  return Boolean(movie) && !movie!.videoURL && !toValidDate(movie!.withoutVideoSince)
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
