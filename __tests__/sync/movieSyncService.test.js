/**
 * @jest-environment node
 *
 * MovieSyncService runs the movie's steps (metadata, artwork, video, the
 * blurhash retry), merges their write plans and makes one write. These cases
 * pin what the service itself decides: it reads the stored movie once, the
 * fields normalization heals are written only with a step's write (which
 * each step's plan says by stamping lastSynced), and the metadata step's plan
 * never names the display title.
 */

const mockServers = { A: { id: 'A', priority: 1 }, B: { id: 'B', priority: 2 } }

jest.mock('@src/utils/sync/core/ResourceManager', () => ({
  ResourceManager: { getInstance: () => ({ throttleHttp: (fn) => fn() }) },
  getResourceManager: () => ({}),
}))
jest.mock('@src/lib/httpHelper', () => ({ httpGet: jest.fn() }))
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({}) }))
const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
jest.mock('@src/lib/logger', () => ({
  createLogger: () => mockLog,
  logError: jest.fn(),
}))
jest.mock('@src/utils/config', () => ({
  getServer: (id) => mockServers[id],
  multiServerHandler: {},
}))
jest.mock('@src/utils/sync/infrastructure/fileSystem/fetchFile', () => ({
  fetchMetadataMultiServer: jest.fn(),
}))

const { MovieSyncService, movieSyncGate } = require('@src/utils/sync/domain/movies/MovieSyncService')
const { syncMovieMetadata } = require('@src/utils/sync/domain/movies/metadata')
const { syncMovieArtwork, retryMovieBlurhashes } = require('@src/utils/sync/domain/movies/artwork')
const { syncMovieVideo } = require('@src/utils/sync/domain/movies/video')
const { buildWithResources } = require('@src/utils/sync/infrastructure/fileSystem/prefetch')
const { fetchMetadataMultiServer } = require('@src/utils/sync/infrastructure/fileSystem/fetchFile')
const { httpGet } = require('@src/lib/httpHelper')
const { collectFieldAvailability } = require('@src/utils/sync/run/availability')

const KEY = 'Film (2020)'
const FOLDER = `/movies/${encodeURIComponent(KEY)}`
const A_POSTER = `https://A.example${FOLDER}/poster.jpg?hash=p1`

/** A folder with a poster and its blurhash, and nothing else. */
const posterOnly = () => ({
  urls: { poster: `${FOLDER}/poster.jpg?hash=p1`, posterBlurhash: `${FOLDER}/poster.jpg.blurhash` },
})

/** A stored movie that already holds the poster, with no type (an old document). It has no video, and says since when. */
const storedWithoutType = () => ({
  _id: 'm1',
  originalTitle: KEY,
  title: KEY,
  titleSource: 'A',
  originalTitleSource: 'A',
  createdAt: new Date('2020-01-01T00:00:00.000Z'),
  initialDiscoveryDate: new Date('2020-01-01T00:00:00.000Z'),
  initialDiscoveryServer: 'A',
  withoutVideoSince: new Date('2020-01-01T00:00:00.000Z'),
  metadata: {},
  posterURL: A_POSTER,
  posterSource: 'A',
})

/** The parts of server A's pass over `payload` (core/types). */
const partsFor = (payload, { forceSync = false, cleanup } = {}) => {
  const fieldAvailability = { movies: { [KEY]: {} }, tv: {} }
  collectFieldAvailability(payload, '', 'A', fieldAvailability.movies[KEY])
  return {
    run: {
      serverConfig: { ...mockServers.A, baseUrl: 'https://A.example', prefix: '', enabled: true },
      forceSync,
      allEnabledServersProbed: true,
      ...(cleanup ? { cleanup } : {}),
    },
    availability: { fieldAvailability },
    caches: {},
  }
}

/** Server A's pass over `payload`. */
const syncOver = (repository, payload, options) =>
  new MovieSyncService(repository).syncMovie(KEY, payload, partsFor(payload, options))

/** One step run as the service runs it: through the prefetch step, which fetches the files it reads. */
const runStep = (step, ...args) => buildWithResources((resources) => step(...args, resources), { mediaType: 'movie', title: KEY })

const repositoryOver = (stored) => ({
  findByOriginalTitle: jest.fn(async () => (stored ? structuredClone(stored) : null)),
  upsert: jest.fn(async () => {}),
  smartUpsert: jest.fn(async () => {}),
})

beforeAll(() => {
  for (const method of ['log', 'warn', 'info', 'debug', 'error']) {
    jest.spyOn(console, method).mockImplementation(() => {})
  }
})
beforeEach(() => {
  httpGet.mockReset()
  httpGet.mockImplementation(async (url) => ({ data: `first-of:${url}`, headers: { 'content-type': 'text/plain' } }))
  fetchMetadataMultiServer.mockReset()
  fetchMetadataMultiServer.mockImplementation(async (serverId, path) => `retry-of:${serverId}${path}`)
})

describe('the stored movie', () => {
  it('is read once by a pass, whether it is skipped, run or forced', async () => {
    const payload = posterOnly()
    const parts = partsFor(payload)
    const gated = { ...storedWithoutType(), type: 'movie', syncGates: { A: movieSyncGate(payload, parts.availability.fieldAvailability, KEY) } }

    // A document with no video that does not say since when: one from before
    // that stamp existed. Its gate does not skip the pass that owes it the stamp.
    const { withoutVideoSince: _since, ...gatedUnstamped } = gated

    for (const [stored, forceSync, expected] of [
      [gated, false, ['skipped']],
      [storedWithoutType(), false, ['skipped', 'completed', 'skipped', 'skipped', 'skipped']],
      [gated, true, ['skipped', 'completed', 'skipped', 'skipped', 'skipped']],
      [gatedUnstamped, false, ['skipped', 'completed', 'completed', 'skipped', 'skipped']],
      // A new document: the video step dates the gap it starts with
      [null, false, ['skipped', 'completed', 'completed', 'skipped', 'skipped']],
    ]) {
      const repository = repositoryOver(stored)
      const results = await syncOver(repository, payload, { forceSync })
      expect(results.map((r) => r.status)).toEqual(expected)
      expect(repository.findByOriginalTitle).toHaveBeenCalledTimes(1)
      expect(repository.findByOriginalTitle).toHaveBeenCalledWith(KEY)
    }
  })
})

describe('the fields normalization heals', () => {
  it('are written with a step\'s write', async () => {
    const repository = repositoryOver(storedWithoutType())
    await syncOver(repository, posterOnly())

    // The artwork step wrote the poster's blurhash, so the missing type goes with it.
    const [written] = repository.smartUpsert.mock.calls[0]
    expect(written).toMatchObject({ type: 'movie', posterBlurhash: expect.stringContaining('first-of:'), posterBlurhashSource: 'A' })
    expect(written.lastSynced).toEqual(expect.any(Date))
  })

  it('are not written when only the blurhash retry writes', async () => {
    httpGet.mockRejectedValue(new Error('timeout of 3000ms exceeded'))
    const repository = repositoryOver(storedWithoutType())
    const results = await syncOver(repository, posterOnly())

    expect(results.map((r) => [r.operation, r.status])).toEqual([
      ['metadata', 'skipped'],
      ['assets', 'skipped'],
      ['content', 'skipped'],
      ['blurhash', 'completed'],
      ['credits', 'skipped'],
    ])
    const [written, existing, options] = repository.smartUpsert.mock.calls[0]
    expect(written).toEqual({
      ...existing,
      posterBlurhash: `retry-of:A${FOLDER}/poster.jpg.blurhash`,
      posterBlurhashSource: 'A',
      syncGates: { A: expect.any(String) },
    })
    expect(written).not.toHaveProperty('type')
    expect(options).toEqual({ unset: [] })
  })
})

describe('the metadata step', () => {
  it('never names the display title, and completes on a successful fetch even when nothing changed', async () => {
    const payload = { urls: { metadata: `${FOLDER}/metadata.json` } }
    fetchMetadataMultiServer.mockImplementation(async () => ({ title: 'Film Title', overview: 'x' }))
    const movie = {
      originalTitle: KEY,
      title: KEY,
      metadata: { title: 'Film Title', overview: 'x' },
      metadataSource: 'A',
      syncVersion: '2.1',
    }

    const { plan, result } = await runStep(syncMovieMetadata, { originalTitle: KEY, movie, payload, ...partsFor(payload) })

    expect(plan.set).toEqual({ lastSynced: expect.any(Date) })
    expect(plan.set).not.toHaveProperty('title')
    expect(plan.set).not.toHaveProperty('titleSource')
    expect(result).toMatchObject({ status: 'completed', changes: [] })
    expect(plan.incomplete).toBe(false)
  })
})

describe('the metadata change key (the hash on the payload’s metadata URL)', () => {
  const { metadataChangeKey } = require('@src/utils/sync/domain/movies/metadata')
  const HEX = 'a'.repeat(32) + '0123456789abcdef'.repeat(2)

  it.each([
    ['present', `${FOLDER}/metadata.json?hash=${HEX}`, HEX],
    ['absent', `${FOLDER}/metadata.json`, undefined],
    ['empty', `${FOLDER}/metadata.json?hash=`, undefined],
    ['after another parameter, percent-encoded', `${FOLDER}/metadata.json?v=2&hash=abc%2B1`, 'abc+1'],
    ['on an absolute URL', `https://A.example${FOLDER}/metadata.json?hash=h1`, 'h1'],
    // The folder name's own `&hash=` and `#` are encoded: part of the path, not the query
    ['under an encoded folder name', `/movies/Caf%C3%A9%20%26hash%3Dx%20%232%20(2001)/metadata.json?hash=${HEX}`, HEX],
    ['only in an encoded folder name', '/movies/Caf%C3%A9%20%3Fhash%3Dx%20(2001)/metadata.json', undefined],
    ['in a parameter that only ends in hash', `${FOLDER}/metadata.json?myhash=h0&hash=h1`, 'h1'],
    ['after a fragment', `${FOLDER}/metadata.json#hash=h1`, undefined],
  ])('is read from a URL with the hash %s', (_label, url, key) => {
    expect(metadataChangeKey(url)).toBe(key)
  })

  it.each([[undefined], [null], [''], [42]])('is undefined for a metadata path of %p', (path) => {
    expect(metadataChangeKey(path)).toBeUndefined()
  })

  const ownMetadata = (metadataHash) => ({
    originalTitle: KEY,
    title: KEY,
    metadata: { title: 'Film Title', overview: 'x' },
    metadataSource: 'A',
    metadataHash,
    syncVersion: '2.1',
  })
  const step = (metadata, movie) => {
    const payload = { urls: { metadata } }
    return runStep(syncMovieMetadata, { originalTitle: KEY, movie, payload, ...partsFor(payload) })
  }

  it('skips the fetch when the URL’s hash is the stored one', async () => {
    fetchMetadataMultiServer.mockClear()
    const { result } = await step(`${FOLDER}/metadata.json?hash=${HEX}`, ownMetadata(HEX))
    expect(result).toMatchObject({ status: 'skipped' })
    expect(fetchMetadataMultiServer).not.toHaveBeenCalled()
  })

  it('fetches, and stores the new key, when the URL’s hash differs', async () => {
    fetchMetadataMultiServer.mockClear()
    fetchMetadataMultiServer.mockImplementation(async () => ({ title: 'Film Title', overview: 'x' }))
    const { plan } = await step(`${FOLDER}/metadata.json?hash=${HEX}`, ownMetadata('an-older-key'))
    expect(fetchMetadataMultiServer).toHaveBeenCalledTimes(1)
    expect(plan.set.metadataHash).toBe(HEX)
  })

  it('fetches, and stores no key, when the URL has no hash, as for a movie the hash list did not name', async () => {
    fetchMetadataMultiServer.mockClear()
    fetchMetadataMultiServer.mockImplementation(async () => ({ title: 'Film Title', overview: 'y' }))
    const { plan } = await step(`${FOLDER}/metadata.json`, ownMetadata(HEX))
    expect(fetchMetadataMultiServer).toHaveBeenCalledTimes(1)
    expect(plan.set.metadata).toEqual({ title: 'Film Title', overview: 'y' })
    expect(plan.set).not.toHaveProperty('metadataHash')
  })
})

describe('whether each step writes the movie (core/writePlan writesDocument)', () => {
  // True exactly when the step's plan stamps lastSynced: the service writes
  // the healed fields with such a step's write, and with no other.
  const { writesDocument } = require('@src/utils/sync/core/writePlan')
  const outcomeOf = async (step, payload, movie) => runStep(step, { originalTitle: KEY, movie: { originalTitle: KEY, title: KEY, ...movie }, payload, ...partsFor(payload) })
  const agrees = (outcome) => expect(writesDocument(outcome.plan)).toBe(Object.prototype.hasOwnProperty.call(outcome.plan.set, 'lastSynced'))

  it('is true for the metadata step when it fetched the metadata, and not when it did not', async () => {
    fetchMetadataMultiServer.mockImplementation(async () => ({ title: 'Film Title' }))
    const fetched = await outcomeOf(syncMovieMetadata, { urls: { metadata: `${FOLDER}/metadata.json` } }, {})
    expect(writesDocument(fetched.plan)).toBe(true)
    agrees(fetched)

    const notOwner = await outcomeOf(syncMovieMetadata, posterOnly(), {})
    expect(writesDocument(notOwner.plan)).toBe(false)
    agrees(notOwner)
  })

  it('is true for the artwork step when it changes an image, and not when nothing changes', async () => {
    const changed = await outcomeOf(syncMovieArtwork, posterOnly(), {})
    expect(writesDocument(changed.plan)).toBe(true)
    agrees(changed)

    const unchanged = await outcomeOf(syncMovieArtwork, { urls: {} }, {})
    expect(writesDocument(unchanged.plan)).toBe(false)
    agrees(unchanged)
  })

  it('is true for the video step when it changes the video, and not when nothing changes', async () => {
    const payload = { fileNames: ['Film.mkv'], urls: { mp4: `${FOLDER}/Film.mkv` } }
    const changed = await outcomeOf(syncMovieVideo, payload, {})
    expect(writesDocument(changed.plan)).toBe(true)
    agrees(changed)

    // A movie with no video that says since when: nothing to write
    const unchanged = await outcomeOf(syncMovieVideo, { urls: {} }, { withoutVideoSince: new Date('2020-01-01T00:00:00.000Z') })
    expect(writesDocument(unchanged.plan)).toBe(false)
    agrees(unchanged)

    // One that does not say: the step dates the gap (core/discovery.ts, videoAbsence)
    const undated = await outcomeOf(syncMovieVideo, { urls: {} }, {})
    expect(undated.plan.set.withoutVideoSince).toBeInstanceOf(Date)
    expect(writesDocument(undated.plan)).toBe(true)
    agrees(undated)
  })

  it('is never true for the blurhash retry, even when it writes a blurhash', async () => {
    httpGet.mockRejectedValue(new Error('timeout of 3000ms exceeded'))
    const artwork = await outcomeOf(syncMovieArtwork, posterOnly(), storedWithoutType())
    expect(artwork.retries).toHaveLength(1)
    const retry = await runStep(retryMovieBlurhashes, { originalTitle: KEY, run: partsFor(posterOnly()).run }, artwork.retries)

    expect(retry.plan.set).toHaveProperty('posterBlurhash')
    expect(writesDocument(retry.plan)).toBe(false)
    agrees(retry)
  })
})

describe('the field-absence cleanup plan (core/writePlan cleanupWritePlan)', () => {
  // The poster is stored, and no server reports one any more.
  const stored = () => ({ ...storedWithoutType(), type: 'movie', syncGates: { A: 'stale' } })
  const cleanup = (allEnabledServersProbed) => ({ enabled: true, mode: 'enforce', maxFieldsPerEntity: 5, allEnabledServersProbed })

  it('removes what no server reports, and stamps the gate', async () => {
    const repository = repositoryOver(stored())
    await syncOver(repository, { urls: {} }, { cleanup: cleanup(true) })

    const [written, , options] = repository.smartUpsert.mock.calls[0]
    expect(options.unset).toEqual(expect.arrayContaining(['posterURL', 'posterSource']))
    expect(written.syncGates?.A).toEqual(expect.any(String))
    expect(written.syncGates?.A).not.toBe('stale')
  })

  it('holds a removal back when not every server answered, and leaves the gate open', async () => {
    const repository = repositoryOver(stored())
    await syncOver(repository, { urls: {} }, { cleanup: cleanup(false) })

    const [written, , options] = repository.smartUpsert.mock.calls[0]
    expect(options.unset).toEqual([])
    expect(written.posterURL).toBe(A_POSTER)
    expect(written.syncGates?.A).toBeUndefined()
  })
})

describe('the field-absence cleanup log', () => {
  const enforce = { enabled: true, mode: 'enforce', maxFieldsPerEntity: 5, allEnabledServersProbed: true }
  const cleanupLog = () => mockLog.info.mock.calls.find(([, message]) => message === 'field-absence cleanup (enforce)')

  beforeEach(() => mockLog.info.mockClear())

  it('names the stored display title', async () => {
    // The poster is stored, and no server reports one any more.
    const repository = repositoryOver({ ...storedWithoutType(), type: 'movie', title: 'Film Title' })
    await syncOver(repository, { urls: {} }, { cleanup: enforce })

    expect(cleanupLog()[0]).toMatchObject({ title: 'Film Title', originalTitle: KEY, fields: ['posterURL', 'posterSource'] })
  })

  it('falls back to the folder name when the stored movie has no title', async () => {
    const { title: _title, ...untitled } = storedWithoutType()
    const repository = repositoryOver({ ...untitled, type: 'movie' })
    await syncOver(repository, { urls: {} }, { cleanup: enforce })

    expect(cleanupLog()[0]).toMatchObject({ title: KEY, originalTitle: KEY })
  })
})
