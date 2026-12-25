// src/lib/clipWarmUp/record.ts
// What the clip warm-up (run.ts) remembers, in one document of
// app_config.clipWarmUp:
// - which run holds the work, and until when: one at a time, whichever
//   process it runs in;
// - when each clip was last asked for, by a hash of its URL.
// And who it is for: a TV with the app on it (tvInUse).
import { createHash, randomUUID } from 'node:crypto'
import clientPromise from '@src/lib/mongodb'
import { getAllPlaybackEntries } from '@src/utils/watchHistory/database'

/** A TV counts as in use for this long after something was played in the app on it. */
export const TV_IN_USE_MS = 14 * 24 * 60 * 60_000

/** How long a run holds the work without renewing it: longer than any one request it makes (makeClip.ts). */
export const LEASE_MS = 10 * 60_000

/** A run renews its lease once this much of it is used. */
const RENEW_AFTER_MS = 60_000

interface WarmUpRecord {
  _id: string
  leaseOwner?: string
  leaseUntil?: Date
  askedFor?: Record<string, Date>
}

const RECORD = 'banner'
const collection = async () => (await clientPromise).db('app_config').collection<WarmUpRecord>('clipWarmUp')

/**
 * Whether anybody watches these clips: something was played lately in the app
 * on a TV. The banner's own requests can't say. The app asks for it with
 * isTVdevice=true on a phone as well, where the banner is a picture and no clip
 * is ever played, and that request names no device. A playback write does: the
 * app sends its form factor in the user agent (deviceDetection.js). A TV's web
 * browser is a 'tv' there too, but its banner is the website's.
 */
async function tvInUse(now: number): Promise<boolean> {
  const played = await getAllPlaybackEntries({
    filter: {
      'deviceInfo.type': 'tv',
      'deviceInfo.userAgent': /^NextJSStreamTVApp\//,
      lastUpdated: { $gte: new Date(now - TV_IN_USE_MS) },
    },
    projection: { _id: 1 },
    limit: 1,
  })
  return played.length > 0
}

/** Another run took the work over: this one's lease ran out. */
export class LeaseLost extends Error {
  constructor() {
    super('Another run took over the clip warm-up')
    this.name = 'LeaseLost'
  }
}

export const clipKey = (url: string): string => createHash('sha256').update(url).digest('hex').slice(0, 32)

/** The work, held by one run. */
export class HeldWork {
  private readonly asked = new Map<string, number>()
  private renewAt = Date.now() + RENEW_AFTER_MS

  constructor(
    private readonly owner: string,
    askedFor: Record<string, Date> = {}
  ) {
    for (const [key, at] of Object.entries(askedFor)) this.asked.set(key, new Date(at).getTime())
  }

  /** When the clip was last asked for, in this run or an earlier one; 0 for never. */
  askedAt(key: string): number {
    return this.asked.get(key) ?? 0
  }

  private async write(update: Record<string, Record<string, unknown>>): Promise<void> {
    const { matchedCount } = await (await collection()).updateOne({ _id: RECORD, leaseOwner: this.owner }, update)
    if (matchedCount === 0) throw new LeaseLost()
  }

  /** Renews the lease when some of it is used. Called before every request a clip takes. */
  async keep(): Promise<void> {
    const now = Date.now()
    if (now < this.renewAt) return
    await this.write({ $set: { leaseUntil: new Date(now + LEASE_MS) } })
    this.renewAt = now + RENEW_AFTER_MS
  }

  async noteAsked(key: string): Promise<void> {
    const now = Date.now()
    this.asked.set(key, now)
    await this.write({ $set: { [`askedFor.${key}`]: new Date(now), leaseUntil: new Date(now + LEASE_MS) } })
    this.renewAt = now + RENEW_AFTER_MS
  }

  /** Lets go of the work, and forgets the clips outside `onBanners` when given. */
  async release(onBanners?: ReadonlySet<string>): Promise<void> {
    const kept = [...this.asked].filter(([key]) => !onBanners || onBanners.has(key))
    await this.write({
      $set: { askedFor: Object.fromEntries(kept.map(([key, at]) => [key, new Date(at)])) },
      $unset: { leaseOwner: '', leaseUntil: '' },
    })
  }
}

/**
 * Take the work: 'no-tv' when no TV has the app in use, 'held' when another
 * run has it.
 */
export async function takeWork(): Promise<HeldWork | 'no-tv' | 'held'> {
  const now = Date.now()
  if (!(await tvInUse(now))) return 'no-tv'

  const records = await collection()
  // Apart from the claim: an upsert that also asked for a free lease would, on
  // finding it held, try to insert a second record
  await records.updateOne({ _id: RECORD }, { $setOnInsert: { askedFor: {} } }, { upsert: true })
  const owner = randomUUID()
  const taken = await records.findOneAndUpdate(
    { _id: RECORD, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: new Date(now) } }] },
    { $set: { leaseOwner: owner, leaseUntil: new Date(now + LEASE_MS) } }
  )
  return taken ? new HeldWork(owner, taken.askedFor) : 'held'
}
