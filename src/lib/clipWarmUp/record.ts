// src/lib/clipWarmUp/record.ts
// What the clip warm-up (run.ts) remembers, in one document of
// app_config.clipWarmUp:
// - when a TV device last asked for the banner: with none lately, nobody
//   watches these clips and none is made;
// - which run holds the work, and until when: one at a time, whichever
//   process it runs in;
// - when each clip was last asked for, by a hash of its URL.
import { createHash, randomUUID } from 'node:crypto'
import { after } from 'next/server'
import clientPromise from '@src/lib/mongodb'
import { createLogger } from '@src/lib/logger'

const log = createLogger('ClipWarmUp')

/** A TV device counts as in use for this long after it asked for the banner. */
export const TV_IN_USE_MS = 14 * 24 * 60 * 60_000

/** The TV app asks for the banner again and again; one write this often says as much. */
const NOTE_EVERY_MS = 60 * 60_000

/** How long a run holds the work without renewing it: longer than any one request it makes (makeClip.ts). */
export const LEASE_MS = 10 * 60_000

/** A run renews its lease once this much of it is used. */
const RENEW_AFTER_MS = 60_000

interface WarmUpRecord {
  _id: string
  tvAskedAt?: Date
  leaseOwner?: string
  leaseUntil?: Date
  askedFor?: Record<string, Date>
}

const RECORD = 'banner'
const collection = async () => (await clientPromise).db('app_config').collection<WarmUpRecord>('clipWarmUp')

let notedAt = 0

/**
 * A TV device asked for the banner. Written after the response, at most once
 * an hour, and a write that fails is left for the next hour: the banner is
 * never slower or worse for it.
 */
export function noteTvBannerRequest(): void {
  const now = Date.now()
  if (now - notedAt < NOTE_EVERY_MS) return
  notedAt = now
  const write = async () => {
    try {
      await (await collection()).updateOne({ _id: RECORD }, { $set: { tvAskedAt: new Date(now) } }, { upsert: true })
    } catch (error) {
      log.warn({ error: (error as Error)?.message }, 'Could not note that a TV device asked for the banner')
    }
  }
  try {
    after(write)
  } catch {
    // Outside a request there is no response to wait for
    void write()
  }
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
 * Take the work: 'no-tv' when no TV device asked for the banner lately, 'held'
 * when another run has it.
 */
export async function takeWork(): Promise<HeldWork | 'no-tv' | 'held'> {
  const records = await collection()
  const now = Date.now()
  const inUse = { _id: RECORD, tvAskedAt: { $gte: new Date(now - TV_IN_USE_MS) } }
  const owner = randomUUID()
  const taken = await records.findOneAndUpdate(
    { ...inUse, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: new Date(now) } }] },
    { $set: { leaseOwner: owner, leaseUntil: new Date(now + LEASE_MS) } }
  )
  if (taken) return new HeldWork(owner, taken.askedFor)
  return (await records.findOne(inUse)) ? 'held' : 'no-tv'
}
