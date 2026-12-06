/**
 * The identity-provider report page (src/components/Admin/Identity/IdentityReport.js)
 * has four states the processor can put it in. Each must say what to do next.
 */

import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const mockUseSWR = jest.fn()
jest.mock('swr', () => ({ __esModule: true, default: (...args) => mockUseSWR(...args) }))

const mockToast = { success: jest.fn(), error: jest.fn() }
jest.mock('react-toastify', () => ({ toast: mockToast }))

jest.mock('@src/utils', () => ({
  buildURL: (url) => url,
  fetcher: jest.fn(),
  classNames: (...args) => args.flat().filter(Boolean).join(' '),
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const IdentityReport = require('@components/Admin/Identity/IdentityReport').default

const idle = { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() }

function swrStates({ report, status = idle, leftovers = idle }) {
  mockUseSWR.mockImplementation((key) => {
    const k = String(key)
    if (k.includes('/report')) return report
    if (k.includes('/leftovers')) return leftovers
    return status
  })
}

beforeEach(() => {
  mockUseSWR.mockReset()
  mockToast.success.mockClear()
  mockToast.error.mockClear()
})

describe('IdentityReport', () => {
  it('says how to enable providers when the processor has none configured', () => {
    swrStates({ report: { ...idle, data: { enabled: false } } })
    render(<IdentityReport />)
    expect(screen.getByText(/isn.t connected to Radarr or Sonarr yet/i)).toBeInTheDocument()
    expect(screen.getByText('RADARR_API_KEY')).toBeInTheDocument()
  })

  it('offers a manual run when no reconcile has happened yet', async () => {
    const mutate = jest.fn()
    swrStates({ report: { ...idle, mutate, data: { enabled: true, pending: true } } })
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ totals: { claimed: 5, write: 1, conflict: 2 } }),
    })

    render(<IdentityReport />)
    // A freshly booted processor is initializing, not broken: say so, keep polling,
    // and keep the manual run as the impatient path.
    expect(screen.getByRole('status')).toHaveTextContent(/initializing/i)
    expect(screen.getByText(/cataloging the library/i)).toBeInTheDocument()
    expect(screen.getByText(/checks every 10 seconds/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /check with .* now/i }))

    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(expect.stringMatching(/5 claims.*1 written.*2 conflicts/)))
    expect(global.fetch.mock.calls[0][0]).toMatch(/\/identity\/reconcile$/)
    expect(global.fetch.mock.calls[0][1]).toEqual({ method: 'POST' })
    expect(mutate).toHaveBeenCalled()
  })

  it('shows a conflict with both ids, who pinned it, and a link into the media list', () => {
    swrStates({
      report: {
        ...idle,
        data: {
          at: '2026-09-22T12:00:00.000Z',
          reason: 'tick',
          durationMs: 812,
          totals: { claimed: 10, write: 1, stamp: 8, keep: 0, conflict: 1, providerOnly: 0, nested: 0, unmanaged: 2 },
          written: { items: [], total: 0, truncated: 0 },
          conflicts: {
            items: [
              {
                libraryRelativePath: 'movies/The Professor',
                storedId: 9327,
                storedSource: null,
                providerId: 467956,
                source: 'radarr',
                title: 'The Professor',
                year: 2019,
              },
            ],
            total: 1,
            truncated: 0,
          },
          providerOnly: { items: [], total: 0, truncated: 0 },
          unmanaged: { items: ['movies/Home Video', 'tv/Local Show'], total: 2, truncated: 0 },
          providerConflicts: { items: [], total: 0, truncated: 0 },
          errors: { items: [], total: 0, truncated: 0 },
        },
      },
    })

    render(<IdentityReport />)

    const folder = screen.getByRole('link', { name: 'The Professor' })
    expect(folder).toHaveAttribute('href', '/admin/media/movies?q=The%20Professor')
    expect(screen.getByRole('link', { name: '9327' })).toHaveAttribute('href', 'https://www.themoviedb.org/movie/9327')
    expect(screen.getByRole('link', { name: 'The Professor (2019)' })).toHaveAttribute(
      'href',
      'https://www.themoviedb.org/movie/467956'
    )
    expect(screen.getByText(/pinned before tracking began/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Local Show' })).toHaveAttribute('href', '/admin/media/tv?q=Local%20Show')
  })

  // Radarr spells "The End?" as "The End!" (illegal-character replacement); the
  // post-processed file landed under the real title, so Radarr thinks the
  // movie is missing while the library has it. Both lists must say so.
  const renamedReport = (catalog) => ({
    at: '2026-09-22T12:00:00.000Z',
    totals: { claimed: 1 },
    written: { items: [], total: 0, truncated: 0 },
    conflicts: { items: [], total: 0, truncated: 0 },
    providerOnly: {
      items: [
        { libraryRelativePath: 'movies/The End!', tmdbId: 464737, source: 'radarr', hasFile: false, providerPath: '/processed_movies/The End!' },
        { libraryRelativePath: 'movies/Cargo', tmdbId: 34069, source: 'radarr', hasFile: false, providerPath: '/processed_movies/Cargo' },
      ],
      total: 2,
      truncated: 0,
    },
    unmanaged: { items: ['movies/Big Buck Bunny', 'movies/The End?'], total: 2, truncated: 0, ...(catalog ? { catalog } : {}) },
    providerConflicts: { items: [], total: 0, truncated: 0 },
    errors: { items: [], total: 0, truncated: 0 },
  })

  it('names an arr row that has no file as LOST when a folder on disk carries the same TMDB id', () => {
    swrStates({
      report: {
        ...idle,
        data: renamedReport({
          'movies/The End?': { tmdbId: 464737, title: 'The End?', id: '6a4fa5575bd6dc41316ddacd' },
          'movies/Big Buck Bunny': { tmdbId: null, title: 'Big Buck Bunny', id: 'bbb' },
        }),
      },
    })

    render(<IdentityReport />)

    expect(screen.getByText(/Radarr lost track of it/i)).toHaveTextContent(/on disk as The End\?, same TMDB id/)
    expect(screen.getByText(/may download the file again/i)).toBeInTheDocument()
    const links = screen.getAllByRole('link', { name: 'The End?' })
    expect(links[0]).toHaveAttribute('href', '/admin/media/movies?q=The%20End%3F')
    expect(screen.getByText(/Radarr knows it as The End! \(same TMDB id\)/)).toBeInTheDocument()
    // An ordinary queued download is left alone.
    expect(screen.getAllByText(/Not downloaded yet — Radarr is watching for it/)).toHaveLength(1)
  })

  it('reads the manager’s own availability when the processor forwards it', () => {
    const data = renamedReport(null)
    data.providerOnly = {
      items: [
        { libraryRelativePath: 'movies/Announced', tmdbId: 1, source: 'radarr', hasFile: false, providerPath: '/p/Announced', released: false, arrStatus: 'announced', monitored: true },
        { libraryRelativePath: 'movies/Out Now', tmdbId: 2, source: 'radarr', hasFile: false, providerPath: '/p/Out Now', released: true, arrStatus: 'released', monitored: true },
        { libraryRelativePath: 'movies/Parked', tmdbId: 3, source: 'radarr', hasFile: false, providerPath: '/p/Parked', released: true, arrStatus: 'released', monitored: false },
        { libraryRelativePath: 'tv/Old Build', tmdbId: 4, source: 'sonarr', hasFile: false, providerPath: '/t/Old Build' },
      ],
      total: 4,
      truncated: 0,
    }
    data.unmanaged = { items: [], total: 0, truncated: 0 }
    swrStates({ report: { ...idle, data } })

    render(<IdentityReport />)

    expect(screen.getByText(/Not released yet — Radarr will download it when it is/)).toHaveAttribute('title', 'Radarr status: announced')
    expect(screen.getByText(/Released, not downloaded yet — Radarr is looking for it/)).toBeInTheDocument()
    expect(screen.getByText(/Not monitored in Radarr, so it will not be downloaded/)).toBeInTheDocument()
    // A row without the fields keeps the generic line and no tooltip.
    expect(screen.getByText(/Not downloaded yet — Sonarr is watching for it/)).not.toHaveAttribute('title')
    // Each reason carries a short colour-coded label so the column scans.
    expect(screen.getByText('Not released')).toBeInTheDocument()
    expect(screen.getByText('Released')).toBeInTheDocument()
    expect(screen.getByText('Not monitored')).toBeInTheDocument()
    expect(screen.getByText('Not downloaded')).toBeInTheDocument()
  })

  it('shows the manager’s artwork faintly behind the title cell when the processor forwards it', () => {
    const data = renamedReport(null)
    data.providerOnly = {
      items: [
        {
          libraryRelativePath: 'movies/With Art', tmdbId: 5, source: 'radarr', hasFile: false, providerPath: '/p/With Art', released: false,
          art: { poster: 'https://image.tmdb.org/t/p/original/poster.jpg', backdrop: 'https://image.tmdb.org/t/p/original/fanart.jpg' },
        },
        { libraryRelativePath: 'movies/No Art', tmdbId: 6, source: 'radarr', hasFile: false, providerPath: '/p/No Art', released: false },
      ],
      total: 2,
      truncated: 0,
    }
    data.unmanaged = { items: [], total: 0, truncated: 0 }
    swrStates({ report: { ...idle, data } })

    render(<IdentityReport />)

    const art = screen.getAllByTestId('row-art')
    expect(art).toHaveLength(1)
    // Through the app's own image pipeline (/_next/image → imgproxy + cache
    // when configured), never straight from TMDB or TheTVDB.
    const src = art[0].getAttribute('src')
    expect(src).toMatch(/^\/_next\/image\?/)
    expect(new URL(src, 'http://test').searchParams.get('url')).toBe('https://image.tmdb.org/t/p/original/fanart.jpg')
    expect(new URL(src, 'http://test').searchParams.get('q')).toBe('75')
    expect(art[0]).toHaveAttribute('loading', 'lazy')
    expect(art[0]).toHaveAttribute('aria-hidden', 'true')
    expect(art[0].className).toMatch(/opacity-\[0\.14\]/)
  })

  it('lists a managed title with no TMDB id as its own case, with links to chase the mapping', () => {
    // Sonarr manages The Wayfinders but has no TMDB id for it (TVDB→TMDB mapping
    // missing upstream), and TMDB's own lookup found none. It is not unmanaged,
    // and its local pin came from the name search, so it deserves the same
    // "check this" treatment with a different explanation.
    const data = renamedReport(null)
    data.providerOnly = {
      items: [
        { libraryRelativePath: 'tv/Never Mapped', tmdbId: null, source: 'sonarr', hasFile: false, providerPath: '/t/Never Mapped', externalIds: { tvdb: 999, imdb: 'tt0000001' } },
      ],
      total: 1,
      truncated: 0,
    }
    data.unmanaged = { items: ['movies/Big Buck Bunny'], total: 1, truncated: 0 }
    data.totals = { claimed: 2, managedUnidentified: 1 }
    data.managedUnidentified = {
      items: [
        {
          libraryRelativePath: 'tv/The Wayfinders',
          source: 'sonarr',
          title: 'The Wayfinders',
          year: 2025,
          externalIds: { tvdb: 470313, imdb: 'tt29712397' },
          hasFile: true,
          providerPath: '/processed_tv/The Wayfinders',
          localPin: { tmdbId: 123456, source: 'auto' },
        },
      ],
      total: 1,
      truncated: 0,
    }
    swrStates({
      report: { ...idle, data },
      status: { ...idle, data: { providers: [{ name: 'sonarr', lastFetch: { at: '2026-09-22T05:21:00.028Z', claims: 225, unidentified: 1 } }] } },
    })

    render(<IdentityReport />)

    expect(screen.getByText('Managed, but no TMDB id')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'The Wayfinders' })).toHaveAttribute('href', '/admin/media/tv?q=The%20Wayfinders')
    expect(screen.getByRole('link', { name: 'TVDB 470313' })).toHaveAttribute('href', 'https://www.thetvdb.com/dereferrer/series/470313')
    expect(screen.getByRole('link', { name: 'IMDb tt29712397' })).toHaveAttribute('href', 'https://www.imdb.com/title/tt29712397/')
    expect(screen.getByRole('link', { name: '123456' })).toHaveAttribute('href', 'https://www.themoviedb.org/tv/123456')
    expect(screen.getByText(/Neither Sonarr nor TMDB can confirm this match/)).toBeInTheDocument()
    // It counts toward the headline, and the unmanaged wording stays for the hand-added folder.
    expect(screen.getByText(/1 item needs attention/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Big Buck Bunny' })).toBeInTheDocument()
    // A provider-only row without a TMDB id shows the other ids instead of a dash.
    expect(screen.getByRole('link', { name: 'TVDB 999' })).toHaveAttribute('href', 'https://www.thetvdb.com/dereferrer/series/999')
    // The managers panel says how many titles lack an id.
    expect(screen.getByText(/knows 225 titles, 1 without a TMDB id/)).toBeInTheDocument()
  })

  it('tells a title TMDB lists more than once, and one whose lookup failed, apart from one TMDB does not have', () => {
    // The processor never chooses between several TMDB entries for one id, and
    // never reads a failed lookup as "no entry". Each row says which it is,
    // because each asks something different: pin one of these, wait, or check
    // the name match.
    const data = renamedReport(null)
    data.totals = { claimed: 3, managedUnidentified: 3 }
    data.managedUnidentified = {
      items: [
        {
          libraryRelativePath: 'tv/Twice Listed',
          source: 'sonarr',
          title: 'Twice Listed',
          externalIds: { imdb: 'tt0000010' },
          hasFile: true,
          localPin: { tmdbId: 999, source: 'sonarr' },
          unresolved: { reason: 'ambiguous', via: 'imdb', candidates: [999, 251234] },
        },
        {
          libraryRelativePath: 'tv/Lookup Down',
          source: 'sonarr',
          title: 'Lookup Down',
          externalIds: { tvdb: 4242 },
          hasFile: true,
          localPin: { tmdbId: 5150, source: 'sonarr' },
          unresolved: { reason: 'lookup-failed', via: 'tvdb', error: 'TMDB API request failed after 3 retries' },
        },
        {
          libraryRelativePath: 'tv/Not On TMDB',
          source: 'sonarr',
          title: 'Not On TMDB',
          externalIds: { tvdb: 7 },
          hasFile: true,
          localPin: null,
          unresolved: null,
        },
      ],
      total: 3,
      truncated: 0,
    }
    swrStates({ report: { ...idle, data } })

    render(<IdentityReport />)

    expect(screen.getByText(/TMDB's own id lookup gave no single answer either: it found none, found several, or failed/)).toBeInTheDocument()

    const twice = screen.getByRole('link', { name: 'Twice Listed' }).closest('tr')
    expect(within(twice).getByText(/TMDB has 2 entries for this title's IMDb id/)).toBeInTheDocument()
    expect(within(twice).getByText(/The media server will not choose between them\. Pin the right one by hand\./)).toBeInTheDocument()
    expect(within(twice).getByRole('link', { name: '251234' })).toHaveAttribute('href', 'https://www.themoviedb.org/tv/251234')
    // 999 is both the pin the library is using and one of the two candidates.
    expect(within(twice).getAllByRole('link', { name: '999' })).toHaveLength(2)
    expect(within(twice).queryByText(/Neither Sonarr nor TMDB/)).toBeNull()

    const down = screen.getByRole('link', { name: 'Lookup Down' }).closest('tr')
    expect(within(down).getByText(/TMDB's lookup by TVDB id failed on the last check, so this title's id is not known right now\. Nothing was changed/)).toBeInTheDocument()
    expect(within(down).queryByText(/Neither Sonarr nor TMDB/)).toBeNull()

    const none = screen.getByRole('link', { name: 'Not On TMDB' }).closest('tr')
    expect(within(none).getByText(/Neither Sonarr nor TMDB has a TMDB entry for it/)).toBeInTheDocument()
  })

  it('falls back to a spelling match when the catalog has no id for the folder', () => {
    swrStates({ report: { ...idle, data: renamedReport(null) } })

    render(<IdentityReport />)

    expect(screen.getByText(/probably renamed/i)).toHaveTextContent(/on disk as The End\?$/)
    expect(screen.queryByText(/same TMDB id/)).not.toBeInTheDocument()
    expect(screen.getByText(/Radarr knows it as The End!/)).toBeInTheDocument()
  })

  it('says "and N more" when the processor capped a list', () => {
    swrStates({
      report: {
        ...idle,
        data: {
          at: '2026-09-22T12:00:00.000Z',
          totals: { claimed: 0 },
          written: { items: [], total: 0, truncated: 0 },
          conflicts: { items: [], total: 0, truncated: 0 },
          providerOnly: { items: [], total: 0, truncated: 0 },
          unmanaged: { items: ['movies/A'], total: 235, truncated: 234 },
          providerConflicts: { items: [], total: 0, truncated: 0 },
          errors: { items: [], total: 0, truncated: 0 },
        },
      },
    })
    render(<IdentityReport />)
    expect(screen.getByText('1 of 235, and 234 more')).toBeInTheDocument()
  })

  it('names a processor build that predates the endpoints instead of showing "HTTP 404"', () => {
    swrStates({ report: { ...idle, error: new Error('HTTP 404: Not Found') } })
    render(<IdentityReport />)
    expect(screen.getByText(/needs an update before this page can work/i)).toBeInTheDocument()
    expect(screen.getByText(/predates the identity-provider release/i)).toBeInTheDocument()
    expect(screen.queryByText(/HTTP 404/)).not.toBeInTheDocument()
  })

  it('treats an unreachable processor as a restart in progress and offers a retry', () => {
    const mutate = jest.fn()
    swrStates({ report: { ...idle, mutate, error: new Error('Server error (502): Bad Gateway') } })
    render(<IdentityReport />)
    expect(screen.getByText(/is not answering/i)).toBeInTheDocument()
    expect(screen.getByText(/starting up or mid-restart/i)).toBeInTheDocument()
    expect(screen.getByText('Server error (502): Bad Gateway')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(mutate).toHaveBeenCalled()
  })
})

describe('a stale report', () => {
  const { reportAgeMs, formatAge, STALE_AFTER_MS } = require('@components/Admin/Identity/IdentityReport')
  const NOW = Date.parse('2026-09-22T05:30:00.000Z')
  const baseReport = {
    reason: 'scan-tick',
    durationMs: 444,
    totals: { claimed: 1 },
    written: { items: [], total: 0, truncated: 0 },
    conflicts: { items: [], total: 0, truncated: 0 },
    providerOnly: { items: [], total: 0, truncated: 0 },
    unmanaged: { items: [], total: 0, truncated: 0 },
    providerConflicts: { items: [], total: 0, truncated: 0 },
    errors: { items: [], total: 0, truncated: 0 },
  }

  let nowSpy
  beforeEach(() => {
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW)
    global.fetch = jest.fn()
  })
  afterEach(() => nowSpy.mockRestore())

  it('measures age off the report timestamp and formats it for a person', () => {
    expect(reportAgeMs({ at: '2026-09-22T05:21:00.000Z' }, NOW)).toBe(9 * 60_000)
    expect(reportAgeMs({ at: 'not a date' }, NOW)).toBeNull()
    expect(reportAgeMs({}, NOW)).toBeNull()
    expect(formatAge(20_000)).toBe('just now')
    expect(formatAge(9 * 60_000)).toBe('9 min ago')
    expect(formatAge(125 * 60_000)).toBe('2 h 5 min ago')
    expect(STALE_AFTER_MS).toBe(5 * 60_000)
  })

  it('shows the age, says the report is stale, and refreshes from the arrs on its own once', async () => {
    // The processor tick that would rebuild this report is nine minutes into an
    // artwork sweep; an admin who just fixed a path in Radarr sees a report
    // that predates the fix. The page must say so and go get a fresh one.
    const fresh = { ...baseReport, at: '2026-09-22T05:30:00.000Z', reason: 'manual' }
    global.fetch.mockResolvedValue({ ok: true, json: async () => fresh })
    const mutate = jest.fn()
    swrStates({ report: { ...idle, mutate, data: { ...baseReport, at: '2026-09-22T05:21:00.000Z' } } })

    render(<IdentityReport />)

    expect(screen.getByTestId('report-age')).toHaveTextContent('(9 min ago)')
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))
    expect(global.fetch.mock.calls[0][0]).toMatch(/\/identity\/reconcile$/)
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(fresh, { revalidate: false }))
    // Quiet on success: no toast for an automatic refresh, just the banner.
    expect(mockToast.success).not.toHaveBeenCalled()
  })

  it('leaves a fresh report alone', () => {
    swrStates({ report: { ...idle, data: { ...baseReport, at: '2026-09-22T05:28:30.000Z' } } })
    render(<IdentityReport />)
    expect(screen.getByTestId('report-age')).toHaveTextContent('(1 min ago)')
    expect(global.fetch).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('does not loop when the refreshed report is still stale', async () => {
    const stillStale = { ...baseReport, at: '2026-09-22T05:21:00.000Z' }
    global.fetch.mockResolvedValue({ ok: true, json: async () => stillStale })
    swrStates({ report: { ...idle, data: stillStale } })

    const { rerender } = render(<IdentityReport />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))
    rerender(<IdentityReport />)
    rerender(<IdentityReport />)
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status')).toHaveTextContent(/9 min ago/)
  })
})

describe('a processor that keeps the report fresh itself', () => {
  // Newer processors run their own reconcile job and publish checkedAt (last
  // look), at (last change) and staleAfterMs (their threshold). The page must
  // trust those and stop triggering reconciles from a page view.
  const { selfRefreshing, staleThresholdMs, reportAgeMs } = require('@components/Admin/Identity/IdentityReport')
  const NOW = Date.parse('2026-09-22T05:30:00.000Z')
  const fresh = {
    at: '2026-09-22T05:21:00.000Z',
    checkedAt: '2026-09-22T05:29:30.000Z',
    checkedReason: 'identity-tick',
    unchanged: true,
    staleAfterMs: 180_000,
    reason: 'scan-tick',
    durationMs: 444,
    totals: { claimed: 1 },
    perType: { movie: { onDisk: 834, claimed: 878, covered: true }, tv: { onDisk: 223, claimed: 225, covered: true } },
    written: { items: [], total: 0, truncated: 0 },
    conflicts: { items: [], total: 0, truncated: 0 },
    providerOnly: { items: [], total: 0, truncated: 0 },
    unmanaged: { items: [], total: 0, truncated: 0 },
    providerConflicts: { items: [], total: 0, truncated: 0 },
    errors: { items: [], total: 0, truncated: 0 },
  }

  let nowSpy
  beforeEach(() => {
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW)
    global.fetch = jest.fn()
  })
  afterEach(() => nowSpy.mockRestore())

  it('reads age from checkedAt and the threshold from staleAfterMs', () => {
    expect(selfRefreshing(fresh)).toBe(true)
    expect(selfRefreshing({ at: fresh.at })).toBe(false)
    expect(staleThresholdMs(fresh)).toBe(180_000)
    expect(staleThresholdMs({ at: fresh.at })).toBe(5 * 60_000)
    expect(reportAgeMs(fresh, NOW)).toBe(30_000)
    expect(reportAgeMs({ at: fresh.at }, NOW)).toBe(9 * 60_000)
  })

  it('shows a recent check with an older last change, and never refreshes on its own', () => {
    swrStates({ report: { ...idle, data: fresh } })
    render(<IdentityReport />)
    const age = screen.getByTestId('report-age')
    expect(age).toHaveTextContent('(just now)')
    expect(age).toHaveTextContent(/by the regular check/)
    expect(age).toHaveTextContent(/nothing has changed since/)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('says the regular check may have stopped, instead of reconciling from the page, when checkedAt is old', () => {
    swrStates({ report: { ...idle, data: { ...fresh, checkedAt: '2026-09-22T05:20:00.000Z' } } })
    const { rerender } = render(<IdentityReport />)
    rerender(<IdentityReport />)
    expect(screen.getByTestId('report-age')).toHaveTextContent('(10 min ago)')
    expect(screen.getByRole('status')).toHaveTextContent(/regular check may have stopped/i)
    expect(screen.getByRole('status')).toHaveTextContent(/normally checks every 60 seconds/i)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('names a media type whose manager did not answer, and keeps it out of "unmanaged"', () => {
    swrStates({
      report: {
        ...idle,
        data: { ...fresh, perType: { ...fresh.perType, movie: { onDisk: 834, claimed: 0, covered: false } } },
      },
    })
    render(<IdentityReport />)
    expect(screen.getByText(/movies were not checked this pass because their manager did not answer/i)).toBeInTheDocument()
  })

  it('reads a webhook-driven check as a notification from that manager', () => {
    swrStates({ report: { ...idle, data: { ...fresh, checkedReason: 'radarr-webhook', unchanged: false } } })
    render(<IdentityReport />)
    expect(screen.getByTestId('report-age')).toHaveTextContent(/after Radarr sent a notification/)
    expect(screen.getByTestId('report-age')).toHaveTextContent(/took 444 ms/)
  })
})

describe('polling while the processor is not ready', () => {
  const { swrOptions } = require('@components/Admin/Identity/IdentityReport')

  it('polls every 10 s while initializing and every minute once a report exists', () => {
    expect(swrOptions.refreshInterval({ enabled: true, pending: true })).toBe(10_000)
    expect(swrOptions.refreshInterval({ totals: {} })).toBe(60_000)
    expect(swrOptions.refreshInterval(undefined)).toBe(60_000)
  })

  it('keeps retrying an unreachable processor every 15 s, forever', () => {
    jest.useFakeTimers()
    try {
      const revalidate = jest.fn()
      swrOptions.onErrorRetry(new Error('Server error (502): Bad Gateway'), 'k', {}, revalidate, { retryCount: 7 })
      expect(revalidate).not.toHaveBeenCalled()
      jest.advanceTimersByTime(15_000)
      expect(revalidate).toHaveBeenCalledWith({ retryCount: 7 })
    } finally {
      jest.useRealTimers()
    }
  })

  it('never retries a processor build that lacks the endpoints', () => {
    jest.useFakeTimers()
    try {
      const revalidate = jest.fn()
      swrOptions.onErrorRetry(new Error('HTTP 404: Not Found'), 'k', {}, revalidate, { retryCount: 0 })
      jest.advanceTimersByTime(60_000)
      expect(revalidate).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('leftover copies', () => {
  const { LeftoversSection, formatBytes } = require('@components/Admin/Identity/IdentityReport')

  // Production's cases: Radarr tracks Nobody's remux, so the 1080p copy only
  // takes space; Radarr swapped Elio's Dolby Vision release for an SDR one,
  // so its "leftover" is the better copy.
  const data = {
    enabled: true,
    leftovers: [
      {
        mediaType: 'movie', libraryRelativePath: 'movies/Elio', title: 'Elio', episode: null,
        file: 'Elio.2025.Hybrid.2160p.WEB-DL.DV.HDR.mp4', size: 18606230244, isPrimary: false,
        keep: 'Elio.2025.2160p.SDR.WEB-DL.mp4', betterThanKept: true,
      },
      {
        mediaType: 'movie', libraryRelativePath: 'movies/Nobody', title: 'Nobody', episode: null,
        file: 'Nobody.2021.1080p.BluRay.iVy.mp4', size: 4322151904, isPrimary: true,
        keep: 'Nobody.2021.2160p.Remux.mkv', betterThanKept: false,
      },
      {
        mediaType: 'tv', libraryRelativePath: 'tv/Alien - Earth', title: 'Alien - Earth', episode: 'S01E01',
        file: 'Alien - Earth - S01E01 - Neverland WEBDL-1080p.mp4', size: 2605644608, isPrimary: false,
        keep: 'Alien - Earth - S01E01 - Neverland WEBDL-2160p Proper.mp4', betterThanKept: false,
      },
    ],
    reclaimableBytes: 4322151904 + 2605644608,
    unverified: 2,
  }

  it('lists each leftover with its size and the copy that is kept', () => {
    render(<LeftoversSection data={data} managers="Radarr and Sonarr" />)
    expect(screen.getByText('Leftover copies')).toBeInTheDocument()
    expect(screen.getByText('Nobody.2021.1080p.BluRay.iVy.mp4')).toBeInTheDocument()
    expect(screen.getByText('Nobody.2021.2160p.Remux.mkv')).toBeInTheDocument()
    expect(screen.getByText('4.3 GB')).toBeInTheDocument()
    expect(screen.getByText('S01E01')).toBeInTheDocument()
    expect(screen.getByText(/still the copy that plays/i)).toBeInTheDocument()
  })

  it('warns instead of inviting a delete when the leftover is the better copy', () => {
    render(<LeftoversSection data={data} managers="Radarr and Sonarr" />)
    expect(screen.getByText(/better than the one Radarr keeps/i)).toBeInTheDocument()
    // Elio's 18.6 GB is not counted as space to reclaim.
    expect(screen.getByText(/frees 6\.9 GB/)).toBeInTheDocument()
    expect(screen.getByText(/2 more titles have several files that no manager tracks/)).toBeInTheDocument()
  })

  it('shows nothing for a processor without the endpoint or with no managers', () => {
    const { container } = render(<LeftoversSection data={undefined} managers="Radarr" />)
    expect(container).toBeEmptyDOMElement()
    render(<LeftoversSection data={{ enabled: false }} managers="Radarr" />)
    expect(screen.queryByText('Leftover copies')).not.toBeInTheDocument()
  })

  it('the page asks the processor for its leftovers', () => {
    swrStates({ report: { ...idle, data: { enabled: false } } })
    render(<IdentityReport />)
    expect(mockUseSWR.mock.calls.map(([key]) => String(key))).toContain('/api/authenticated/admin/identity/leftovers')
  })

  it('formats sizes in decimal units', () => {
    expect(formatBytes(45069992695)).toBe('45.1 GB')
    expect(formatBytes(850_000_000)).toBe('850 MB')
    expect(formatBytes(null)).toBe('—')
  })
})
