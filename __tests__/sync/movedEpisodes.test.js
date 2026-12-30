/**
 * @jest-environment node
 *
 * An episode that changes place in the library: its season is published with
 * another show than before (the file server's season folders), or its show's
 * folder was renamed. Its file, and so its `mediaId`, are the same.
 *
 * Whole runs, as a webhook or an admin starts them: the manifests and entries,
 * pre-tag, the services and repositories, post-sync cleanup and the
 * new-content notices are real, over an in-memory database.
 */

process.env.SYNC_FK_ORPHAN_CHECK = 'false'
process.env.SYNC_MAX_ORPHAN_FRACTION = '1'

const { createMemoryMongo } = require('../helpers/memoryMongo')
const { createFakeProcessor } = require('../helpers/fakeProcessor')

let mockMongo = createMemoryMongo()
const mockProcessor = createFakeProcessor()
const mockServers = ['A', 'B'].map((id, i) => ({
  id, priority: i + 1, baseURL: `https://${id}.example`, prefixPath: '', syncEndpoint: `https://${id}-node.example`,
}))
const mockAnnounced = []
/** Metadata files that cannot be read right now. */
const mockUnreadable = new Set()

jest.mock('@src/lib/mongodb', () => {
  const client = {
    db: (dbName) => ({
      collection: (name) =>
        new Proxy({}, {
          get(_target, prop) {
            const collection = mockMongo.collection(dbName, name)
            return typeof collection[prop] === 'function' ? collection[prop].bind(collection) : collection[prop]
          },
        }),
    }),
  }
  return { __esModule: true, default: Promise.resolve(client), getSyncClientPromise: async () => client }
})
jest.mock('@src/utils/config', () => ({
  getAllServers: () => mockServers,
  getServer: (id) => mockServers.find((server) => server.id === id),
  multiServerHandler: { getHandler: (id) => ({ createFullURL: (path) => `https://${id}.example${path}` }) },
}))
jest.mock('@src/utils/sync/run/manifestSource', () => ({
  ...jest.requireActual('@src/utils/sync/run/manifestSource'),
  fetchManifest: (...args) => mockProcessor.fetchManifest(...args),
  fetchEntries: (...args) => mockProcessor.fetchEntries(...args),
}))
jest.mock('@src/utils/sync/core/ResourceManager', () => ({
  ResourceManager: {
    getInstance: () => ({ config: { syncConcurrency: 1, httpConcurrency: 1 }, dbWriteLimitFor: () => (fn) => fn() }),
  },
  getResourceManager: () => ({}),
}))
jest.mock('p-limit', () => () => (fn) => fn())
jest.mock('@src/lib/logger', () => ({
  createLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
  logError: () => {},
}))
jest.mock('@opentelemetry/api', () => {
  const span = new Proxy({}, { get: () => () => {} })
  return { trace: { getTracer: () => ({ startActiveSpan: (_name, fn) => fn(span) }) } }
})
jest.mock('@src/lib/httpHelper', () => ({ httpGet: jest.fn(async (url) => ({ data: `blurhash-of:${url}`, headers: {} })) }))
jest.mock('@src/utils/cache/postSyncRevalidation', () => ({ requestMediaRevalidation: jest.fn(async () => {}) }))
jest.mock('@src/utils/flatDatabaseUtils', () => ({ generateNormalizedVideoId: (url) => `nid:${url}` }))
jest.mock('@src/utils/sync/infrastructure/fileSystem/fetchFile', () => ({
  // An episode's metadata file is written in its folder, and numbered as the folder is.
  fetchMetadataMultiServer: jest.fn(async (serverId, url, type) => {
    if (!url) return {}
    if (type === 'blurhash') return `blurhash-of:${url}`
    if (mockUnreadable.has(url)) throw new Error(`fetch failed: ${url}`)
    const [, , folder, season, file] = decodeURIComponent(url).split('/')
    const episode = file?.match(/^E(\d+)_metadata/)
    if (episode) return { episode_number: Number(episode[1]), season_number: Number(season.match(/\d+/)[0]), name: `${folder} ${Number(episode[1])}` }
    return { id: folder.length, name: folder, seasons: [{ season_number: 1, name: 'One' }, { season_number: 2, name: 'Two' }] }
  }),
}))
jest.mock('@src/utils/notifications/MediaNotificationOrchestrator', () => ({
  MediaNotificationOrchestrator: {
    composeNewContentNotices: ({ movies, episodes }) => (movies.length + episodes.length > 0 ? [{ episodes }] : []),
    deliverNewContentNotices: async (notices) => {
      for (const { episodes } of notices) mockAnnounced.push(...episodes.map((e) => `${e.originalTitle} S${e.seasonNumber}E${e.episodeNumber}`))
      return { recipients: 1, notices: notices.length, inserted: notices.length, alreadyThere: 0 }
    },
  },
}))
jest.mock('@src/utils/sync/run/dropTitleHashes', () => ({ dropTitleHashesOnce: jest.fn(async () => ({ applied: false })) }))
jest.mock('@src/utils/watchHistory/migrate', () => ({ migratePlaybackStatusIfNeeded: jest.fn(async () => {}) }))
jest.mock('@src/utils/sync/run/validateWatchHistory', () => ({
  validateWatchHistory: jest.fn(async () => ({})),
  validateWatchHistoryIfDue: jest.fn(async () => null),
}))

const { fetchSyncTick, syncAllServers } = require('@src/utils/sync/run/syncAllServers')
const { getSyncLockHolder } = require('@src/utils/sync/run/runState')
const { EpisodeRepository } = require('@src/utils/sync/infrastructure/database/EpisodeRepository')
const { EpisodeSyncService } = require('@src/utils/sync/domain/tv/EpisodeSyncService')

// ---------------------------------------------------------------- libraries

const pad = (n) => String(n).padStart(2, '0')

/** A video every browser plays: only episodes a list would show can be news. */
const video = (url) => ({ videoURL: url, sources: [{ url, container: 'mp4', isPrimary: true }] })

/** Season 1 of a folder, with two episodes, published as season `as`. */
function season(folder, as = 1, mid = folder) {
  const dir = `/tv/${encodeURIComponent(folder)}/Season%201`
  const keys = [1, 2].map((n) => [`S${pad(as)}E${pad(n)}`, n])
  return {
    seasonNumber: as,
    season_poster: `${dir}/season_poster.jpg?hash=1`,
    episodes: Object.fromEntries(keys.map(([key, n]) => [key, {
      ...video(`${dir}/${n}.mp4`),
      mediaLastModified: '2024-01-01T00:00:00.000Z',
      episodeNumber: n,
      thumbnail: `${dir}/${n}.jpg?hash=1`,
      metadata: `${dir}/E${pad(n)}_metadata.json?hash=1`,
      mediaIdentity: { id: `mid:${mid}:s01e0${n}`, scheme: 'mid', firstSeen: '2025-05-05T00:00:00.000Z' },
    }])),
    lengths: Object.fromEntries(keys.map(([key, n]) => [key, 1000 * n])),
    dimensions: Object.fromEntries(keys.map(([key]) => [key, '1920x1080'])),
  }
}
const show = (folder, seasons) => ({
  metadata: `/tv/${encodeURIComponent(folder)}/metadata.json?hash=${Object.keys(seasons).length}`,
  poster: `/tv/${encodeURIComponent(folder)}/show_poster.jpg?hash=1`,
  mediaIdentity: { id: `mid:${folder}`, scheme: 'mid', firstSeen: '2025-05-05T00:00:00.000Z' },
  seasons,
})
const apart = () => ({ Tides: show('Tides', { 'Season 1': season('Tides') }), 'Tides Again': show('Tides Again', { 'Season 1': season('Tides Again') }) })
const together = () => ({ Tides: show('Tides', { 'Season 1': season('Tides'), 'Season 2': season('Tides Again', 2) }) })

// ---------------------------------------------------------------- runs

const docs = (name) => mockMongo.collection('Media', name).docs
const episodes = () => docs('FlatEpisodes')
const showOf = (episode) => docs('FlatTVShows').find((d) => String(d._id) === String(episode.showId))?.originalTitle
const places = () => episodes().map((e) => `${showOf(e)} S${e.seasonNumber}E${e.episodeNumber} ${e.mediaId}`).sort()
const byId = (mediaId) => episodes().find((e) => e.mediaId === mediaId)

/** One run over the libraries the servers serve now (B's is empty unless given). */
async function sync(libraries, { only = null, allowSkip = false } = {}) {
  for (const { id } of mockServers) {
    const served = mockProcessor.serve(id, JSON.parse(JSON.stringify({ movies: {}, tv: libraries[id] ?? {} })))
    served.down = only !== null && !only.includes(id)
  }
  const tick = await fetchSyncTick({ allowSkip })
  const result = tick.skipped ? null : await syncAllServers(tick, {})
  for (let i = 0; i < 5000 && getSyncLockHolder(); i++) await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setTimeout(resolve, 3))
  return result
}

const LONG_AGO = '2023-02-02T00:00:00.000Z'
/** What only the document knows about the second show's first episode. */
const REMEMBERED = {
  initialDiscoveryDate: LONG_AGO, createdAt: LONG_AGO,
  title: 'What the admin called it', lockedFields: { title: true }, manualFields: { title: true },
}

/** The same, as the driver hands it out. */
const REMEMBERED_AS_READ = { ...REMEMBERED, initialDiscoveryDate: new Date(LONG_AGO), createdAt: new Date(LONG_AGO) }

beforeEach(async () => {
  mockMongo = createMemoryMongo()
  globalThis.__syncTickState = null
  globalThis.__dataMigrations = undefined
  mockUnreadable.clear()
  for (const method of ['log', 'warn', 'info', 'error']) jest.spyOn(console, method).mockImplementation(() => {})
  // A run that adds a show is not complete (pre-tag could not know its
  // episodes); the second is, and starts the announced-titles set.
  await sync({ A: apart() })
  await sync({ A: apart() })
  expect(docs('AnnouncedTitles')).toHaveLength(8)
  mockAnnounced.length = 0
  Object.assign(byId('mid:Tides Again:s01e01'), REMEMBERED)
})
afterEach(() => jest.restoreAllMocks())

describe('a season that is published with another show', () => {
  it('moves there, and the show it left goes', async () => {
    await sync({ A: together() })

    expect(docs('FlatTVShows').map((d) => d.originalTitle)).toEqual(['Tides'])
    expect(places()).toEqual([
      'Tides S1E1 mid:Tides:s01e01', 'Tides S1E2 mid:Tides:s01e02',
      'Tides S2E1 mid:Tides Again:s01e01', 'Tides S2E2 mid:Tides Again:s01e02',
    ])
    expect(docs('FlatSeasons').map((d) => d.seasonNumber).sort()).toEqual([1, 2])
    const season2 = docs('FlatSeasons').find((d) => d.seasonNumber === 2)
    expect(byId('mid:Tides Again:s01e02')).toMatchObject({
      originalTitle: 'Tides', showTitle: 'Tides', seasonId: season2._id,
      videoURL: 'https://A.example/tv/Tides%20Again/Season%201/2.mp4',
      metadata: { season_number: 2, episode_number: 2, name: 'Tides Again 2' },
    })
  })

  it('keeps when each episode came, and what an admin wrote and locked', async () => {
    await sync({ A: together() })
    expect(byId('mid:Tides Again:s01e01')).toMatchObject(REMEMBERED)
  })

  it('is stored whole before the pass goes over it, so a pass that fails then leaves nothing half done', async () => {
    const old = byId('mid:Tides Again:s01e01')
    const write = jest.spyOn(EpisodeRepository.prototype, 'smartBulkUpsert')
    await sync({ A: together() })

    const copy = write.mock.calls.flatMap(([ops]) => ops).find((op) => op.merged.mediaId === old.mediaId)
    const season2 = docs('FlatSeasons').find((d) => d.seasonNumber === 2)
    expect(copy).toMatchObject({ existing: null, merged: { ...REMEMBERED_AS_READ, seasonNumber: 2, episodeNumber: 1, originalTitle: 'Tides' } })
    expect(String(copy.merged.seasonId)).toBe(String(season2._id))
    expect(copy.merged).not.toHaveProperty('_id')
    expect(copy.merged).not.toHaveProperty('syncGates')
  })

  it('counts as a change to the show, not as a new document', async () => {
    const pass = jest.spyOn(EpisodeSyncService.prototype, 'syncSeason')
    await sync({ A: together() })
    const results = (await Promise.all(pass.mock.results.map((r) => r.value))).flat()
    const moved = results.filter((r) => r.metadata?.seasonNumber === 2)
    expect(moved.map((r) => r.metadata.documentChanged)).toEqual([true, true])
    expect(moved.some((r) => r.metadata.created)).toBe(false)
  })

  it('takes the document that was in the library longest when several have the episode', async () => {
    const { lockedFields: _locked, manualFields: _manual, ...plain } = byId('mid:Tides Again:s01e01')
    episodes().unshift({ ...plain, _id: 'a later copy', seasonNumber: 9, title: 'Later', initialDiscoveryDate: '2025-05-05T00:00:00.000Z' })
    await sync({ A: together() })
    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ seasonNumber: 2, ...REMEMBERED })
  })

  it('is no news: nobody is told of new episodes, and none count as added', async () => {
    const result = await sync({ A: together() })
    expect(mockAnnounced).toEqual([])
    expect(result.added).toEqual({ movies: 0, shows: 0, episodes: 0 })
  })

  it('settles: the next pass over everything changes nothing', async () => {
    await sync({ A: together() })
    const before = JSON.stringify(episodes().map(({ syncRunId: _run, lastSynced: _at, ...doc }) => doc))
    const look = jest.spyOn(EpisodeRepository.prototype, 'findByMediaIds')
    const changed = together()
    changed.Tides.metadata = '/tv/Tides/metadata.json?hash=9' // so that the show is not passed over
    await sync({ A: changed })
    expect(look).not.toHaveBeenCalled()
    expect(JSON.stringify(episodes().map(({ syncRunId: _run, lastSynced: _at, ...doc }) => doc))).toBe(before)
  })

  it('is picked up by a webhook tick, which passes over what changed only', async () => {
    await sync({ A: together() }, { allowSkip: true })
    expect(places()).toHaveLength(4)
    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ seasonNumber: 2, ...REMEMBERED })
  })

  it('goes back with everything it had when the shows are taken apart again', async () => {
    await sync({ A: together() })
    await sync({ A: apart() })
    await sync({ A: apart() }) // the run after a new show's first removes what is left
    expect(places()).toEqual([
      'Tides Again S1E1 mid:Tides Again:s01e01', 'Tides Again S1E2 mid:Tides Again:s01e02',
      'Tides S1E1 mid:Tides:s01e01', 'Tides S1E2 mid:Tides:s01e02',
    ])
    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ ...REMEMBERED, metadata: { season_number: 1 } })
    expect(mockAnnounced).toEqual([])
  })

  it('has the right numbers even while its metadata cannot be read, and reads it later', async () => {
    mockUnreadable.add('/tv/Tides%20Again/Season%201/E01_metadata.json?hash=1')
    await sync({ A: together() })
    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ seasonNumber: 2, metadata: { season_number: 2, name: 'Tides Again 1' } })
    expect(byId('mid:Tides Again:s01e01').syncGates ?? {}).toEqual({})
    mockUnreadable.clear()
    await sync({ A: together() })
    expect(Object.keys(byId('mid:Tides Again:s01e01').syncGates)).toEqual(['A'])
  })

  it('a new episode among them is new', async () => {
    const library = together()
    library.Tides.seasons['Season 2'].episodes.S02E03 = {
      ...library.Tides.seasons['Season 2'].episodes.S02E02, episodeNumber: 3,
      ...video('/tv/Tides%20Again/Season%201/3.mp4'), mediaIdentity: { id: 'mid:Tides Again:s01e03', scheme: 'mid', firstSeen: null },
    }
    const result = await sync({ A: library })
    expect(mockAnnounced).toEqual(['Tides S2E3'])
    expect(result.added.episodes).toBe(1)
  })
})

describe('two servers', () => {
  it('that disagree each keep their own show, and nothing moves back and forth', async () => {
    const libraries = { A: together(), B: { 'Tides Again': show('Tides Again', { 'Season 1': season('Tides Again') }) } }
    await sync(libraries)
    await sync(libraries)
    const ids = () => episodes().map((e) => `${e._id} ${showOf(e)} S${e.seasonNumber}E${e.episodeNumber}`).sort()
    const first = ids()
    expect(first).toHaveLength(6)
    await sync(libraries)
    expect(ids()).toEqual(first)
  })

  it('a server that is down takes nothing away', async () => {
    await sync({ A: together(), B: {} }, { only: ['B'] })
    expect(places()).toHaveLength(4)
    expect(byId('mid:Tides Again:s01e01')).toMatchObject(REMEMBERED)
  })
})

describe('a show whose folder was renamed', () => {
  it('keeps when its episodes came, and what an admin wrote and locked', async () => {
    const library = apart()
    delete library['Tides Again']
    library['Tides Again (2011)'] = show('Tides Again (2011)', { 'Season 1': season('Tides Again (2011)', 1, 'Tides Again') })
    await sync({ A: library })
    expect(docs('FlatTVShows').map((d) => d.originalTitle).sort()).toEqual(['Tides', 'Tides Again (2011)'])
    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ ...REMEMBERED, originalTitle: 'Tides Again (2011)', seasonNumber: 1 })
    expect(mockAnnounced).toEqual([])
  })
})
