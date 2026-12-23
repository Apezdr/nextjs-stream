/**
 * The Library page's "Free up space" tab, the admin sidebar and the top bar's
 * search (src/components/Admin/Library, src/components/Admin/Sidebar).
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'

const mockSetKept = jest.fn()
jest.mock('@src/lib/adminLibrary/keepActions', () => ({ setKeptAction: (...args) => mockSetKept(...args) }))
jest.mock('next/image', () => ({ __esModule: true, default: () => null }))

const mockPush = jest.fn()
let mockPath = '/admin'
let mockQuery = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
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
