/**
 * The Library page's "Free up space" tab, the admin sidebar and the top bar's
 * search (src/components/Admin/Library, src/components/Admin/Sidebar).
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'

const mockSetKept = jest.fn()
jest.mock('@src/lib/adminLibrary/keepActions', () => ({ setKeptAction: (...args) => mockSetKept(...args) }))
const mockCheckRemovals = jest.fn()
const mockDeleteTitle = jest.fn()
const mockWatchTitle = jest.fn()
jest.mock('@src/lib/adminLibrary/removalActions', () => ({
  checkRemovalsAction: (...args) => mockCheckRemovals(...args),
  deleteTitleAction: (...args) => mockDeleteTitle(...args),
  watchTitleAction: (...args) => mockWatchTitle(...args),
}))
jest.mock('next/image', () => ({ __esModule: true, default: () => null }))

const mockPush = jest.fn()
const mockRefresh = jest.fn()
let mockPath = '/admin'
let mockQuery = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
  usePathname: () => mockPath,
  useSearchParams: () => new URLSearchParams(mockQuery),
}))
let mockSidebar
jest.mock('swr', () => ({ __esModule: true, default: () => ({ data: mockSidebar }) }))
jest.mock('@src/utils', () => ({
  buildURL: (path) => path,
  fetcher: jest.fn(),
  classNames: (...args) => args.filter(Boolean).join(' '),
}))
jest.mock('@src/utils/config', () => ({ siteTitle: 'Test' }))
jest.mock('@components/Admin/Stats/MinimalServerStats', () => ({ __esModule: true, default: () => null }))
jest.mock('@components/Admin/Stats/ServerProcesses', () => ({ MinimalizedServerProcesses: () => null }))

const SpaceTab = require('@components/Admin/Library/SpaceTab').default
const AdminSidebar = require('@components/Admin/Sidebar/AdminSidebar').default
const LibrarySearch = require('@components/Admin/Sidebar/LibrarySearch').default

const GIB = 1024 ** 3
const click = (element) => act(async () => fireEvent.click(element))

describe('Free up space', () => {
  const row = (name, gb) => ({
    key: `movie:${name}`, href: `/admin/media/movies/${name}`, title: name, detail: '2019', posterURL: null, bytes: gb * GIB,
    rate: '40 GB per hour', watched: 'Never', people: null, added: 'Apr 2025',
  })
  const props = {
    suggestions: [row('One', 300), row('Two', 250), row('Three', 100)],
    total: 3,
    notSuggested: { watched: 293, watchlist: 88, new: 0, kept: 1 },
    room: { freeBytes: 700 * GIB, totalBytes: 40 * 1024 * GIB, perDayBytes: 100 * GIB, days: 7, drive: 'the media drive' },
  }
  const isTicked = (name) => screen.getByRole('checkbox', { name: `Tick ${name}` }).checked

  beforeEach(() => mockSetKept.mockReset().mockResolvedValue(undefined))

  test('says how long the room lasts and what is not suggested', () => {
    render(<SpaceTab {...props} />)
    expect(screen.getByRole('heading', { name: 'About 7 days of room left' })).toBeInTheDocument()
    expect(screen.getByText('700 GB free of 40.0 TB on the media drive. New media took about 100 GB a day this week.')).toBeInTheDocument()
    expect(screen.getByText(/Not suggested: 293 titles watched in the last 6 months, 88 on a watchlist, 1 you keep\.$/)).toBeInTheDocument()
  })

  test('a goal ticks just enough titles, best first, and shows what they buy', async () => {
    render(<SpaceTab {...props} />)
    await click(screen.getByRole('button', { name: '500 GB' }))
    expect(['One', 'Two', 'Three'].map(isTicked)).toEqual([true, true, false])
    expect(screen.getByText('2 titles, 550 GB')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'About 12 days of room, up from 7' })).toBeInTheDocument()

    await click(screen.getByRole('checkbox', { name: 'Tick Two' }))
    expect(screen.getByText('1 title, 300 GB')).toBeInTheDocument()
    await click(screen.getByRole('button', { name: 'Untick all' }))
    expect(screen.queryByRole('button', { name: 'Keep these' })).not.toBeInTheDocument()
  })

  test('a goal the suggestions cannot reach ticks them all and says so', async () => {
    render(<SpaceTab {...props} />)
    await click(screen.getByRole('button', { name: '1 TB' }))
    expect(['One', 'Two', 'Three'].map(isTicked)).toEqual([true, true, true])
    expect(screen.getByText('These are all the suggestions there are: 650 GB in total.')).toBeInTheDocument()
  })

  test('Keep takes a title off the list at once, and Undo puts it back', async () => {
    render(<SpaceTab {...props} />)
    await click(screen.getByRole('checkbox', { name: 'Tick One' }))
    await click(screen.getByRole('button', { name: 'Keep One' }))
    expect(mockSetKept).toHaveBeenLastCalledWith(['movie:One'], true)
    expect(screen.queryByRole('checkbox', { name: 'Tick One' })).not.toBeInTheDocument()
    expect(screen.getByText('Keeping One. It won’t be suggested again.')).toBeInTheDocument()
    expect(screen.queryByText(/^1 title,/)).not.toBeInTheDocument()

    await click(screen.getByRole('button', { name: 'Undo' }))
    expect(mockSetKept).toHaveBeenLastCalledWith(['movie:One'], false)
    expect(isTicked('One')).toBe(false)
  })

  test('a Keep that could not be saved puts the titles back and says so', async () => {
    mockSetKept.mockRejectedValue(new Error('offline'))
    render(<SpaceTab {...props} />)
    await click(screen.getByRole('button', { name: '500 GB' }))
    await click(screen.getByRole('button', { name: 'Keep these' }))
    expect(mockSetKept).toHaveBeenCalledWith(['movie:One', 'movie:Two'], true)
    expect(screen.getByText('That could not be saved. Try again.')).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  })

  describe('Delete', () => {
    const cleared = (name, gb, over = {}) => ({ key: `movie:${name}`, title: name, bytes: gb * GIB, problem: null, recycles: false, ...over })
    const dialog = () => screen.getByRole('dialog')
    const button = (name) => within(dialog()).getByRole('button', { name })

    /** Ticks titles and opens the dialog on them. */
    async function open(names, checks) {
      mockCheckRemovals.mockReset().mockResolvedValue(checks)
      mockDeleteTitle.mockReset().mockResolvedValue({ status: 'deleted', bytes: 1 })
      mockWatchTitle.mockReset()
      mockRefresh.mockReset()
      render(<SpaceTab {...props} />)
      for (const name of names) await click(screen.getByRole('checkbox', { name: `Tick ${name}` }))
      await click(screen.getByRole('button', { name: 'Delete…' }))
    }

    test('shows what goes and what can’t, and deletes nothing on Cancel', async () => {
      await open(['One', 'Two'], [cleared('One', 300), cleared('Two', 250, { problem: 'It is on a watchlist.' })])
      expect(mockCheckRemovals).toHaveBeenCalledWith(['movie:One', 'movie:Two'])
      expect(within(dialog()).getByRole('heading', { name: 'Delete One?' })).toBeInTheDocument()
      expect(within(dialog()).getByText('This frees 300 GB. Their files are deleted from the server for good: it can’t be undone.')).toBeInTheDocument()
      expect(within(dialog()).getByText('It is on a watchlist.')).toBeInTheDocument()
      expect(button('Cancel')).toHaveFocus()

      await click(button('Cancel'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(mockDeleteTitle).not.toHaveBeenCalled()
      expect(isTicked('One')).toBe(true)
    })

    test('deletes only the ones that can go, and takes only the deleted ones off the list', async () => {
      await open(['One', 'Two', 'Three'], [cleared('One', 300), cleared('Two', 250), cleared('Three', 100, { problem: 'You keep it.' })])
      mockDeleteTitle
        .mockResolvedValueOnce({ status: 'deleted', bytes: 300 * GIB })
        .mockResolvedValueOnce({ status: 'unconfirmed', problem: 'Its folder is still there.' })
      await click(button('Delete 2 titles'))
      expect(mockDeleteTitle.mock.calls).toEqual([['movie:One'], ['movie:Two']])
      expect(within(dialog()).getByRole('heading', { name: 'Deleted 1 title, 300 GB' })).toBeInTheDocument()
      expect(within(dialog()).getByText('Its folder is still there.')).toBeInTheDocument()

      await click(button('Close'))
      expect(screen.queryByRole('checkbox', { name: 'Tick One' })).not.toBeInTheDocument()
      expect(isTicked('Two')).toBe(true)
      expect(mockRefresh).toHaveBeenCalledTimes(1)
    })

    test('can’t be closed while a title is being deleted, and stops after it when asked', async () => {
      await open(['One', 'Two'], [cleared('One', 300), cleared('Two', 250)])
      let finish
      mockDeleteTitle.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      await click(button('Delete 2 titles'))
      await act(async () => fireEvent.keyDown(dialog(), { key: 'Escape' }))
      expect(within(dialog()).getByText('Deleting…')).toBeInTheDocument()

      await click(button('Stop after this one'))
      await act(async () => finish({ status: 'deleted', bytes: 300 * GIB }))
      expect(mockDeleteTitle).toHaveBeenCalledTimes(1)
      expect(within(dialog()).getByText('The library stops listing them at its next sync. 1 title not started.')).toBeInTheDocument()
    })

    test('keeps watching a title that takes minutes', async () => {
      await open(['One'], [cleared('One', 300)])
      mockDeleteTitle.mockResolvedValue({ status: 'deleting' })
      mockWatchTitle.mockResolvedValueOnce({ status: 'deleting' }).mockResolvedValueOnce({ status: 'deleted' })
      await click(button('Delete 1 title'))
      expect(mockDeleteTitle).toHaveBeenCalledTimes(1)
      expect(mockWatchTitle.mock.calls).toEqual([['movie:One'], ['movie:One']])
      expect(within(dialog()).getByRole('heading', { name: 'Deleted 1 title, 300 GB' })).toBeInTheDocument()
    })

    test('stopping while one is still going says it goes on, and takes it off the list', async () => {
      await open(['One', 'Two'], [cleared('One', 300), cleared('Two', 250)])
      mockDeleteTitle.mockResolvedValue({ status: 'deleting' })
      let answer
      mockWatchTitle.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      await click(button('Delete 2 titles'))
      await click(button('Stop after this one'))
      await act(async () => answer({ status: 'deleting' }))
      expect(within(dialog()).getByRole('heading', { name: 'Still deleting' })).toBeInTheDocument()
      expect(within(dialog()).getByText('Its files are still being deleted. That goes on without this page.')).toBeInTheDocument()
      expect(mockDeleteTitle).toHaveBeenCalledTimes(1)

      await click(button('Close'))
      expect(screen.queryByRole('checkbox', { name: 'Tick One' })).not.toBeInTheDocument()
      expect(isTicked('Two')).toBe(true)
    })

    test('an answer that never comes ends it, without a claim either way', async () => {
      await open(['One', 'Two'], [cleared('One', 300), cleared('Two', 250)])
      mockDeleteTitle.mockRejectedValue(new Error('offline'))
      await click(button('Delete 2 titles'))
      expect(mockDeleteTitle).toHaveBeenCalledTimes(1)
      expect(within(dialog()).getByRole('heading', { name: 'It isn’t known what was deleted' })).toBeInTheDocument()
    })

    test('does not promise space that a recycling bin still holds', async () => {
      await open(['One'], [cleared('One', 300, { recycles: true })])
      expect(within(dialog()).getByText(/^Their files move to the recycling bin/)).toBeInTheDocument()
      expect(within(dialog()).queryByText(/can’t be undone/)).not.toBeInTheDocument()
    })

    test('offers no delete when nothing can go, or the check fails', async () => {
      await open(['One'], [cleared('One', 300, { problem: 'Radarr isn’t set up on this server.' })])
      expect(within(dialog()).getByRole('heading', { name: 'None of these can be deleted' })).toBeInTheDocument()
      expect(within(dialog()).queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument()
      await click(button('Close'))

      mockCheckRemovals.mockRejectedValue(new Error('offline'))
      await click(screen.getByRole('button', { name: 'Delete…' }))
      expect(within(dialog()).getByRole('heading', { name: 'That could not be checked' })).toBeInTheDocument()
      expect(within(dialog()).queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument()
    })
  })

  test('works without a known drive, and with nothing to suggest', () => {
    const { rerender } = render(<SpaceTab {...props} room={null} />)
    expect(screen.getByText(/the room left isn’t known/)).toBeInTheDocument()
    rerender(<SpaceTab {...props} room={{ ...props.room, perDayBytes: 0, days: null }} suggestions={[]} total={0} />)
    expect(screen.getByText(/Nothing new arrived this week/)).toBeInTheDocument()
    expect(screen.getByText(/^Nothing to suggest/)).toBeInTheDocument()
  })
})

describe('the sidebar', () => {
  const person = (n, paused = false) => ({ userId: `u${n}`, name: `Person ${n}`, title: `Title ${n}`, paused })
  beforeEach(() => {
    mockPath = '/admin'
    mockSidebar = undefined
  })

  test('has no counts and no Watching now before its data arrives, or when nothing is going on', () => {
    const { rerender } = render(<AdminSidebar />)
    expect(screen.getByRole('link', { name: 'Users' })).toBeInTheDocument()
    mockSidebar = { watching: [], usersToApprove: 0, deletionRequests: 0, daysOfRoom: null }
    rerender(<AdminSidebar key="loaded" />)
    expect(screen.getByRole('link', { name: 'Library' })).toBeInTheDocument()
    expect(screen.queryByText('Watching now')).not.toBeInTheDocument()
    expect(screen.queryByText('Your teams')).not.toBeInTheDocument()
  })

  test('counts what waits for an admin on the entries it waits under', () => {
    mockSidebar = { watching: [], usersToApprove: 2, deletionRequests: 1, daysOfRoom: 0 }
    render(<AdminSidebar />)
    expect(screen.getByRole('link', { name: 'Users 2 waiting for approval' })).toHaveAttribute('href', '/admin/users')
    expect(screen.getByRole('link', { name: 'Deletion Requests 1 open' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Library <1 day of room left on the media drive' })).toBeInTheDocument()
  })

  test('names three people at most, then how many more', () => {
    mockSidebar = { watching: [person(1), person(2, true), person(3), person(4), person(5)], usersToApprove: 0, deletionRequests: 0, daysOfRoom: null }
    render(<AdminSidebar />)
    const links = within(screen.getByRole('list', { name: 'Watching now' })).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['Person 1 Title 1', 'Person 2 Title 2, paused', 'Person 3 Title 3', '2 more'])
    expect(links[0]).toHaveAttribute('href', '/admin#live-activity')
  })

  test('marks the Library on its own page and in the editors, and the dashboard only on its own', () => {
    mockPath = '/admin/media/movies/123'
    render(<AdminSidebar />)
    const current = screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page')
    expect(current.map((link) => link.textContent)).toEqual(['Library'])
  })
})

describe('the top bar’s search', () => {
  const type = (value) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
  beforeEach(() => mockPush.mockReset())

  test('opens the Library with what was typed', async () => {
    mockPath = '/admin/users'
    mockQuery = 'q=someone'
    render(<LibrarySearch />)
    expect(screen.getByRole('searchbox')).toHaveValue('')
    type(' the end? ')
    await act(async () => fireEvent.submit(screen.getByRole('search')))
    expect(mockPush).toHaveBeenCalledWith('/admin/media?q=the+end%3F')
  })

  test('on the Library it keeps what is chosen there, and emptying it shows everything again', async () => {
    mockPath = '/admin/media'
    mockQuery = 'q=heat&type=movies&page=3'
    render(<LibrarySearch />)
    expect(screen.getByRole('searchbox')).toHaveValue('heat')
    await act(async () => type(''))
    expect(mockPush).toHaveBeenCalledWith('/admin/media?type=movies')
  })
})
