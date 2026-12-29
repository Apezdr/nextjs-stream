/**
 * Render smoke tests for the redesigned movie and episode info pages.
 *
 * The pages are server components with async children (the collection card
 * and the watched-by row) and client islands (action row, sticky bar, cast
 * rail). Those async pieces and the network hooks are mocked here; what is
 * under test is that the page composes its real data into the hero, the
 * meta line, the actions and the details panel without throwing.
 */

import { fireEvent, render, screen, within } from '@testing-library/react'

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  // Next's compiled React carries ViewTransition; the test runtime does not.
  ViewTransition: ({ children }) => children,
}))

jest.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt, fill, priority, quality, placeholder, blurDataURL, sizes, ...rest }) => <img src={typeof src === 'string' ? src : ''} alt={alt} {...rest} />,
}))

const mockSwr = jest.fn(() => ({ data: undefined, error: undefined, isLoading: false }))
jest.mock('swr', () => ({ __esModule: true, default: (...args) => mockSwr(...args) }))

// The viewer's own live sessions, as the one store would hand them to the "watching now" line
let mockOwn = { sessions: [], offsetMs: 0 }
jest.mock('@components/WatchingNow/ownSessions', () => ({
  __esModule: true,
  useOwnLiveSessions: () => mockOwn,
}))

jest.mock('swr/mutation', () => ({
  __esModule: true,
  default: () => ({ trigger: jest.fn(), isMutating: false }),
}))

jest.mock('@src/lib/auth-client', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'u1', role: 'user' } }, isPending: false }) },
}))

jest.mock('@components/MediaPages/details/CollectionCard', () => ({
  __esModule: true,
  default: ({ collection, currentOriginalTitle }) => (
    <div data-testid="collection-card">
      {collection.name} / {currentOriginalTitle}
    </div>
  ),
}))

jest.mock('@components/MediaPages/ViewCount', () => ({
  __esModule: true,
  default: () => null,
  WatchedByLine: ({ normalizedVideoId, title, className }) => (
    <p data-testid="watched-by-line" data-title={title} className={className}>
      Watched by 1 person ({normalizedVideoId})
    </p>
  ),
}))

jest.mock('react-dom', () => ({
  ...jest.requireActual('react-dom'),
  createPortal: (node) => node,
}))

const MovieDetailsComponent = require('@components/MediaPages/MovieDetailsComponent').default
const TVEpisodeDetailsComponent = require('@components/MediaPages/TVEpisodeDetailsComponent').default
// Loaded on demand by the page: loading it here keeps the first click inside findByRole's second
require('@components/MediaPages/details/ArtworkViewer')

const paused = (fields) => ({ id: 'row-1', sessionId: 's1', state: 'paused', position: 600, positionAt: null, device: { type: 'tv', label: 'TV', platform: 'Android' }, ...fields })

const hobbit = {
  _id: '6a4fa5565bd6dc41316dda7f',
  title: 'The Hobbit: An Unexpected Journey',
  originalTitle: 'The Hobbit An Unexpected Journey',
  type: 'movie',
  posterURL: 'https://files.example.com/movies/The%20Hobbit/poster.jpg',
  posterBlurhash: 'AAAA',
  videoURL: 'https://files.example.com/movies/The%20Hobbit/movie.mp4',
  normalizedVideoId: '6a63359ffa2aa04e',
  mediaId: 'mid:eac02008f5a84746',
  duration: 10_949_000,
  dimensions: '3840x2160',
  hdr: 'Dolby Vision',
  size: 61_000_000_000,
  primaryContainer: 'mkv',
  videoSource: 'default',
  mediaLastModified: '2025-04-22T21:41:23.822Z',
  mediaQuality: { format: 'Dolby Vision', bitDepth: 10, viewingExperience: { dolbyVision: true, standardHDR: true } },
  captionURLs: { English: { srcLang: 'en', url: 'https://x/en.srt' } },
  sources: [{ container: 'mkv', videoCodec: 'hevc', pixFmt: 'yuv420p10le', audioTrackCount: 2, audioLanguages: ['eng'], isPrimary: true }],
  cast: [
    { id: 1, name: 'Martin Freeman', character: 'Bilbo', profile_path: '/mf.jpg' },
    { id: 2, name: 'Ian McKellen', character: 'Gandalf', profile_path: null },
  ],
  metadata: {
    id: 49051,
    release_date: '2012-12-12T00:00:00.000Z',
    rating: 'PG-13',
    genres: [{ name: 'Adventure' }, { name: 'Fantasy' }],
    tagline: 'From the smallest beginnings come the greatest legends.',
    overview: 'Bilbo Baggins is swept into a quest to reclaim the lost Dwarf Kingdom of Erebor.',
    trailer_url: 'https://www.youtube.com/watch?v=abc',
    original_language: 'en',
    production_companies: [{ name: 'New Line Cinema' }],
    production_countries: [{ name: 'New Zealand' }],
    belongs_to_collection: { id: 121938, name: 'The Hobbit Collection', poster_path: '/p.jpg' },
    vote_average: 7.3,
  },
}

const countdown = {
  _id: '6a550c58025dd5c7f7266e71',
  title: 'Countdown',
  showTitle: '3 Body Problem',
  originalTitle: '3 Body Problem',
  showMediaId: '6a550c57025dd5c7f7266e55',
  showTmdbId: 108545,
  seasonNumber: 1,
  episodeNumber: 1,
  type: 'tv',
  posterURL: 'https://files.example.com/tv/3BP/season1/poster.jpg',
  videoURL: 'https://files.example.com/tv/3BP/S01E01.mp4',
  normalizedVideoId: 'abc123',
  mediaId: 'mid:0123456789abcdef',
  duration: 3_635_199,
  dimensions: '3840x2160',
  hdr: 'HDR10',
  size: 5_366_482_273,
  primaryContainer: 'mp4',
  videoSource: 'server9',
  mediaLastModified: '2025-08-11T03:29:22.482Z',
  mediaQuality: { format: 'HDR10', bitDepth: 10, viewingExperience: { standardHDR: true } },
  captionURLs: { Spanish: { srcLang: 'es', url: 'https://x/es.srt' } },
  sources: [{ container: 'mp4', videoCodec: 'hevc', pixFmt: 'yuv420p10le', audioTrackCount: 2, audioLanguages: ['eng'] }],
  cast: [{ id: 10, name: 'Jovan Adepo', character: 'Saul Durand', profile_path: '/ja.jpg' }],
  metadata: {
    name: 'Countdown',
    air_date: '2024-03-21',
    episode_type: 'finale',
    runtime: 61,
    rating: 'TV-MA',
    overview: 'A young scientist finds a countdown only she can see.',
    genres: [{ name: 'Sci-Fi & Fantasy' }, { name: 'Drama' }],
    networks: [{ name: 'Netflix' }],
    original_language: 'en',
    trailer_url: 'https://www.youtube.com/watch?v=xyz',
    guest_stars: [{ id: 20, name: 'Guest One', character: 'Scientist', profile_path: null }],
    crew: [
      { job: 'Director', name: 'Derek Tsang Kwok-Cheung' },
      { job: 'Writer', name: 'David Benioff' },
    ],
  },
}

describe('MovieDetailsComponent', () => {
  it('composes the hero, actions, progress hooks and details from the document', () => {
    render(<MovieDetailsComponent media={hobbit} />)

    // Title split on the colon
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The Hobbit')
    expect(screen.getByText('An Unexpected Journey')).toBeInTheDocument()

    // Eyebrow, meta line and chips
    expect(screen.getByText('Adventure · Fantasy')).toBeInTheDocument()
    expect(screen.getByText('2012')).toBeInTheDocument()
    expect(screen.getByText('3h 2m')).toBeInTheDocument()
    expect(screen.getByText('PG-13')).toBeInTheDocument()
    expect(screen.getAllByText('4K').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Dolby Vision').length).toBeGreaterThan(0)

    // Page primitives
    expect(screen.getByRole('link', { name: /back to movies/i })).toHaveAttribute('href', '/list/movie')
    expect(screen.queryByText('Edit movie')).not.toBeInTheDocument() // not an admin

    // One primary button, saying Play until the position is known; trailer + list beside it
    const play = screen.getAllByRole('link', { name: /^play$/i })
    expect(play[0]).toHaveAttribute('href', '/list/movie/The%20Hobbit%20An%20Unexpected%20Journey/play')
    expect(screen.getByRole('link', { name: /trailer/i })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=abc')
    expect(screen.getByRole('button', { name: /my list/i })).toBeInTheDocument()

    // No progress panel until a position exists
    expect(screen.queryByTestId('watch-progress-panel')).not.toBeInTheDocument()

    // Sticky bar is rendered (hidden) with the headline
    const bar = screen.getByTestId('sticky-title-bar')
    expect(bar).toHaveAttribute('aria-hidden', 'true')
    expect(within(bar).getByText(/The Hobbit/)).toBeInTheDocument()

    // Cast rail with a fallback monogram for the missing photo
    expect(screen.getByRole('heading', { name: /^Cast/ })).toBeInTheDocument()
    expect(screen.getByText('Martin Freeman')).toBeInTheDocument()
    expect(screen.getByText('IM')).toBeInTheDocument()

    // Collection card gets the identity it needs to mark the current film
    expect(screen.getByTestId('collection-card')).toHaveTextContent('The Hobbit Collection / The Hobbit An Unexpected Journey')

    // Watched-by sits under the poster, as on the episode page, not in the details panel
    const watchedBy = screen.getByTestId('watched-by-line')
    expect(watchedBy).toHaveTextContent('6a63359ffa2aa04e')
    expect(watchedBy).toHaveAttribute('data-title', 'The Hobbit: An Unexpected Journey')
    expect(watchedBy.parentElement).toContainElement(screen.getByAltText('The Hobbit: An Unexpected Journey poster'))

    // Details panel: catalog facts, file facts and source host
    const panel = screen.getByRole('heading', { name: 'Movie details' }).closest('section')
    const rows = within(panel).getAllByRole('term').map((dt) => dt.textContent)
    expect(rows).toEqual(['Language', 'Studio', 'Country', 'Released', 'TMDB score', 'Links', 'Resolution', 'Video', 'Dynamic range', 'Audio', 'Subtitles', 'File', 'Added'])
    const tmdbLink = within(panel).getByRole('link', { name: 'TMDB' })
    expect(tmdbLink).toHaveAttribute('href', 'https://www.themoviedb.org/movie/49051')
    expect(tmdbLink).toHaveAttribute('target', '_blank')
    expect(within(panel).getByText('3840 × 2160 (4K)')).toBeInTheDocument()
    expect(within(panel).getByText('HEVC (H.265) · 10-bit')).toBeInTheDocument()
    expect(within(panel).getByText('MKV · 56.81 GB')).toBeInTheDocument()
    expect(within(panel).queryByText(/example\.com/)).not.toBeInTheDocument()
  })

  it('says where the viewer is watching this movie', () => {
    mockOwn = { sessions: [paused({ mediaId: 'mid:eac02008f5a84746' }), paused({ id: 'row-2', mediaId: 'mid:other' })], offsetMs: 0 }
    try {
      render(<MovieDetailsComponent media={hobbit} />)
      expect(screen.getByRole('list', { name: 'Watching now' })).toHaveTextContent(/^Paused on TV · 10:00$/)
    } finally {
      mockOwn = { sessions: [], offsetMs: 0 }
    }
  })

  it('renders a bare document without crashing', () => {
    render(<MovieDetailsComponent media={{ _id: 'x', title: 'Untitled', originalTitle: 'Untitled' }} />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Untitled')
    expect(screen.queryByTestId('collection-card')).not.toBeInTheDocument()
    // Nothing is known about the file, so there is no panel to show
    expect(screen.queryByRole('heading', { name: 'Movie details' })).not.toBeInTheDocument()
  })
})

// A title can be in the catalog with no video: a folder that holds only its
// artwork, or a file that is being replaced. Lists leave it out, but its page
// still opens by its address (mediaVisibility.js), so the page itself must not
// offer to play it: the player has nothing to open.
describe('a title with no video', () => {
  const playLinks = () => Array.from(document.querySelectorAll('a[href]')).filter((a) => /\/play([?#]|$)/.test(a.getAttribute('href')))
  const without = (doc, videoURL) => {
    const { normalizedVideoId, mediaId, ...rest } = doc
    return { ...rest, videoURL }
  }

  it('finds the way into the player on a page whose title has one (so the checks below mean something)', () => {
    render(<MovieDetailsComponent media={hobbit} />)
    // The hero's button and the sticky bar's
    expect(playLinks()).toHaveLength(2)
    expect(screen.queryByText('Not available')).toBeNull()
    expect(screen.queryByText(/There is no video/)).toBeNull()
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
  ])('gives the movie page no way into the player when videoURL is %s', (_label, videoURL) => {
    render(<MovieDetailsComponent media={without(hobbit, videoURL)} />)

    expect(playLinks()).toEqual([])
    // "Not available" stands where the button was, in the hero and in the sticky bar
    const stand = screen.getAllByText('Not available')
    expect(stand).toHaveLength(2)
    stand.forEach((el) => expect(el).toHaveAttribute('data-primary-action', 'unavailable'))
    expect(within(screen.getByTestId('sticky-title-bar')).getByText('Not available')).toBeInTheDocument()
    expect(screen.getByText('There is no video for this movie right now.')).toBeInTheDocument()

    // The rest of the row is as it was
    expect(screen.getByRole('link', { name: /trailer/i })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=abc')
    expect(screen.getByRole('button', { name: /my list/i })).toBeInTheDocument()
  })

  it('gives the episode page none either', () => {
    render(<TVEpisodeDetailsComponent media={without(countdown, null)} />)

    expect(playLinks()).toEqual([])
    expect(screen.getAllByText('Not available')).toHaveLength(2)
    expect(screen.getByText('There is no video for this episode right now.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /my list/i })).toBeInTheDocument()
  })
})

describe('TVEpisodeDetailsComponent', () => {
  // The loader's navigation fields (additive, always present for a real episode)
  const withNeighbours = {
    ...countdown,
    thumbnail: 'https://files.example.com/tv/3BP/S01E01-thumb.jpg',
    thumbnailBlurhash: 'AAAA',
    previousEpisodeNumber: null,
    previousEpisodeTitle: null,
    seasonEpisodeCount: 8,
    hasNextEpisode: true,
    nextEpisodeNumber: 2,
    nextEpisodeTitle: 'Red Coast',
    nextEpisodeThumbnail: 'https://files.example.com/tv/3BP/S01E02-thumb.jpg',
    nextEpisodeThumbnailBlurhash: 'data:image/png;base64,BBBB',
    nextEpisodeDuration: 3_360_000,
    nextEpisodeDimensions: '3840x2160',
    nextEpisodeHdr: 'HDR10',
  }

  it('composes the episode page: trail, eyebrow, still, neighbour cards, cast tabs and facts', () => {
    render(<TVEpisodeDetailsComponent media={withNeighbours} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Countdown')
    // The trail and the facts panel link back to the show and the season; the eyebrow
    // does not repeat them
    expect(screen.getAllByRole('link', { name: '3 Body Problem' })).toHaveLength(2)
    expect(screen.getByText('Sci-Fi & Fantasy · Drama')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: '3 Body Problem' }).some((a) => a.getAttribute('href') === '/list/tv/3%20Body%20Problem')).toBe(true)
    expect(screen.getAllByRole('link', { name: 'Season 1' }).some((a) => a.getAttribute('href') === '/list/tv/3%20Body%20Problem/1')).toBe(true)
    expect(screen.getByRole('link', { name: 'TV' })).toHaveAttribute('href', '/list/tv')

    // Meta line: date, runtime, rating, finale and quality chips; the code moved to the sticky bar
    expect(screen.getByText('Mar 21, 2024')).toBeInTheDocument()
    expect(screen.getByText('1h 1m')).toBeInTheDocument()
    expect(screen.getByText('TV-MA')).toBeInTheDocument()
    expect(screen.getByText('Season finale')).toBeInTheDocument()
    expect(screen.queryByText('S01E01')).toBeNull()
    expect(screen.getByText(/S01E01 · Countdown/)).toBeInTheDocument()

    // The still and the watched-by line beside the text
    expect(screen.getByAltText('Countdown still')).toHaveAttribute('src', withNeighbours.thumbnail)
    // The still is the way into the episode's stills
    expect(screen.getByRole('button', { name: 'View artwork for 3 Body Problem · Countdown' })).toContainElement(screen.getByAltText('Countdown still'))
    expect(screen.getByTestId('watched-by-line')).toHaveAttribute('data-title', '3 Body Problem · S01E01 · Countdown')

    // Primary says what it plays
    expect(screen.getAllByRole('link', { name: /^play episode$/i })[0]).toHaveAttribute('href', '/list/tv/3%20Body%20Problem/1/1/play')

    // Previous / all / next
    const nav = screen.getByRole('navigation', { name: 'Episode navigation' })
    expect(within(nav).queryByRole('link', { name: /^Previous episode/ })).toBeNull()
    expect(within(nav).getByRole('link', { name: 'All 8 episodes' })).toHaveAttribute('href', '/list/tv/3%20Body%20Problem/1')
    const nextCard = within(nav).getByRole('link', { name: 'Next episode: Episode 2, Red Coast' })
    expect(nextCard).toHaveAttribute('href', '/list/tv/3%20Body%20Problem/1/2')
    expect(nextCard).toHaveTextContent('56m')
    expect(nextCard.querySelector('img')).toHaveAttribute('src', withNeighbours.nextEpisodeThumbnail)
    // One way to the next episode: the old foot-of-page card is gone
    expect(screen.queryByRole('heading', { name: /^Next in/ })).toBeNull()

    // Guest stars and series cast are tabs, guests first
    expect(screen.getByRole('tab', { name: /Guest stars · 1/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /Series cast · 1/ })).toBeInTheDocument()
    expect(screen.getByText('Guest One')).toBeInTheDocument()

    // Facts: show, season and position first, then the episode's own credits
    const panel = screen.getByRole('heading', { name: 'Episode details' }).closest('section')
    const rows = within(panel).getAllByRole('term').map((dt) => dt.textContent)
    expect(rows.slice(0, 7)).toEqual(['Show', 'Season', 'Episode', 'Director', 'Writer', 'Network', 'Language'])
    expect(within(panel).getByRole('link', { name: '3 Body Problem' })).not.toHaveAttribute('target')
    expect(within(panel).getByText('1 of 8')).toBeInTheDocument()
    expect(within(panel).getByText('Derek Tsang Kwok-Cheung')).toBeInTheDocument()
    expect(rows).not.toContain('Watched by')


    // Where the files live is not a viewer's business
    expect(document.body.textContent).not.toMatch(/files\.example\.com/)
  })

  // What the stills viewer asks for once the still is opened
  const stillsAskedFor = async (media) => {
    mockSwr.mockClear()
    render(<TVEpisodeDetailsComponent media={media} />)
    fireEvent.click(screen.getByRole('button', { name: /^View artwork for/ }))
    // The portal mock above puts the dialog inside the page it hides
    await screen.findByRole('dialog', { hidden: true })
    return mockSwr.mock.calls.map(([key]) => key).filter((key) => String(key).includes('/episode/images'))
  }

  it('asks for the stills under the show and its season number', async () => {
    const asked = await stillsAskedFor({ ...withNeighbours, seasonSource: null })
    expect(new Set(asked)).toEqual(new Set(['/api/authenticated/tmdb/episode/images?tmdb_id=108545&season=1&episode=1']))
  })

  it('asks for them under the series TMDB has the season as, by its number there, when the season is linked to one', async () => {
    const asked = await stillsAskedFor({ ...withNeighbours, seasonNumber: 3, episodeNumber: 5, seasonSource: { tmdb_id: 777, season_number: 1 } })
    expect(new Set(asked)).toEqual(new Set(['/api/authenticated/tmdb/episode/images?tmdb_id=777&season=1&episode=5']))
  })

  it('sets the cast beside the details when the episode has one', () => {
    const { container } = render(<TVEpisodeDetailsComponent media={withNeighbours} />)
    const grid = screen.getByRole('heading', { name: 'Episode details' }).closest('section').parentElement
    expect(container.querySelector('#cast')).not.toBeNull()
    expect(grid).toHaveClass('lg:grid-cols-2')
  })

  it('gives the details the whole row when the episode has no cast, instead of an empty column beside them', () => {
    const noCast = { ...withNeighbours, cast: [], guestStars: [], metadata: { ...withNeighbours.metadata, guest_stars: [] } }
    const { container } = render(<TVEpisodeDetailsComponent media={noCast} />)
    const grid = screen.getByRole('heading', { name: 'Episode details' }).closest('section').parentElement
    expect(container.querySelector('#cast')).toBeNull()
    expect(grid).not.toHaveClass('lg:grid-cols-2')
    expect(grid.children).toHaveLength(1)
  })

  it('says where the viewer is watching this episode', () => {
    mockOwn = { sessions: [paused({ mediaId: 'mid:0123456789abcdef' })], offsetMs: 0 }
    try {
      render(<TVEpisodeDetailsComponent media={withNeighbours} />)
      expect(screen.getByRole('list', { name: 'Watching now' })).toHaveTextContent(/^Paused on TV · 10:00$/)
    } finally {
      mockOwn = { sessions: [], offsetMs: 0 }
    }
  })

  it('renders the stand-in a limited-access viewer gets, with no counts or neighbours', () => {
    const { seasonEpisodeCount, previousEpisodeNumber, nextEpisodeNumber, thumbnail, ...bare } = withNeighbours
    render(<TVEpisodeDetailsComponent media={{ ...bare, hasNextEpisode: false }} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Countdown')
    expect(screen.queryByRole('navigation', { name: 'Episode navigation' })).toBeNull()
    expect(screen.queryByRole('link', { name: /^Next episode/ })).toBeNull()
    expect(screen.queryByText(/undefined|NaN/)).toBeNull()
    const panel = screen.getByRole('heading', { name: 'Episode details' }).closest('section')
    expect(within(panel).queryByText(/ of /)).toBeNull()
    // No still: the hero frame holds frosted glass, not an empty box
    const still = screen.getByRole('button', { name: 'View artwork for 3 Body Problem · Countdown' })
    expect(still.querySelector('img')).toBeNull()
    expect(still.querySelector('span.backdrop-blur-xl')).not.toBeNull()
  })
})
