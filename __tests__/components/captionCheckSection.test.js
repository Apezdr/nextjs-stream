import { act, fireEvent, render, screen, within } from '@testing-library/react'

const mockSave = jest.fn()
jest.mock('@src/utils/actions/admin_settings', () => ({ updateCaptionCheck: (data) => mockSave(data) }))
const mockGetCaptionChecks = jest.fn()
jest.mock('@src/lib/captions/captionChecks', () => ({ getCaptionChecks: () => mockGetCaptionChecks() }))
const mockToast = { error: jest.fn() }
jest.mock('react-toastify', () => ({ toast: { error: (...args) => mockToast.error(...args) } }))

import CaptionCheckSection from '@components/Admin/Settings/CaptionCheckSection'

const server = (overrides = {}) => ({
  id: 'default',
  label: 'Default',
  error: null,
  problem: null,
  since: '2026-12-01T00:00:00.000Z',
  waiting: 0,
  counts: { fits: 0, wouldReject: 0, unchecked: 0 },
  items: [],
  ...overrides,
})
const item = (overrides = {}) => ({
  path: 'movies/A Film/a.es.srt',
  mediaType: 'movie',
  title: 'A Film',
  season: null,
  episode: null,
  languageName: 'Spanish',
  summary: 'It is 14 seconds late all the way through',
  wouldReject: true,
  checkedAt: '2026-12-02T00:00:00.000Z',
  ...overrides,
})
const show = async (enabled = true) => render(await CaptionCheckSection({ enabled }))

beforeEach(() => {
  jest.clearAllMocks()
  mockSave.mockResolvedValue(undefined)
  mockGetCaptionChecks.mockResolvedValue([server()])
})

it('asks no processor while the check is off, and turns it on at once', async () => {
  await show(false)
  expect(mockGetCaptionChecks).not.toHaveBeenCalled()

  const toggle = screen.getByRole('switch', { name: 'Check New Captions' })
  expect(toggle).not.toBeChecked()
  await act(async () => {
    fireEvent.click(toggle)
  })
  expect(mockSave.mock.calls[0][0].get('enabled')).toBe('true')
})

it('says so when the change could not be saved, and shows how it stands', async () => {
  mockSave.mockRejectedValue(new Error('No database'))
  await show(false)
  await act(async () => {
    fireEvent.click(screen.getByRole('switch'))
  })
  expect(mockToast.error).toHaveBeenCalledWith('No database')
  expect(screen.getByRole('switch')).not.toBeChecked()
})

it('lists the captions that look wrong, and apart from them those it could not check', async () => {
  mockGetCaptionChecks.mockResolvedValue([
    server({
      waiting: 2,
      counts: { fits: 7, wouldReject: 1, unchecked: 1 },
      items: [
        item(),
        item({
          path: 'tv/A Show/Season 1/b.en.srt', mediaType: 'tv', title: 'A Show', season: 1, episode: 2,
          languageName: 'English', summary: 'Too little speech to tell', wouldReject: false,
        }),
      ],
    }),
  ])
  await show()

  expect(screen.getByText('7 fit · 1 look wrong · 1 could not be checked · 2 waiting')).toBeInTheDocument()
  const wrong = within(screen.getByRole('list', { name: 'Captions that look wrong' })).getAllByRole('listitem')
  expect(wrong).toHaveLength(1)
  expect(wrong[0]).toHaveTextContent('A Film Spanish')
  expect(wrong[0]).toHaveTextContent('It is 14 seconds late all the way through')
  expect(wrong[0]).toHaveTextContent('a.es.srt')
  expect(screen.getByText('Too little speech to tell').closest('details')).toHaveTextContent('A Show S01E02')
})

it('says when there is nothing yet, and what keeps a server from checking', async () => {
  mockGetCaptionChecks.mockResolvedValue([
    server({ problem: 'whisper-cli is not installed' }),
    server({ id: 'server2', label: 'Attic', error: 'Its media processor did not answer' }),
  ])
  await show()
  expect(screen.getByText(/No new captions yet/)).toHaveTextContent('Default: No new captions yet')
  expect(screen.getByText(/whisper-cli is not installed/)).toBeInTheDocument()
  expect(screen.getByText(/did not answer/)).toHaveTextContent('Attic: Its media processor did not answer')
})
