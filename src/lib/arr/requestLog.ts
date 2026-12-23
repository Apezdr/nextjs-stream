// src/lib/arr/requestLog.ts
// Who did what with Radarr and Sonarr: every add, search, grab and delete, admins'
// included. It's the audit trail, and it says which titles a user requested,
// which is what a request grant lets them search and pick for afterwards.
import 'server-only'
import type { ObjectId } from 'mongodb'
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
  /** The folder its folder is in, as the service names it, and how many folders were in there. */
  parent: string
  siblings: number
  /** The folder was seen gone from the drive. False until then: a large title takes minutes. */
  folderGone: boolean
}

export interface DeleteRecord {
  _id: ObjectId
  service: ArrService
  detail: DeleteDetail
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

/** The last time a title in this folder was deleted, or null when that was before `since`. */
export async function findDelete(mediaType: TitleRef['mediaType'], folder: string, since: Date): Promise<DeleteRecord | null> {
  const collection = await logCollection()
  return collection.findOne<DeleteRecord>(
    { at: { $gte: since }, kind: 'delete', mediaType, 'detail.folder': folder },
    { sort: { at: -1 }, projection: { service: 1, detail: 1 } }
  )
}

export async function recordFolderGone(record: DeleteRecord): Promise<void> {
  const collection = await logCollection()
  await collection.updateOne({ _id: record._id }, { $set: { 'detail.folderGone': true } })
}

const HOUR_MS = 60 * 60 * 1000

/**
 * Library documents (_id) deleted lately, which a sync has yet to drop. A folder
 * seen gone counts for a day: one still listed after that has files on another
 * server. One not seen gone counts for two hours, far longer than a delete
 * takes: after that it has failed, and the title is still there.
 */
export async function deletedLibraryIds(now = Date.now()): Promise<Set<string>> {
  const collection = await logCollection()
  const entries = await collection
    .find(
      {
        at: { $gte: new Date(now - 24 * HOUR_MS) },
        kind: 'delete',
        $or: [{ 'detail.folderGone': true }, { at: { $gte: new Date(now - 2 * HOUR_MS) } }],
      },
      { projection: { _id: 0, 'detail.libraryId': 1 } }
    )
    .toArray()
  return new Set(entries.map((entry) => String(entry.detail?.libraryId)))
}
