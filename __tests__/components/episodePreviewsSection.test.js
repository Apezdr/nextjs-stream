import { act, fireEvent, render, screen } from '@testing-library/react'

const mockSave = jest.fn()
jest.mock('@src/utils/actions/admin_settings', () => ({ updateEpisodePreviews: (data) => mockSave(data) }))
const mockAsk = jest.fn()
jest.mock('@src/lib/captions/askProcessors', () => ({ askProcessors: (path) => mockAsk(path) }))
jest.mock('react-toastify', () => ({ toast: { error: jest.fn() } }))

import EpisodePreviewsSection from '@components/Admin/Settings/EpisodePreviewsSection'

const answer = (id, overrides = {}) => ({ id, label: id, error: null, httpStatus: 200, body: null, ...overrides })
const describing = (...routes) => ({ body: { endpoints: { clips: { routes } } } })
const NEW = describing('/videoClip/movie/:movieName', '/videoClip/tv/:showName/:season/:episode/clip.mp4')
const OLD = describing('/videoClip/movie/:movieName', '/videoClip/tv/:showName/:season/:episode')
const show = async (enabled) => render(await EpisodePreviewsSection({ enabled }))

beforeEach(() => {
  jest.clearAllMocks()
  mockSave.mockResolvedValue(undefined)
})

it('asks no processor while it is off, and turns it on at once', async () => {
  await show(false)
  expect(mockAsk).not.toHaveBeenCalled()
  const toggle = screen.getByRole('switch', { name: 'Episode Previews' })
  expect(toggle).not.toBeChecked()
  await act(async () => {
    fireEvent.click(toggle)
  })
  expect(mockSave.mock.calls[0][0].get('enabled')).toBe('true')
})

it('names only the processors that cannot make previews, and says why', async () => {
  mockAsk.mockResolvedValue([
    answer('Den', NEW),
    answer('Attic', OLD),
    answer('Garage', { error: 'Its media processor did not answer' }),
    answer('Shed', { body: {} }),
  ])
  await show(true)
  expect(screen.getByRole('switch')).toBeChecked()
  expect(screen.queryByText(/Den/)).toBeNull()
  expect(screen.getByText(/Attic/).closest('p')).toHaveTextContent('too old to make episode previews: update it')
  expect(screen.getByText(/Garage/).closest('p')).toHaveTextContent('Garage: Its media processor did not answer')
  expect(screen.getByText(/Shed/).closest('p')).toHaveTextContent('too old')
})
