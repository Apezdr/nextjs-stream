/**
 * The rule behind "Recently Added" (src/utils/sync/core/discovery.ts):
 * seeded once, never later, earlier wins.
 *
 * The rail used to rank on the video file's mtime, which a quality upgrade
 * bumps and a preserved download mtime buries. These tests pin the three
 * properties that make initialDiscoveryDate a real add date instead.
 */

import {
  seedDiscovery,
  pickEarlierDiscovery,
  applyFirstSeen,
  resolveFirstSeen,
  claimDiscovery,
  arrivalDate,
  arrivalOf,
  videoAbsence,
  owesVideoAbsenceStamp,
  resolveReplacedFirstSeen,
} from '@src/utils/sync/core/discovery'

const NOW = new Date('2026-09-21T12:00:00.000Z')
// A sync pass that runs after the arrival the arrivalDate cases describe.
const NOW_AFTER_ARRIVAL = new Date('2026-11-17T00:12:00.000Z')
const SERVER = 'server-a'

describe('seedDiscovery', () => {
  it('dates a NEW document now', () => {
    const entity = { createdAt: NOW }
    const healed = seedDiscovery(entity, null, SERVER, NOW)

    expect(entity.initialDiscoveryDate).toEqual(NOW)
    expect(entity.initialDiscoveryServer).toBe(SERVER)
    expect(healed).toEqual(['initialDiscoveryDate', 'initialDiscoveryServer'])
  })

  it('heals a document that predates the field from its createdAt, not from now', () => {
    const createdAt = new Date('2026-07-13T08:00:00.000Z')
    const existing = { createdAt }
    const entity = { ...existing }

    seedDiscovery(entity, existing, SERVER, NOW)

    expect(entity.initialDiscoveryDate).toEqual(createdAt)
  })

  it('NEVER moves a date that is already held', () => {
    const held = new Date('2026-06-20T00:00:00.000Z')
    const existing = { createdAt: held, initialDiscoveryDate: held, initialDiscoveryServer: 'server-b' }
    const entity = { ...existing }

    const healed = seedDiscovery(entity, existing, SERVER, NOW)

    expect(entity.initialDiscoveryDate).toEqual(held)
    // ...and does not re-attribute it either.
    expect(entity.initialDiscoveryServer).toBe('server-b')
    expect(healed).toEqual([])
  })

  it('fills in a missing server without touching the date', () => {
    const held = new Date('2026-06-20T00:00:00.000Z')
    const existing = { initialDiscoveryDate: held }
    const entity = { ...existing }

    expect(seedDiscovery(entity, existing, SERVER, NOW)).toEqual(['initialDiscoveryServer'])
    expect(entity.initialDiscoveryDate).toEqual(held)
    expect(entity.initialDiscoveryServer).toBe(SERVER)
  })

  it('falls back to now only when an existing document has no usable createdAt', () => {
    const existing = { createdAt: 'not a date' }
    const entity = { ...existing }

    seedDiscovery(entity, existing, SERVER, NOW)

    expect(entity.initialDiscoveryDate).toEqual(NOW)
  })
})

describe('resolveFirstSeen', () => {
  it('reads the backend sidecar date', () => {
    expect(resolveFirstSeen({ id: 'mid:abc', firstSeen: '2026-07-26T03:55:06.566Z' }, NOW)).toEqual(
      new Date('2026-07-26T03:55:06.566Z')
    )
  })

  it('treats an absent, null or malformed date as NO CLAIM — never as now', () => {
    expect(resolveFirstSeen(null, NOW)).toBeNull()
    expect(resolveFirstSeen(undefined, NOW)).toBeNull()
    expect(resolveFirstSeen({ id: 'mid:abc' }, NOW)).toBeNull()
    // The backend publishes null when the sidecar could not be written.
    expect(resolveFirstSeen({ id: 'mid:abc', firstSeen: null }, NOW)).toBeNull()
    expect(resolveFirstSeen({ firstSeen: 'soon' }, NOW)).toBeNull()
    expect(resolveFirstSeen({ firstSeen: 1753502106566 }, NOW)).toBeNull()
  })

  it('ignores a date from a broken clock instead of clamping it', () => {
    expect(resolveFirstSeen({ firstSeen: '2031-01-01T00:00:00.000Z' }, NOW)).toBeNull()
  })
})

describe('pickEarlierDiscovery', () => {
  const held = new Date('2026-06-20T00:00:00.000Z')

  it('adopts a backend date that PREDATES ours', () => {
    const earlier = new Date('2026-03-01T00:00:00.000Z')
    expect(pickEarlierDiscovery(held, earlier)).toEqual(earlier)
  })

  it('ignores a backend date that is later — the sidecar-rollout case', () => {
    // Sidecars written at the identity rollout carry the rollout date for
    // titles that were already in the library.
    expect(pickEarlierDiscovery(held, new Date('2026-07-26T00:00:00.000Z'))).toBeNull()
  })

  it('is a no-op when the dates are equal, so an unchanged title is never rewritten', () => {
    expect(pickEarlierDiscovery(held, new Date(held))).toBeNull()
  })

  it('adopts the backend date when we hold none', () => {
    const incoming = new Date('2026-07-26T00:00:00.000Z')
    expect(pickEarlierDiscovery(undefined, incoming)).toEqual(incoming)
  })

  it('makes no change when the backend makes no claim', () => {
    expect(pickEarlierDiscovery(held, null)).toBeNull()
  })
})

describe('applyFirstSeen', () => {
  it('RESTORES the original date on a re-created document', () => {
    // The orphan add/delete cycle: the episode document was deleted and
    // re-created, so seedDiscovery dated it now. The sidecar still knows.
    const entity = {}
    seedDiscovery(entity, null, SERVER, NOW)

    const moved = applyFirstSeen(
      entity,
      { id: 'mid:abc:s01e03', firstSeen: '2026-08-02T10:00:00.000Z' },
      SERVER,
      NOW
    )

    expect(moved).toBe(true)
    expect(entity.initialDiscoveryDate).toEqual(new Date('2026-08-02T10:00:00.000Z'))
  })

  it('leaves a long-held date alone when the sidecar is younger', () => {
    const held = new Date('2026-06-20T00:00:00.000Z')
    const entity = { initialDiscoveryDate: held, initialDiscoveryServer: 'server-b' }

    const moved = applyFirstSeen(entity, { firstSeen: '2026-07-26T00:00:00.000Z' }, SERVER, NOW)

    expect(moved).toBe(false)
    expect(entity.initialDiscoveryDate).toEqual(held)
    expect(entity.initialDiscoveryServer).toBe('server-b')
  })
})

// Several file servers can hold the same content, each with its own first-seen
// date. Each is heard in turn; the result must not depend on the order.
describe('claimDiscovery', () => {
  const EARLY = new Date('2023-03-01T00:00:00.000Z')
  const LATE = new Date('2025-06-01T00:00:00.000Z')
  const never = () => false
  const always = () => true

  it('claims the date when it is earlier than the one held, or none is held', () => {
    expect(claimDiscovery(LATE, 'server-b', EARLY, SERVER, never)).toBe('date')
    expect(claimDiscovery(undefined, undefined, EARLY, SERVER, never)).toBe('date')
  })

  it('claims nothing with a later date, or with no date at all', () => {
    expect(claimDiscovery(EARLY, 'server-b', LATE, SERVER, always)).toBeNull()
    expect(claimDiscovery(EARLY, 'server-b', null, SERVER, always)).toBeNull()
  })

  it('claims only the server for the same date, and only when it outranks the one on record', () => {
    expect(claimDiscovery(EARLY, 'server-b', new Date(EARLY), SERVER, always)).toBe('server')
    expect(claimDiscovery(EARLY, 'server-b', new Date(EARLY), SERVER, never)).toBeNull()
    expect(claimDiscovery(EARLY, SERVER, new Date(EARLY), SERVER, always)).toBeNull()
  })

  it('ends on the earliest date and the higher-ranked holder of it, in either order', () => {
    // server-a outranks server-b; both hold EARLY, server-c holds LATE.
    const held = { 'server-a': EARLY, 'server-b': EARLY, 'server-c': LATE }
    const rank = { 'server-a': 1, 'server-b': 2, 'server-c': 3 }
    const settle = (order) => {
      const entity = {}
      for (const serverId of order) {
        applyFirstSeen(entity, { firstSeen: held[serverId].toISOString() }, serverId, NOW, (other) => rank[serverId] < rank[other])
      }
      return entity
    }

    for (const order of [['server-a', 'server-b', 'server-c'], ['server-c', 'server-b', 'server-a'], ['server-b', 'server-c', 'server-a']]) {
      expect(settle(order)).toEqual({ initialDiscoveryDate: EARLY, initialDiscoveryServer: 'server-a' })
    }
  })
})

describe('resolveReplacedFirstSeen', () => {
  it('reads the date the backend says its firstSeen replaced', () => {
    const identity = { id: 'mid:abc', firstSeen: '2026-11-17T00:09:05.000Z', replacedFirstSeen: '2026-10-05T05:45:03.308Z' }
    expect(resolveReplacedFirstSeen(identity)).toEqual(new Date('2026-10-05T05:45:03.308Z'))
  })

  it('is null for a payload without one, which is every title whose date never moved', () => {
    expect(resolveReplacedFirstSeen({ id: 'mid:abc', firstSeen: '2026-11-17T00:09:05.000Z' })).toBeNull()
    expect(resolveReplacedFirstSeen({ replacedFirstSeen: null })).toBeNull()
    expect(resolveReplacedFirstSeen({ replacedFirstSeen: 'soon' })).toBeNull()
    expect(resolveReplacedFirstSeen({ replacedFirstSeen: 1753502106566 })).toBeNull()
    expect(resolveReplacedFirstSeen(null)).toBeNull()
  })
})

describe('arrivalDate', () => {
  const HELD = new Date('2026-10-05T05:45:03.308Z')
  const LATER = new Date('2026-11-17T00:09:05.000Z')
  // A title whose document holds no video, the pass that writes it, and a
  // backend that says its date replaced the one we hold. NOW is the pass.
  const arriving = {
    current: HELD,
    incoming: LATER,
    replaced: new Date(HELD),
    titleHasVideo: false,
    bringsVideo: true,
    now: NOW_AFTER_ARRIVAL,
  }

  it('is the backend\'s date: it moved it, and this pass gives a title with no video its video', () => {
    expect(arrivalDate(arriving)).toEqual(LATER)
  })

  it('is NOT an arrival on a later date alone — the backend has to say it moved it', () => {
    // A title from before the sidecars: we hold 2023, the backend's unmoved
    // date is the rollout's. An upgrade caught with the folder empty must not
    // re-date it, and neither must a backend that lost its sidecars.
    const preRollout = { ...arriving, current: new Date('2023-05-01T00:00:00.000Z'), replaced: null }
    expect(arrivalDate(preRollout)).toBeNull()
    expect(arrivalDate({ ...arriving, replaced: null })).toBeNull()
  })

  it('takes the moved date for a title that holds an earlier one of its own', () => {
    // The same pre-rollout title after a real gap: the backend replaced the
    // rollout date, which we never held.
    const preRollout = { ...arriving, current: new Date('2023-05-01T00:00:00.000Z'), replaced: new Date('2026-07-26T00:00:00.000Z') }
    expect(arrivalDate(preRollout)).toEqual(LATER)
  })

  it('ignores a replaced date that is not earlier than the date it is said to have replaced', () => {
    expect(arrivalDate({ ...arriving, replaced: new Date(LATER) })).toBeNull()
    expect(arrivalDate({ ...arriving, replaced: new Date('2027-01-01T00:00:00.000Z') })).toBeNull()
  })

  it('is NEVER an arrival for a title that holds a video, whatever the backend says', () => {
    expect(arrivalDate({ ...arriving, titleHasVideo: true })).toBeNull()
  })

  it('is not an arrival in a pass that does not leave the title with a video', () => {
    // A server without the video, one another server outranks for it, or an
    // admin lock that keeps the URL empty.
    expect(arrivalDate({ ...arriving, bringsVideo: false })).toBeNull()
  })

  it('leaves a date that is not later, or no date, to the other rules', () => {
    expect(arrivalDate({ ...arriving, incoming: new Date(HELD), replaced: new Date('2026-01-01T00:00:00.000Z') })).toBeNull()
    expect(arrivalDate({ ...arriving, current: new Date('2026-11-20T00:00:00.000Z') })).toBeNull()
    expect(arrivalDate({ ...arriving, incoming: null })).toBeNull()
    expect(arrivalDate({ ...arriving, current: undefined })).toBeNull()
  })

  it('is the pass, not the backend\'s date, when the backend\'s clock runs ahead of it', () => {
    // The backend dated the arrival six hours after this pass. A title cannot
    // have arrived later than the pass that writes its video.
    const pass = new Date('2026-11-16T18:09:05.000Z')
    expect(arrivalDate({ ...arriving, now: pass })).toEqual(pass)
    // And it is still no arrival if that is not later than the date held.
    expect(arrivalDate({ ...arriving, now: new Date(HELD) })).toBeNull()
  })
})

describe('arrivalOf', () => {
  // The arrival the movie's document keeps as `arrivedAt`, which the
  // new-content notices read: rule 4's two conditions, and two of its own.
  const FIRST = new Date('2026-10-05T05:45:03.308Z')
  const GONE = new Date('2026-10-05T05:55:00.000Z')
  const LATER = new Date('2026-11-17T00:09:05.123Z')
  const arriving = {
    incoming: LATER,
    replaced: FIRST,
    titleHasVideo: false,
    bringsVideo: true,
    withoutVideoSince: GONE,
    now: NOW_AFTER_ARRIVAL,
  }

  it('is the date the backend moved to, to the millisecond, in the pass that gives a title with no video its video', () => {
    expect(arrivalOf(arriving)).toEqual(LATER)
    // The stamp comes back from the database as a Date; a string is read too
    expect(arrivalOf({ ...arriving, withoutVideoSince: GONE.toISOString() })).toEqual(LATER)
  })

  it('does not depend on the date the document holds, so another server that moved it first changes nothing', () => {
    // arrivalDate declines a date that is not later than the one held; the
    // arrival is one all the same.
    const heldLater = new Date('2026-11-20T00:00:00.000Z')
    expect(arrivalDate({ ...arriving, current: heldLater })).toBeNull()
    expect(arrivalOf(arriving)).toEqual(LATER)
  })

  it('is no arrival without the backend\'s statement, for a title that holds a video, or in a pass that brings none', () => {
    expect(arrivalOf({ ...arriving, replaced: null })).toBeNull()
    expect(arrivalOf({ ...arriving, replaced: new Date(LATER) })).toBeNull()
    expect(arrivalOf({ ...arriving, incoming: null })).toBeNull()
    expect(arrivalOf({ ...arriving, titleHasVideo: true })).toBeNull()
    expect(arrivalOf({ ...arriving, bringsVideo: false })).toBeNull()
  })

  it('is no arrival unless the document is known to have held no video since before it', () => {
    // A statement another server made while the title still had its video:
    // the document lost that video after the arrival it describes.
    expect(arrivalOf({ ...arriving, withoutVideoSince: new Date('2026-11-18T00:00:00.000Z') })).toBeNull()
    // The same instant is not later
    expect(arrivalOf({ ...arriving, withoutVideoSince: new Date(LATER) })).toBeNull()
    // The two dates are read from two clocks, so less than an hour apart is
    // not "before": a file server running fast dates a file that landed before
    // the gap just after it
    const anHourBefore = LATER.getTime() - 60 * 60 * 1000
    expect(arrivalOf({ ...arriving, withoutVideoSince: new Date(anHourBefore + 1) })).toBeNull()
    expect(arrivalOf({ ...arriving, withoutVideoSince: new Date(anHourBefore) })).toEqual(LATER)
    // Nothing known: a document this pass creates, one from before the stamp,
    // one whose video something other than a pass removed
    expect(arrivalOf({ ...arriving, withoutVideoSince: undefined })).toBeNull()
    expect(arrivalOf({ ...arriving, withoutVideoSince: null })).toBeNull()
    expect(arrivalOf({ ...arriving, withoutVideoSince: 'not a date' })).toBeNull()
    // The library-add date is not held to this (arrivalDate): rule 4 as it was
    expect(arrivalDate({ ...arriving, current: FIRST })).toEqual(LATER)
  })

  it('is no arrival when the backend dates it ahead of the pass, where arrivalDate takes the pass', () => {
    const pass = new Date('2026-11-16T18:09:05.000Z')
    expect(arrivalOf({ ...arriving, now: pass })).toBeNull()
    expect(arrivalDate({ ...arriving, current: FIRST, now: pass })).toEqual(pass)
    // Dated the pass itself, it is one
    expect(arrivalOf({ ...arriving, now: new Date(LATER) })).toEqual(LATER)
  })

  it('is the same value every time the same statement is heard, whenever the pass runs', () => {
    const passes = ['2026-11-17T00:09:06.000Z', '2026-11-17T04:00:00.000Z', '2027-01-01T00:00:00.000Z']
    for (const now of passes) expect(arrivalOf({ ...arriving, now: new Date(now) })).toEqual(LATER)
  })
})

describe('videoAbsence', () => {
  const NOW = new Date('2026-12-06T12:00:00.000Z')
  const SINCE = new Date('2026-11-01T00:00:00.000Z')

  it('is the pass, for the pass that leaves a document without the video it held', () => {
    expect(videoAbsence({ titleHasVideo: true, withoutVideoSince: undefined, leavesVideo: false, now: NOW })).toEqual(NOW)
    // A stamp left beside a video something else wrote is not the start of this gap
    expect(videoAbsence({ titleHasVideo: true, withoutVideoSince: SINCE, leavesVideo: false, now: NOW })).toEqual(NOW)
  })

  it('is the pass, for a document with no video that does not say since when', () => {
    // A document the pass creates, one from before the stamp, one with a value that is no date
    for (const withoutVideoSince of [undefined, null, '', 'not a date']) {
      expect(videoAbsence({ titleHasVideo: false, withoutVideoSince, leavesVideo: false, now: NOW })).toEqual(NOW)
    }
  })

  it('leaves a gap that is already dated as it is', () => {
    expect(videoAbsence({ titleHasVideo: false, withoutVideoSince: SINCE, leavesVideo: false, now: NOW })).toBeNull()
    expect(videoAbsence({ titleHasVideo: false, withoutVideoSince: SINCE.toISOString(), leavesVideo: false, now: NOW })).toBeNull()
  })

  it('removes the stamp in the pass that leaves the document with a video, and has nothing to remove without one', () => {
    expect(videoAbsence({ titleHasVideo: false, withoutVideoSince: SINCE, leavesVideo: true, now: NOW })).toBe('remove')
    expect(videoAbsence({ titleHasVideo: true, withoutVideoSince: 'not a date', leavesVideo: true, now: NOW })).toBe('remove')
    expect(videoAbsence({ titleHasVideo: true, withoutVideoSince: undefined, leavesVideo: true, now: NOW })).toBeNull()
    expect(videoAbsence({ titleHasVideo: false, withoutVideoSince: null, leavesVideo: true, now: NOW })).toBeNull()
  })
})

describe('owesVideoAbsenceStamp', () => {
  it('is true for a document with no video that does not say since when', () => {
    expect(owesVideoAbsenceStamp({ videoURL: null })).toBe(true)
    expect(owesVideoAbsenceStamp({})).toBe(true)
    expect(owesVideoAbsenceStamp({ videoURL: '', withoutVideoSince: 'not a date' })).toBe(true)
  })

  it('is false once it says so, for a document with a video, and for no document', () => {
    expect(owesVideoAbsenceStamp({ videoURL: null, withoutVideoSince: new Date('2026-11-01T00:00:00.000Z') })).toBe(false)
    expect(owesVideoAbsenceStamp({ videoURL: null, withoutVideoSince: '2026-11-01T00:00:00.000Z' })).toBe(false)
    expect(owesVideoAbsenceStamp({ videoURL: 'https://a.example/movie.mkv' })).toBe(false)
    expect(owesVideoAbsenceStamp(null)).toBe(false)
    expect(owesVideoAbsenceStamp(undefined)).toBe(false)
  })
})
