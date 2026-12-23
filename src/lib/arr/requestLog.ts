// src/lib/arr/requestLog.ts
// Who did what with Radarr and Sonarr: every add, search, grab and delete, admins'
// included. It's the audit trail, and it says which titles a user requested,
// which is what a request grant lets them search and pick for afterwards.
import 'server-only'
import clientPromise from '@src/lib/mongodb'
import { createLogger } from '@src/lib/logger'
import type { ArrService, TitleRef } from './types'

const log = createLogger('ArrRequestLog')

export type ArrActivityKind = 'add' | 'search' | 'grab' | 'delete'

const logCollection = async () => (await clientPromise).db('Media').collection('ArrRequests')

let indexesEnsured = false
async function ensureIndexes(collection: Awaited<ReturnType<typeof logCollection>>) {
  if (indexesEnsured) return
  await Promise.all([
    collection.createIndex({ userId: 1, mediaType: 1, tmdbId: 1, kind: 1 }, { name: 'requested_by' }),
    collection.createIndex({ at: -1 }, { name: 'newest_first' }),
  ])
  indexesEnsured = true
}

export interface ArrActivity {
  kind: ArrActivityKind
  actor: { userId: string; userName: string }
  /** A delete's title may have no TMDB id. */
  ref: { mediaType: TitleRef['mediaType']; tmdbId: number | null }
  service: ArrService
  /** What was chosen: profile, scope, mode, release title; for a delete, see DeleteDetail. */
  detail?: Record<string, unknown>
}

/** What a delete records. */
export interface DeleteDetail {
  title: string
  folder: string
  bytes: number
  /** The _id its library document had. */
  libraryId: string
  /** The folder was seen gone from the drive. False: it was still there when we stopped looking. */
  folderGone: boolean
}

/** Records one action. Never fails it: by now the action has happened. */
export async function logArrActivity({ kind, actor, ref, service, detail = {} }: ArrActivity): Promise<void> {
  try {
    const collection = await logCollection()
    await ensureIndexes(collection)
    await collection.insertOne({
      kind,
      userId: actor.userId,
      userName: actor.userName,
      service,
      mediaType: ref.mediaType,
      tmdbId: ref.tmdbId,
      at: new Date(),
      detail,
    })
  } catch (error) {
    log.error({ err: error, kind, service, tmdbId: ref.tmdbId }, 'Could not log Radarr/Sonarr activity')
  }
}

/** Whether this user added the title to Radarr or Sonarr themselves. */
export async function requestedBy(userId: string, ref: TitleRef): Promise<boolean> {
  const collection = await logCollection()
  const entry = await collection.findOne(
    { userId, mediaType: ref.mediaType, tmdbId: ref.tmdbId, kind: 'add' },
    { projection: { _id: 1 } }
  )
  return entry !== null
}

/** Library documents (_id) whose files were deleted this recently: a sync has yet to drop them. */
export async function deletedLibraryIds(since: Date): Promise<Set<string>> {
  const collection = await logCollection()
  const entries = await collection
    .find({ at: { $gte: since }, kind: 'delete', 'detail.folderGone': true }, { projection: { _id: 0, 'detail.libraryId': 1 } })
    .toArray()
  return new Set(entries.map((entry) => String(entry.detail?.libraryId)))
}
