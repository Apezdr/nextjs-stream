/**
 * @jest-environment node
 *
 * The library as the admin page reads it (src/lib/adminLibrary/titles.ts), and which
 * title a watch history row belongs to (watches.ts).
 */
const mockDocs = {}
jest.mock('@src/lib/mongodb', () => ({
  __esModule: true,
  default: Promise.resolve({
    db: () => ({
      collection: (name) => ({
        find: (filter) => ({ toArray: async () => (filter.normalizedVideoId ? mockDocs.watchedEpisodes : mockDocs[name]) ?? [] }),
        aggregate: () => ({ toArray: async () => mockDocs.episodeGroups ?? [] }),
      }),
    }),
  }),
}))
jest.mock('server-only', () => ({}))
jest.mock('@src/utils', () => ({ getFullImageUrl: (path, size) => `https://tmdb.test/${size}${path}` }))

const { listLibraryTitles, qualityLabel } = require('@src/lib/adminLibrary/titles')
const { libraryKeyFromAddress, watchesByTitle } = require('@src/lib/adminLibrary/watches')

const HOUR = 3600 * 1000
const day = (text) => new Date(`${text}T00:00:00Z`)

test('a movie: its size, quality, viewers and the earlier of its two dates', async () => {
  Object.assign(mockDocs, {
    FlatMovies: [
      {
        _id: 'm1', title: 'Heat', originalTitle: 'Heat (1995)', normalizedVideoId: 'v1', videoURL: 'https://f.test/movies/Heat (1995)/a.mp4',
        primaryContainer: 'mp4', videoSource: 'default', size: 60e9, duration: 3 * HOUR, dimensions: '3840x1600', hdr: 'Dolby Vision, HDR10',
        initialDiscoveryDate: day('2026-06-30'), mediaLastModified: day('2025-02-01'),
        metadata: { id: 949, release_date: '1995-12-15', vote_average: 7.9, vote_count: 7000, poster_path: '/p.jpg' },
      },
      { _id: 'm2', title: 'Nothing', originalTitle: 'Nothing', manualEntry: true, creditsStatus: { error: 'x' }, mediaId: 'mid:abc' },
    ],
    FlatTVShows: [],
    WatchHistory: [
      { normalizedVideoId: 'v1', userId: 'u1', lastUpdated: day('2026-01-05') },
      { normalizedVideoId: 'v1', userId: 'u2', lastUpdated: day('2026-03-05') },
      // The file it had before
      { normalizedVideoId: 'gone', userId: 'u3', lastUpdated: day('2024-01-01'), videoId: 'https://f.test/movies/Heat%20(1995)/old.mkv' },
    ],
    Watchlist: [{ mediaType: 'movie', tmdbId: 949 }, { mediaType: 'movie', libraryMediaId: 'mid:abc' }, { mediaType: 'tv' }],
    LibraryKeeps: [{ _id: 'movie:Nothing' }],
    episodeGroups: [],
    watchedEpisodes: [],
  })
  const [heat, nothing] = await listLibraryTitles()
  expect(heat).toMatchObject({
    key: 'movie:Heat (1995)', kind: 'movie', id: 'm1', title: 'Heat', years: '1995', quality: '4K Dolby Vision', bytes: 60e9,
    bytesByServer: { default: 60e9 }, hours: 3, addedAt: day('2025-02-01').getTime(), lastWatchedAt: day('2026-03-05').getTime(),
    viewers: 3, onWatchlist: true, kept: false, rating: 7.9, votes: 7000, notes: [], posterURL: 'https://tmdb.test/w185/p.jpg',
  })
  expect(nothing).toMatchObject({
    bytes: 0, hours: 0, addedAt: null, lastWatchedAt: null, viewers: 0, quality: null, onWatchlist: true, kept: true,
    notes: ['No video', 'Credits error', 'Added by hand'],
  })
})

test('a show: the sum of its episodes, and the quality most of them have', async () => {
  const group = (over) => ({ creditsErrors: 0, durationMs: 10 * HOUR, newestFile: day('2026-02-01'), ...over, _id: { showId: 's1', ...over._id } })
  Object.assign(mockDocs, {
    FlatMovies: [],
    FlatTVShows: [
      {
        _id: 's1', title: 'Dark', originalTitle: 'Dark', status: 'Ended', visibleEpisodeCount: 26, rating: 8.4, initialDiscoveryDate: day('2026-07-01'),
        metadata: { id: 1, first_air_date: '2017-12-01', last_air_date: '2020-06-27' },
      },
      {
        _id: 's2', title: 'Hollow', originalTitle: 'Hollow',
        metadata: { id: 2, first_air_date: '2024-01-01', seasons: [{ season_number: 1, source: { tmdb_id: 33, season_number: 1 } }] },
      },
    ],
    WatchHistory: [{ normalizedVideoId: 'e1', userId: 'u1', lastUpdated: day('2026-05-01') }],
    // The series that is a season of the second show
    Watchlist: [{ mediaType: 'tv', tmdbId: 33 }],
    LibraryKeeps: [],
    watchedEpisodes: [{ normalizedVideoId: 'e1', showId: 's1' }],
    episodeGroups: [
      group({ _id: { dimensions: '1920x1080', server: 'default' }, episodes: 18, seasons: [1, 2], bytes: 40e9 }),
      group({ _id: { dimensions: '3840x2160', hdr: 'HDR10', server: 'server2' }, episodes: 8, seasons: [2, 3], bytes: 60e9, creditsErrors: 1 }),
    ],
  })
  const [dark, hollow] = await listLibraryTitles()
  expect(dark).toMatchObject({
    key: 'tv:Dark', years: '2017–2020', seasons: 3, episodes: 26, quality: '1080p', bytes: 100e9,
    bytesByServer: { default: 40e9, server2: 60e9 }, hours: 20, addedAt: day('2026-02-01').getTime(),
    lastWatchedAt: day('2026-05-01').getTime(), viewers: 1, onWatchlist: false, rating: 8.4, notes: ['Credits error'],
  })
  expect(hollow).toMatchObject({ years: '2024 to now', seasons: 0, episodes: 0, bytes: 0, onWatchlist: true, notes: ['No episodes'] })
})

test('quality is the resolution and the best HDR format', () => {
  expect(qualityLabel('3840x2160', '10-bit SDR (BT.709)')).toBe('4K')
  expect(qualityLabel('3840x2160', 'HDR10+')).toBe('4K HDR10+')
  expect(qualityLabel('1920x800', null)).toBe('1080p')
  expect(qualityLabel(undefined, 'HDR10')).toBeNull()
})

test('finds the library folder in every kind of video address', () => {
  expect(libraryKeyFromAddress('https://f.test/media/tv/For%20All%20Mankind/Season%201/x.mp4')).toBe('tv:For All Mankind')
  expect(libraryKeyFromAddress('https://f.test/movies/50% Off/x.mp4?t=1')).toBe('movie:50% Off')
  const path = Buffer.from('movies/Amélie (2001)/x.mkv').toString('base64url')
  expect(libraryKeyFromAddress(`https://t.test/stream/${path}/master.m3u8`)).toBe('movie:Amélie (2001)')
  for (const other of [null, '', 'https://f.test/clips/a/b.mp4', 'https://t.test/stream/@@/x']) {
    expect(libraryKeyFromAddress(other)).toBeNull()
  }
})

test('a row with no date or no title is left out', () => {
  const rows = [
    { normalizedVideoId: 'v1', userId: 'u1', lastUpdated: null },
    { normalizedVideoId: 'gone', userId: 'u1', lastUpdated: day('2026-01-01'), videoId: 'https://f.test/x.mp4' },
  ]
  expect(watchesByTitle(rows, new Map([['v1', 'movie:A']])).size).toBe(0)
})

test('a title whose files were deleted here says so until a sync drops it', async () => {
  Object.assign(mockDocs, {
    FlatMovies: [
      { _id: 'm1', title: 'Heat', originalTitle: 'Heat (1995)', videoURL: 'https://f.test/a.mp4', metadata: { id: 949 } },
      { _id: 'm2', title: 'Other', originalTitle: 'Other', videoURL: 'https://f.test/b.mp4' },
    ],
    FlatTVShows: [], WatchHistory: [], Watchlist: [], LibraryKeeps: [], episodeGroups: [], watchedEpisodes: [],
    ArrRequests: [{ detail: { libraryId: 'm1' } }],
  })
  const [heat, other] = await listLibraryTitles()
  mockDocs.ArrRequests = []
  expect(heat).toMatchObject({ deleted: true, tmdbId: 949 })
  expect(heat.notes[0]).toBe('Deleted: it leaves the library once its files are gone and a sync has run')
  expect(other).toMatchObject({ deleted: false, tmdbId: null })
})
