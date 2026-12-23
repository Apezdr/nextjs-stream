/**
 * @jest-environment node
 *
 * Deleting a title's files (src/lib/adminLibrary/removal.ts), against a stand-in
 * for Radarr and Sonarr that behaves as they do: a delete is answered at once
 * and the folder goes later, or never, without a word.
 */
const mockRequest = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    request: (...args) => mockRequest(...args),
    isAxiosError: (error) => Boolean(error && error.isAxiosError),
    isCancel: (error) => Boolean(error && error.__CANCEL__),
  },
}))
jest.mock('server-only', () => ({}))
let mockLibrary = []
jest.mock('@src/lib/adminLibrary/titles', () => ({ listLibraryTitles: async () => mockLibrary }))
let mockStored = null
const mockRecord = jest.fn(async ({ service, detail }) => {
  mockStored = { _id: 'r1', service, detail: { ...detail } }
})
jest.mock('@src/lib/arr/requestLog', () => ({
  logArrActivity: (...args) => mockRecord(...args),
  findDelete: async (_kind, folder) => (mockStored?.detail.folder === folder ? mockStored : null),
  recordFolderGone: async (record) => {
    record.detail.folderGone = true
  },
}))

const { checkRemovals, removeTitle, watchTitle } = require('@src/lib/adminLibrary/removal')

const GB = 1e9
const ACTOR = { userId: 'admin-1', userName: 'An Admin' }
const daysAgo = (days) => Date.now() - days * 24 * 3600 * 1000

const title = (kind, name, over = {}) => ({
  key: `${kind}:${name}`, kind, id: `id-${name}`, tmdbId: 1, title: `${name}, shown`, originalTitle: name,
  bytes: 50 * GB, bytesByServer: { default: 50 * GB }, hours: 2, addedAt: daysAgo(400), lastWatchedAt: null,
  viewers: 0, onWatchlist: false, kept: false, deleted: false, rating: 6, votes: 10, notes: [], ...over,
})

/** What the stand-in services hold and do. Each test changes what it is about. */
let services
function resetServices() {
  services = {
    movies: [
      { id: 11, tmdbId: 1, path: '/media/movies/Heat', sizeOnDisk: 60 * GB },
      { id: 12, tmdbId: 2, path: '/media/movies/Other', sizeOnDisk: 5 * GB },
    ],
    series: [{ id: 21, tmdbId: 1, path: '/media/tv/Dark/', statistics: { sizeOnDisk: 90 * GB } }],
    folders: { '/media/movies/': ['Heat', 'Other'], '/media/tv/': ['Dark', 'Another'] },
    queue: [],
    recycleBin: '',
    /** 'later' | 'never' */
    folderGoes: 'later',
    fail: {}, // "DELETE /api/v3/movie/11" -> an error
    looksAfterDelete: 0,
    deleted: null,
  }
}

const deletes = () => mockRequest.mock.calls.map(([request]) => request).filter((request) => request.method === 'DELETE')

function answer({ method, url, params }) {
  const { pathname } = new URL(url)
  const failure = services.fail[`${method} ${pathname}`]
  if (failure) throw failure
  if (method === 'DELETE') {
    const id = Number(pathname.split('/').pop())
    const list = pathname.includes('/movie/') ? 'movies' : 'series'
    services.deleted = services[list].find((entry) => entry.id === id)
    services[list] = services[list].filter((entry) => entry.id !== id)
    return null
  }
  if (pathname === '/api/v3/movie') return services.movies
  if (pathname === '/api/v3/series') return services.series
  if (pathname === '/api/v3/config/mediamanagement') return { recycleBin: services.recycleBin }
  if (pathname === '/api/v3/queue/details') return services.queue.filter((item) => item.movieId === params.movieId || item.seriesId === params.seriesId)
  if (pathname === '/api/v3/filesystem') {
    let folders = services.folders[params.path] ?? []
    // Still there at the first look, gone at the second
    if (services.deleted && services.folderGoes === 'later' && ++services.looksAfterDelete > 1) {
      folders = folders.filter((name) => !services.deleted.path.replace(/\/$/, '').endsWith(`/${name}`))
    }
    return { parent: '/media/', directories: folders.map((name) => ({ type: 'folder', name, path: `${params.path}${name}/` })), files: [] }
  }
  throw new Error(`unexpected request ${method} ${pathname}`)
}

const axiosError = (over) => Object.assign(new Error('request failed'), { isAxiosError: true }, over)

/** Runs a delete to its end, through however long it watches for the folder. */
async function remove(key) {
  const running = removeTitle(key, ACTOR)
  await jest.advanceTimersByTimeAsync(60_000)
  return running
}

beforeEach(() => {
  jest.useFakeTimers()
  resetServices()
  mockLibrary = [title('movie', 'Heat'), title('tv', 'Dark')]
  mockRecord.mockClear()
  mockStored = null
  mockRequest.mockReset().mockImplementation(async (request) => {
    const body = answer(request)
    return { data: body === null ? '' : JSON.stringify(body) }
  })
  Object.assign(process.env, {
    RADARR_URL: 'http://radarr.test:7878', RADARR_API_KEY: 'r', SONARR_URL: 'http://sonarr.test:8989', SONARR_API_KEY: 's',
  })
})
afterEach(() => jest.useRealTimers())

describe('the check', () => {
  test('says what each delete frees, and deletes nothing', async () => {
    await expect(checkRemovals(['movie:Heat', 'tv:Dark'])).resolves.toEqual([
      { key: 'movie:Heat', title: 'Heat, shown', bytes: 60 * GB, problem: null, recycles: false },
      { key: 'tv:Dark', title: 'Dark, shown', bytes: 90 * GB, problem: null, recycles: false },
    ])
    expect(mockRequest.mock.calls.every(([request]) => request.method === 'GET')).toBe(true)
    expect(mockRecord).not.toHaveBeenCalled()
  })

  test('says when a recycling bin takes the files', async () => {
    services.recycleBin = '/media/bin'
    expect((await checkRemovals(['movie:Heat']))[0]).toMatchObject({ problem: null, recycles: true })
  })

  test('one service that does not answer leaves the other’s titles deletable', async () => {
    services.fail['GET /api/v3/movie'] = axiosError({ code: 'ECONNREFUSED' })
    const [movie, show] = await checkRemovals(['movie:Heat', 'tv:Dark'])
    expect(movie.problem).toBe('Radarr didn’t answer: the connection was refused.')
    expect(show.problem).toBeNull()
  })
})

describe('refuses to delete', () => {
  test.each([
    ['a title that left the library', () => { mockLibrary = [] }, 'It is no longer in the library.'],
    ['one already deleted', () => { mockLibrary = [title('movie', 'Heat', { deleted: true })] }, 'Its files are deleted, or being deleted right now.'],
    ['one kept since', () => { mockLibrary = [title('movie', 'Heat', { kept: true })] }, 'You keep it.'],
    ['one put on a watchlist since', () => { mockLibrary = [title('movie', 'Heat', { onWatchlist: true })] }, 'It is on a watchlist.'],
    ['one someone is watching', () => { mockLibrary = [title('movie', 'Heat', { lastWatchedAt: Date.now(), viewers: 1 })] }, 'Someone watched it in the last 6 months.'],
    ['a new one', () => { mockLibrary = [title('movie', 'Heat', { addedAt: daysAgo(10) })] }, 'It was added in the last 3 months.'],
    ['a folder Radarr has no title in', () => { services.movies[0].path = '/media/movies/Heat (1995)' }, 'Radarr doesn’t have a title in its folder. Delete the folder on the server by hand.'],
    ['a folder Radarr has another title in', () => { services.movies[0].tmdbId = 99 }, 'Radarr has another title in its folder. Settle which it is on the Identity page first.'],
    ['a folder two titles share', () => { services.movies[1].path = '/media/movies/Heat/' }, 'Radarr has another title in the same folder.'],
    ['a folder with another title’s folder in it', () => { services.movies[1].path = '/media/movies/Heat/Other' }, 'Radarr has another title in the same folder.'],
    ['a folder Radarr can’t see', () => { services.folders['/media/movies/'] = ['Other'] }, 'Radarr can’t see its folder.'],
    ['a title that is downloading', () => { services.queue = [{ movieId: 11, size: 10, sizeleft: 5 }] }, 'It is downloading right now. Cancel the download first, or wait for it.'],
    ['when Radarr is not set up', () => { delete process.env.RADARR_URL }, 'Radarr isn’t set up on this server.'],
    ['when the recycling bin setting can’t be read', () => { services.fail['GET /api/v3/config/mediamanagement'] = axiosError({ response: { status: 500 } }) }, 'Radarr didn’t answer: it returned an error.'],
    ['when the download queue can’t be read', () => { services.fail['GET /api/v3/queue/details'] = axiosError({ code: 'ETIMEDOUT' }) }, 'Radarr didn’t answer: it timed out.'],
  ])('%s', async (_name, change, problem) => {
    change()
    expect((await checkRemovals(['movie:Heat']))[0].problem).toBe(problem)
    await expect(remove('movie:Heat')).resolves.toEqual({ status: 'refused', problem })
    expect(deletes()).toHaveLength(0)
    expect(mockRecord).not.toHaveBeenCalled()
  })
})

describe('a delete', () => {
  test('removes a movie with its files, keeps collections from adding it back, and sees the folder go', async () => {
    await expect(remove('movie:Heat')).resolves.toEqual({ status: 'deleted' })
    expect(deletes()).toHaveLength(1)
    expect(deletes()[0]).toMatchObject({
      url: 'http://radarr.test:7878/api/v3/movie/11',
      params: { deleteFiles: true, addImportExclusion: true },
    })
    expect(services.movies.map((movie) => movie.id)).toEqual([12])
    expect(mockRecord).toHaveBeenCalledTimes(1)
    expect(mockRecord).toHaveBeenCalledWith({
      kind: 'delete', actor: ACTOR, ref: { mediaType: 'movie', tmdbId: 1 }, service: 'radarr',
      detail: { title: 'Heat, shown', folder: 'Heat', bytes: 60 * GB, libraryId: 'id-Heat', parent: '/media/movies/', siblings: 2, folderGone: false },
    })
    expect(mockStored.detail.folderGone).toBe(true)
  })

  test('removes a show in Sonarr', async () => {
    await expect(remove('tv:Dark')).resolves.toEqual({ status: 'deleted' })
    expect(deletes()[0]).toMatchObject({
      url: 'http://sonarr.test:8989/api/v3/series/21',
      params: { deleteFiles: true, addImportListExclusion: true },
    })
  })

  test('that takes minutes is still deleting until its folder is gone', async () => {
    services.folderGoes = 'never'
    await expect(remove('movie:Heat')).resolves.toEqual({ status: 'deleting' })
    expect(mockStored.detail.folderGone).toBe(false)

    services.folderGoes = 'later'
    const watching = watchTitle('movie:Heat')
    await jest.advanceTimersByTimeAsync(60_000)
    await expect(watching).resolves.toEqual({ status: 'deleted' })
    expect(mockStored.detail.folderGone).toBe(true)
    expect(deletes()).toHaveLength(1)
  })

  test('that was never asked for can’t be watched', async () => {
    await expect(watchTitle('movie:Other')).resolves.toMatchObject({ status: 'unconfirmed' })
    expect(mockRequest).not.toHaveBeenCalled()
  })

  test('does not take a folder that can’t be read for an empty one', async () => {
    mockRequest.mockImplementation(async (request) => {
      const body = answer(request)
      if (services.deleted && request.url.endsWith('/filesystem')) body.directories = []
      return { data: body === null ? '' : JSON.stringify(body) }
    })
    await expect(remove('movie:Heat')).resolves.toEqual({ status: 'deleting' })
  })

  test('believes an empty folder when the title was the only one in it', async () => {
    services.folders['/media/movies/'] = ['Heat']
    await expect(remove('movie:Heat')).resolves.toMatchObject({ status: 'deleted' })
  })

  test('without an answer, does not say either way', async () => {
    services.fail['DELETE /api/v3/movie/11'] = axiosError({ code: 'ETIMEDOUT' })
    await expect(remove('movie:Heat')).resolves.toEqual({
      status: 'unconfirmed', problem: 'Radarr didn’t answer, so it may or may not be deleted. Look in Radarr.',
    })
  })

  test('that Radarr turns down is not deleted', async () => {
    services.fail['DELETE /api/v3/movie/11'] = axiosError({ response: { status: 401, data: '' } })
    await expect(remove('movie:Heat')).resolves.toEqual({
      status: 'refused', problem: 'Radarr wouldn’t delete it: its API key was refused.',
    })
    expect(mockRecord).not.toHaveBeenCalled()
  })
})
