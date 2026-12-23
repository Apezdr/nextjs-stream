// src/lib/adminLibrary/keeps.ts
// The titles an admin chose to keep: the Library page never suggests removing
// them. Media.LibraryKeeps, one document per title, _id its libraryKey.
//
// Apart from the Flat collections on purpose. A sync rewrites those, and a
// title that leaves the library and comes back (a replaced folder, a failed
// drive) gets a new document there; this choice outlives that.
import 'server-only'
import clientPromise from '@src/lib/mongodb'

interface Keep {
  _id: string
  keptAt: Date
}

const keeps = async () => (await clientPromise).db('Media').collection<Keep>('LibraryKeeps')

export async function listKeptKeys(): Promise<Set<string>> {
  const docs = await (await keeps()).find({}, { projection: { _id: 1 } }).toArray()
  return new Set(docs.map((doc) => doc._id))
}

export async function keepTitles(keys: string[]): Promise<void> {
  if (keys.length === 0) return
  const keptAt = new Date()
  await (await keeps()).bulkWrite(
    keys.map((_id) => ({ updateOne: { filter: { _id }, update: { $setOnInsert: { keptAt } }, upsert: true } })),
    { ordered: false }
  )
}

export async function stopKeepingTitles(keys: string[]): Promise<void> {
  if (keys.length === 0) return
  await (await keeps()).deleteMany({ _id: { $in: keys } })
}
