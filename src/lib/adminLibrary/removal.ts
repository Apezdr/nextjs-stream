// src/lib/adminLibrary/removal.ts
// Deleting a title's files from the Library page. Radarr and Sonarr do the
// deleting: they own the files, and a title they still had would be downloaded
// again. The library's own documents are left to the sync, which drops a title
// once no file server lists it.
//
// What Radarr and Sonarr do with a delete (read in their source, 2026-12):
// - the title leaves their database, and the request is answered; its folder is
//   deleted afterwards, in the background, and a failure there is only logged.
//   So the folder is looked for before the delete and watched for after it. On
//   a busy hard drive one large file takes over a minute, a long show more;
// - the whole folder goes, with the files other programs put in it;
// - nothing is deleted when another title is in the same folder, or in one
//   inside it. That title has to be found before, since it is not reported;
// - a download under way goes on, and nothing takes it in when it is done;
// - with a recycling bin set up the folder is moved there instead.
//
// So every title is checked on each of these before it may be deleted, and
// anything that can't be checked refuses it.
import 'server-only'
import { mapWithConcurrency } from '@src/lib/arr/cache'
import { REASON_TEXT, SERVICE_NAMES } from '@src/lib/arr/errors'
import { folderOf } from '@src/lib/arr/folders'
import { ArrError, arrRequest, readArrConfig, type ArrConfig } from '@src/lib/arr/http'
import { deleteMovie, listMovies, movieDownload } from '@src/lib/arr/radarr'
import { findDelete, logArrActivity, recordFolderGone, type DeleteDetail } from '@src/lib/arr/requestLog'
import { asRecords, finiteNumber, isRecord, type ArrRecord } from '@src/lib/arr/resources'
import { deleteSeries, listSeries, seriesDownload } from '@src/lib/arr/sonarr'
import { serviceForMediaType, type ArrService } from '@src/lib/arr/types'
import { createLogger } from '@src/lib/logger'
import { protectedBecause, type Protection } from './ranking'
import { listLibraryTitles } from './titles'
import type { LibraryTitle } from './types'

const log = createLogger('Admin.Library')

/** How long one request watches for a folder to go. The page asks again for as long as it takes. */
const WATCH_FOR_MS = 20_000
/** How far back a delete may lie and still be watched. */
const WATCHABLE_MS = 24 * 60 * 60 * 1000
const LOOK_EVERY_MS = 1_500

const PROTECTED_TEXT: Record<Protection, string> = {
  kept: 'You keep it.',
  new: 'It was added in the last 3 months.',
  watched: 'Someone watched it in the last 6 months.',
  watchlist: 'It is on a watchlist.',
}

/** A title as Radarr or Sonarr holds it. */
interface Holding {
  id: number
  tmdbId: number | null
  /** With no separator at its end. */
  path: string
  bytes: number
}

/** What a service says once for every title in a request. */
interface ServiceState {
  service: ArrService
  config: ArrConfig
  holdings: Holding[]
  recycles: boolean
}

const trimPath = (path: string) => path.replace(/[\\/]+$/, '')
const isInside = (path: string, parent: string) => path.startsWith(`${parent}/`) || path.startsWith(`${parent}\\`)
/** The folder a title's folder is in, with the separator the services want at its end. */
const parentOf = (path: string) => path.slice(0, path.length - (folderOf(path) ?? '').length)

function toHolding(record: ArrRecord & { id: number }): Holding | null {
  if (typeof record.path !== 'string') return null
  const statistics = isRecord(record.statistics) ? record.statistics : {}
  return {
    id: record.id,
    tmdbId: typeof record.tmdbId === 'number' && record.tmdbId > 0 ? record.tmdbId : null,
    path: trimPath(record.path),
    bytes: finiteNumber(record.sizeOnDisk) ?? finiteNumber(statistics.sizeOnDisk) ?? 0,
  }
}

function failureText(service: ArrService, error: unknown): string {
  if (error instanceof ArrError) return `${SERVICE_NAMES[service]} didn’t answer: ${REASON_TEXT[error.reason]}.`
  log.error({ err: error, service }, 'Could not check a title before deleting it')
  return 'Something went wrong while checking it.'
}

async function readService(service: ArrService): Promise<ServiceState | { problem: string }> {
  const name = SERVICE_NAMES[service]
  const resolved = readArrConfig(service)
  if ('missing' in resolved) return { problem: `${name} isn’t set up on this server.` }
  const { config } = resolved
  try {
    const [records, management] = await Promise.all([
      service === 'radarr' ? listMovies(config) : listSeries(config),
      arrRequest<unknown>(config, 'GET', '/api/v3/config/mediamanagement'),
    ])
    if (!isRecord(management)) throw new ArrError('invalid_response')
    return {
      service,
      config,
      holdings: records.map(toHolding).filter((holding) => holding !== null),
      recycles: typeof management.recycleBin === 'string' && management.recycleBin.trim() !== '',
    }
  } catch (error) {
    return { problem: failureText(service, error) }
  }
}

/** The names of the folders in a folder, as the service sees them. It answers none for one it can't read. */
async function foldersIn(config: ArrConfig, parent: string): Promise<string[]> {
  const listing = await arrRequest<unknown>(config, 'GET', '/api/v3/filesystem', {
    params: { path: parent, includeFiles: false },
  })
  if (!isRecord(listing)) throw new ArrError('invalid_response')
  return asRecords(listing.directories).map((folder) => String(folder.name))
}

/** The service's title for a library title, or why it must not be deleted. */
function findHolding(title: LibraryTitle, { service, holdings }: ServiceState): Holding | { problem: string } {
  const name = SERVICE_NAMES[service]
  // By folder: it is the title's key in the library, and what gets deleted
  const holding = holdings.find(({ path }) => folderOf(path) === title.originalTitle)
  if (!holding) return { problem: `${name} doesn’t have a title in its folder. Delete the folder on the server by hand.` }
  if (holding.tmdbId !== null && title.tmdbId !== null && holding.tmdbId !== title.tmdbId) {
    return { problem: `${name} has another title in its folder. Settle which it is on the Identity page first.` }
  }
  const shares = holdings.some(
    (other) => other !== holding && (other.path === holding.path || isInside(other.path, holding.path))
  )
  if (shares) return { problem: `${name} has another title in the same folder.` }
  return holding
}

interface Cleared {
  title: LibraryTitle
  state: ServiceState
  holding: Holding
  /** How many folders are beside it, itself included. */
  siblings: number
}
type Checked = Cleared | { title: LibraryTitle | null; problem: string }

/** Checks titles against the library, Radarr and Sonarr as they are now. In the order asked. */
async function check(keys: string[]): Promise<Checked[]> {
  const now = Date.now()
  const byKey = new Map((await listLibraryTitles()).map((title) => [title.key, title]))

  const services = new Map<ArrService, Promise<ServiceState | { problem: string }>>()
  const listings = new Map<string, Promise<string[]>>()
  const once = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
    const known = map.get(key)
    if (known !== undefined) return known
    const made = make()
    map.set(key, made)
    return made
  }

  return mapWithConcurrency(keys, 6, async (key): Promise<Checked> => {
    const title = byKey.get(key) ?? null
    if (!title) return { title, problem: 'It is no longer in the library.' }
    if (title.deleted) return { title, problem: 'Its files are deleted, or being deleted right now.' }
    const why = protectedBecause(title, now)
    if (why) return { title, problem: PROTECTED_TEXT[why] }

    const service = serviceForMediaType(title.kind)
    const state = await once(services, service, () => readService(service))
    if ('problem' in state) return { title, problem: state.problem }
    const holding = findHolding(title, state)
    if ('problem' in holding) return { title, problem: holding.problem }

    try {
      const { config } = state
      const parent = parentOf(holding.path)
      const [folders, download] = await Promise.all([
        once(listings, `${service}|${parent}`, () => foldersIn(config, parent)),
        service === 'radarr' ? movieDownload(config, holding.id) : seriesDownload(config, holding.id),
      ])
      if (!folders.includes(title.originalTitle)) {
        return { title, problem: `${SERVICE_NAMES[service]} can’t see its folder.` }
      }
      if (download) return { title, problem: 'It is downloading right now. Cancel the download first, or wait for it.' }
      return { title, state, holding, siblings: folders.length }
    } catch (error) {
      return { title, problem: failureText(service, error) }
    }
  })
}

const sizeOf = ({ title, holding }: Cleared) => holding.bytes || title.bytes

export interface RemovalCheck {
  key: string
  title: string
  /** What deleting it frees. */
  bytes: number
  /** Why it can't be deleted; null when it can. */
  problem: string | null
  /** It is moved to its service's recycling bin, so it can be put back and frees nothing yet. */
  recycles: boolean
}

/** What deleting these titles would do. Changes nothing. */
export async function checkRemovals(keys: string[]): Promise<RemovalCheck[]> {
  const checked = await check(keys)
  return checked.map((result, index) => {
    const key = keys[index]
    if ('problem' in result) {
      const name = result.title?.title ?? key.slice(key.indexOf(':') + 1)
      return { key, title: name, bytes: result.title?.bytes ?? 0, problem: result.problem, recycles: false }
    }
    return { key, title: result.title.title, bytes: sizeOf(result), problem: null, recycles: result.state.recycles }
  })
}

export type RemovalResult =
  | { status: 'deleted' }
  /** Radarr or Sonarr let go of it and its folder is still there: ask watchTitle again. */
  | { status: 'deleting' }
  /** Nothing says whether it is deleted. */
  | { status: 'unconfirmed'; problem: string }
  | { status: 'refused'; problem: string }

/** Watches for a while for the folder of a title deleted here to go. */
export async function watchTitle(key: string): Promise<RemovalResult> {
  const split = key.indexOf(':')
  const folder = key.slice(split + 1)
  const record = await findDelete(key.slice(0, split) === 'tv' ? 'tv' : 'movie', folder, new Date(Date.now() - WATCHABLE_MS))
  if (!record?.detail.parent) return { status: 'unconfirmed', problem: 'There is no record of deleting it.' }
  const { service, detail } = record
  if (detail.folderGone) return { status: 'deleted' }
  const resolved = readArrConfig(service)
  if ('missing' in resolved) return { status: 'unconfirmed', problem: `${SERVICE_NAMES[service]} isn’t set up on this server.` }

  const until = Date.now() + WATCH_FOR_MS
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS))
    // No answer this time is no news: look again
    const folders = await foldersIn(resolved.config, detail.parent).catch(() => null)
    if (!folders || folders.includes(folder)) continue
    // An unreadable folder lists as an empty one: believe that only when nothing was beside this title
    if (folders.length === 0 && detail.siblings !== 1) continue
    await recordFolderGone(record)
    log.info({ service, key }, 'Library: a title’s folder is gone')
    return { status: 'deleted' }
  }
  return { status: 'deleting' }
}

/** Deletes one title's files, after checking it again, and watches for a while for its folder to go. */
export async function removeTitle(key: string, actor: { userId: string; userName: string }): Promise<RemovalResult> {
  const [cleared] = await check([key])
  if ('problem' in cleared) return { status: 'refused', problem: cleared.problem }

  const { title, state, holding, siblings } = cleared
  const { service, config } = state
  const name = SERVICE_NAMES[service]
  const bytes = sizeOf(cleared)
  const facts = { adminId: actor.userId, service, key, bytes }
  log.info(facts, 'Library: deleting a title')
  try {
    if (service === 'radarr') await deleteMovie(config, holding.id, holding.tmdbId)
    else await deleteSeries(config, holding.id)
  } catch (error) {
    const reason = error instanceof ArrError ? error.reason : null
    log.error({ ...facts, reason, err: reason ? undefined : error }, 'Library: the delete failed')
    // Without an answer the delete may have been carried out all the same
    if (reason === 'timeout' || reason === 'network') {
      return { status: 'unconfirmed', problem: `${name} didn’t answer, so it may or may not be deleted. Look in ${name}.` }
    }
    return { status: 'refused', problem: `${name} wouldn’t delete it${reason ? `: ${REASON_TEXT[reason]}` : ''}.` }
  }

  const detail: DeleteDetail = {
    title: title.title,
    folder: title.originalTitle,
    bytes,
    libraryId: title.id,
    parent: parentOf(holding.path),
    siblings,
    folderGone: false,
  }
  await logArrActivity({
    kind: 'delete',
    actor,
    ref: { mediaType: title.kind, tmdbId: holding.tmdbId ?? title.tmdbId },
    service,
    detail: { ...detail },
  })
  return watchTitle(key)
}
