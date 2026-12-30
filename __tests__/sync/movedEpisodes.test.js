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
const { TVShowRepository } = require('@src/utils/sync/infrastructure/database/TVShowRepository')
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

describe('a season number that stands for another season now', () => {
  const OTHER = { ...REMEMBERED, title: 'Another title', initialDiscoveryDate: '2022-01-01T00:00:00.000Z' }
  const link = (folders) => show('Tides', { 'Season 1': season('Tides'), ...Object.fromEntries(folders.map((folder, i) => [`Season ${i + 2}`, season(folder, i + 2)])) })
  const own = (folder) => ({ [folder]: show(folder, { 'Season 1': season(folder) }) })
  /** Twice: the run after one that adds a show also removes what is left. */
  const settle = async (library) => { await sync({ A: library }); await sync({ A: library }) }

  // The shows are gone over in the order of their names: the one that gets its
  // season back before the show that had it, and after
  it.each([['Aground', 'Undertow'], ['Undertow', 'Aground']])('a corrected link (%s, then %s): each episode has its own document', async (wrong, right) => {
    await settle({ Tides: link([wrong]), ...own(right) })
    Object.assign(byId(`mid:${wrong}:s01e01`), REMEMBERED)
    Object.assign(byId(`mid:${right}:s01e01`), OTHER)

    await settle({ Tides: link([right]), ...own(wrong) })

    expect(places().filter((place) => !place.startsWith('Tides S1'))).toEqual([
      `Tides S2E1 mid:${right}:s01e01`, `Tides S2E2 mid:${right}:s01e02`,
      `${wrong} S1E1 mid:${wrong}:s01e01`, `${wrong} S1E2 mid:${wrong}:s01e02`,
    ].sort())
    expect(byId(`mid:${right}:s01e01`)).toMatchObject(OTHER)
    expect(byId(`mid:${wrong}:s01e01`)).toMatchObject(REMEMBERED)
    expect(byId(`mid:${right}:s01e02`)).not.toHaveProperty('lockedFields')
  })

  // The pass of the show whose link it is, or of the one that has its season back
  it.each([1, 2])('a corrected link loses nothing when lookup %i of the run fails', async (nth) => {
    await settle({ Tides: link(['Undertow']), ...own('Aground') })
    Object.assign(byId('mid:Undertow:s01e01'), REMEMBERED)
    const { findByMediaIds } = EpisodeRepository.prototype
    let lookups = 0
    const look = jest.spyOn(EpisodeRepository.prototype, 'findByMediaIds').mockImplementation(function (ids) {
      return ++lookups === nth ? Promise.reject(new Error('connection reset')) : findByMediaIds.call(this, ids)
    })
    await sync({ A: { Tides: link(['Aground']), ...own('Undertow') } })
    expect(look.mock.calls.length).toBeGreaterThanOrEqual(2)
    await settle({ Tides: link(['Aground']), ...own('Undertow') })
    expect(byId('mid:Undertow:s01e01')).toMatchObject({ seasonNumber: 1, ...REMEMBERED })
    expect(byId('mid:Aground:s01e01')).not.toHaveProperty('lockedFields')
  })

  it('a link changed back and forth keeps what was written in between', async () => {
    await settle({ Tides: link(['Undertow']), ...own('Aground') })
    await settle({ Tides: link(['Aground']), ...own('Undertow') })
    Object.assign(byId('mid:Undertow:s01e01'), REMEMBERED)
    await settle({ Tides: link(['Undertow']), ...own('Aground') })
    expect(byId('mid:Undertow:s01e01')).toMatchObject({ seasonNumber: 2, ...REMEMBERED })
  })

  it('two seasons that swap numbers keep their own', async () => {
    await settle({ Tides: link(['Aground', 'Undertow']) })
    Object.assign(byId('mid:Aground:s01e01'), REMEMBERED)
    Object.assign(byId('mid:Undertow:s01e01'), OTHER)
    await settle({ Tides: link(['Undertow', 'Aground']) })
    expect(byId('mid:Aground:s01e01')).toMatchObject({ seasonNumber: 3, ...REMEMBERED })
    expect(byId('mid:Undertow:s01e01')).toMatchObject({ seasonNumber: 2, ...OTHER })
    expect(places()).toHaveLength(6)
  })

  it('a season of the show itself starts clean, and the one it had goes back whole', async () => {
    await sync({ A: together() })
    const ownSeason = JSON.parse(JSON.stringify(season('Tides', 2, 'Tides two')).replaceAll('Season%201', 'Season%202'))
    const library = apart()
    library.Tides = show('Tides', { 'Season 1': season('Tides'), 'Season 2': ownSeason })
    await settle(library)
    expect(byId('mid:Tides two:s01e01')).toMatchObject({ seasonNumber: 2 })
    expect(byId('mid:Tides two:s01e01')).not.toHaveProperty('lockedFields')
    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ seasonNumber: 1, ...REMEMBERED })
  })

  it('a folder that lost its id file gets new ids, and its episodes keep their documents', async () => {
    const { _id } = byId('mid:Tides Again:s01e01')
    const library = apart()
    library['Tides Again'].seasons['Season 1'] = season('Tides Again', 1, 'new id')
    await settle(library)
    expect(byId('mid:new id:s01e01')).toMatchObject({ _id, ...REMEMBERED })
  })

  it('files that were moved to another folder keep their documents, whichever way they went', async () => {
    const sized = (seasonData) => {
      Object.values(seasonData.episodes).forEach((episode, i) => { episode.sources[0].size = 1000 + i })
      return seasonData
    }
    await settle({ Tides: show('Tides', { 'Season 1': season('Tides'), 'Season 2': sized(season('Tides Again', 2)) }) })
    const mine = Object.assign(byId('mid:Tides Again:s01e01'), REMEMBERED)

    const inside = JSON.parse(JSON.stringify(sized(season('Tides', 2, 'Tides two'))).replaceAll('Season%201', 'Season%202'))
    await settle({ Tides: show('Tides', { 'Season 1': season('Tides'), 'Season 2': inside }) })
    expect(byId('mid:Tides two:s01e01')).toMatchObject({ _id: mine._id, ...REMEMBERED })

    await settle({ Tides: show('Tides', { 'Season 1': season('Tides'), 'Season 2': sized(season('Undertow', 2)) }) })
    expect(byId('mid:Undertow:s01e01')).toMatchObject({ _id: mine._id, ...REMEMBERED })
  })

  it('a season keeps no title or poster an admin wrote for the one that had its number', async () => {
    await settle({ Tides: link(['Aground']), ...own('Undertow') })
    const season2 = () => docs('FlatSeasons').find((d) => d.seasonNumber === 2)
    const written = { title: 'The Grounding', posterURL: 'https://elsewhere.example/p.jpg', lockedFields: { title: true, posterURL: true }, manualFields: { title: true } }
    Object.assign(season2(), written)

    const same = link(['Aground'])
    same.metadata = '/tv/Tides/metadata.json?hash=9'
    await settle({ Tides: same, ...own('Undertow') })
    expect(season2()).toMatchObject(written)

    await sync({ A: { Tides: link(['Undertow']), ...own('Aground') } })
    expect(season2()).toMatchObject({ title: 'Two', posterURL: 'https://A.example/tv/Undertow/Season%201/season_poster.jpg?hash=1' })
    expect(season2()).not.toHaveProperty('lockedFields')
    expect(season2()).not.toHaveProperty('manualFields')
  })

  it('a season an admin made by hand stays theirs', async () => {
    await settle({ Tides: link(['Aground']), ...own('Undertow') })
    Object.assign(docs('FlatSeasons').find((d) => d.seasonNumber === 2), { manualEntry: true, title: 'Mine', lockedFields: { title: true } })
    await settle({ Tides: link(['Undertow']), ...own('Aground') })
    expect(docs('FlatSeasons').find((d) => d.seasonNumber === 2)).toMatchObject({ title: 'Mine', lockedFields: { title: true } })
  })

  it('a document that was set aside and found its place again is forgotten there', async () => {
    await settle({ Tides: link(['Aground', 'Undertow']) })
    await settle({ Tides: link(['Undertow', 'Aground']) })
    expect(places()).toHaveLength(6)
    expect(docs('EpisodesSetAside')).toEqual([])
  })

  it('an entry an admin made by hand keeps its document', async () => {
    await sync({ A: together() })
    const mine = byId('mid:Tides Again:s01e01')
    mine.manualEntry = true
    await settle({ Tides: link(['Undertow']) })
    expect(episodes().find((e) => e._id === mine._id)).toMatchObject({ manualEntry: true, lockedFields: { title: true } })
  })

  it('only the server whose file it is decides that', async () => {
    const libraries = { A: { Tides: link(['Aground']) }, B: { Tides: link(['Undertow']) } }
    await sync(libraries)
    await sync(libraries)
    Object.assign(byId('mid:Aground:s01e01'), REMEMBERED)
    const { _id } = byId('mid:Aground:s01e01')
    await sync(libraries)
    expect(byId('mid:Aground:s01e01')).toMatchObject({ _id, ...REMEMBERED })
    expect(places()).toHaveLength(4)
  })
})

describe('a run that fails before an episode has arrived', () => {
  const failOnce = {
    'the lookup by id': () => jest.spyOn(EpisodeRepository.prototype, 'findByMediaIds').mockRejectedValueOnce(new Error('connection reset')),
    'the copy': () => jest.spyOn(EpisodeRepository.prototype, 'smartBulkUpsert').mockRejectedValueOnce(new Error('connection reset')),
    'the write of the show it moves to': () => jest.spyOn(TVShowRepository.prototype, 'smartUpsert').mockRejectedValueOnce(new Error('connection reset')),
  }
  it.each(Object.keys(failOnce))('keeps the document for the next one: %s', async (what) => {
    const failing = failOnce[what]()
    await sync({ A: together() })
    expect(failing).toHaveBeenCalled()
    expect(places()).toContain('Tides Again S1E1 mid:Tides Again:s01e01')
    expect(byId('mid:Tides Again:s01e01')).toMatchObject(REMEMBERED)
    const from = docs('FlatTVShows').find((d) => d.originalTitle === 'Tides Again')
    expect(docs('FlatSeasons').filter((d) => String(d.showId) === String(from._id))).toHaveLength(1)

    await sync({ A: together() }, { allowSkip: true }) // the next webhook

    expect(byId('mid:Tides Again:s01e01')).toMatchObject({ seasonNumber: 2, ...REMEMBERED })
    expect(places()).toHaveLength(4)
    expect(docs('FlatTVShows').map((d) => d.originalTitle)).toEqual(['Tides'])
    expect(mockAnnounced).toEqual([])
  })

  it('holds up nothing else: a show that left the library goes', async () => {
    await sync({ A: { ...apart(), Shores: show('Shores', { 'Season 1': season('Shores') }) } })
    jest.spyOn(EpisodeRepository.prototype, 'findByMediaIds').mockRejectedValue(new Error('connection reset'))
    await sync({ A: together() })
    expect(docs('FlatTVShows').map((d) => d.originalTitle).sort()).toEqual(['Tides', 'Tides Again'])
    expect(places().some((place) => place.includes('Shores'))).toBe(false)
  })
})

describe('which shows wait', () => {
  const { showsWithWaitingEpisodes, listedEpisodeIds } = require('@src/utils/sync/run/waitingEpisodes')

  it('one that is about to go, whether or not its episodes were counted among those to go', async () => {
    const from = docs('FlatTVShows').find((d) => d.originalTitle === 'Tides Again')
    const args = { episodeOrphans: [], showOrphans: [from], listedIds: listedEpisodeIds({ A: { tv: together() } }) }
    const db = { collection: (name) => mockMongo.collection('Media', name) }
    expect((await showsWithWaitingEpisodes(db, args)).map(String)).toEqual([String(from._id)])
    expect(await showsWithWaitingEpisodes(db, { ...args, listedIds: listedEpisodeIds({ A: { tv: {} } }) })).toEqual([])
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

  describe('with files of their own for the same season', () => {
    const merged = () => ({ Tides: show('Tides', { 'Season 1': season('Tides'), 'Season 2': season('Aground', 2) }) })
    const linked = () => ({ Tides: show('Tides', { 'Season 1': season('Tides'), 'Season 2': season('Undertow', 2) }) })

    it('leave the first one its documents while it is down, and it finds them as they were', async () => {
      const libraries = { A: merged(), B: linked() }
      await sync(libraries)
      await sync(libraries)
      Object.assign(byId('mid:Aground:s01e01'), REMEMBERED)
      Object.assign(docs('FlatSeasons').find((d) => d.seasonNumber === 2), { title: 'Mine', lockedFields: { title: true } })
      const before = JSON.stringify(episodes().filter((e) => e.seasonNumber === 2))

      await sync(libraries, { only: ['B'] })
      await sync(libraries, { only: ['B'] })
      const { syncRunId: _run, ...held } = byId('mid:Aground:s01e01')
      expect(JSON.parse(before)[0]).toMatchObject(JSON.parse(JSON.stringify(held)))
      expect(docs('EpisodesSetAside')).toEqual([])
      expect(docs('FlatSeasons').find((d) => d.seasonNumber === 2)).toMatchObject({ title: 'Mine' })
      // The show is not done: B has yet to say what it says when all are there
      expect(docs('FlatTVShows')[0].syncGates ?? {}).not.toHaveProperty('B')

      await sync(libraries)
      expect(byId('mid:Aground:s01e01')).toMatchObject(REMEMBERED)
    })

    it('do not hold up the show the second one took its season from', async () => {
      await sync({ A: merged(), B: { Undertow: show('Undertow', { 'Season 1': season('Undertow') }) } })
      await sync({ A: merged(), B: { Undertow: show('Undertow', { 'Season 1': season('Undertow') }) } })
      expect(docs('FlatTVShows')).toHaveLength(2)
      await sync({ A: merged(), B: linked() })
      expect(docs('FlatTVShows').map((d) => d.originalTitle)).toEqual(['Tides'])
      expect(places()).toHaveLength(4)
    })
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
