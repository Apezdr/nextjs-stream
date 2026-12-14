/**
 * The player page for a title it cannot play.
 *
 * A title's page opens by its address even when the title has no video (a
 * folder that holds only its artwork, a file that is being replaced), and so
 * does its player page. That page has no navigation bar: what it shows has to
 * say what is wrong and give the way back, and for a title with no video it
 * has no address to check, so it must not request anything.
 */
import { render, screen } from '@testing-library/react'

jest.mock('@components/MediaPlayer/MainVideoPlayer', () => ({
  __esModule: true,
  default: () => <div data-testid="player" />,
}))
jest.mock('@src/lib/castPlaybackToken', () => ({ mintCastPlaybackToken: jest.fn() }))
jest.mock('@src/utils/config', () => ({ getServer: () => ({ syncEndpoint: 'https://node.example' }) }))
jest.mock('@components/MediaPoster', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }) => <img alt={alt} />,
}))

const { hasVideoToPlay } = require('@src/utils/media/playable')
const PlaybackUnavailable = require('@components/MediaPlayer/PlaybackUnavailable').default
const VideoPlayer = require('@components/MediaPlayer/MediaPlayer').default

const viewer = { user: { id: 'u1', role: 'user' } }
const BACK = '/list/movie/Art%20Only'

describe('hasVideoToPlay', () => {
  it.each([
    ['https://files.example/movies/A/a.mp4', true],
    ['https://jit.example/stream/abc/master.m3u8', true],
    ['', false],
    [null, false],
    [undefined, false],
    [0, false],
    [{}, false],
  ])('%p -> %p', (videoURL, expected) => {
    expect(hasVideoToPlay(videoURL)).toBe(expected)
  })
})

describe('PlaybackUnavailable', () => {
  it('says the title has no video and links back to its page by name', () => {
    render(<PlaybackUnavailable reason="no-video" backHref={BACK} title="Art Only" />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Nothing to play yet')
    expect(screen.getByText(/There is no video for this title right now/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Art Only' })).toHaveAttribute('href', BACK)
  })

  it('says a video that failed its check cannot be reached, and to try again', () => {
    render(<PlaybackUnavailable reason="unreachable" backHref={BACK} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("This video can't be reached right now")
    expect(screen.getByText(/Try again in a few minutes/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the details page' })).toHaveAttribute('href', BACK)
  })

  it('shows what it is given above the words', () => {
    render(
      <PlaybackUnavailable reason="no-video" backHref={BACK}>
        <span data-testid="poster" />
      </PlaybackUnavailable>
    )

    const heading = screen.getByRole('heading', { level: 1 })
    expect(screen.getByTestId('poster').compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('the player page', () => {
  const realFetch = global.fetch

  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true }))
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  const open = async (props) => render(await VideoPlayer({ mediaTitle: 'Art%20Only', mediaType: 'movie', goBack: BACK, session: viewer, ...props }))

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
  ])('says there is nothing to play when videoURL is %s, gives the way back, and requests nothing', async (_label, videoURL) => {
    // No preflight result from the parent view, as a title with no video gets today
    await open({ media: { title: 'Art Only', posterURL: 'https://files.example/movies/Art%20Only/poster.jpg', videoURL } })

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Nothing to play yet')
    expect(screen.getByRole('link', { name: 'Back to Art Only' })).toHaveAttribute('href', BACK)
    expect(screen.getByAltText('Art Only')).toBeInTheDocument()
    expect(screen.queryByTestId('player')).toBeNull()
    expect(screen.queryByText(/error on our side/i)).toBeNull()
    // No check of an address that does not exist, and no report of a failed one
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('says a video whose check failed cannot be reached, and gives the way back', async () => {
    await open({ media: { title: 'Art Only', videoURL: 'https://files.example/movies/Art%20Only/a.mp4' }, isValidVideoURL: false })

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("This video can't be reached right now")
    expect(screen.getByRole('link', { name: 'Back to Art Only' })).toHaveAttribute('href', BACK)
    expect(screen.queryByTestId('player')).toBeNull()
    // The parent view already checked: no second check here
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
