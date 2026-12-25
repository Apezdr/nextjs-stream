/**
 * The admin Transcoder card's sessions: which ones are low-priority work, from
 * the `priority` of each /admin/sessions row, as the card's data passes it on.
 */
import { render, screen, within } from '@testing-library/react'

const mockUseSWR = jest.fn()
jest.mock('swr', () => ({ __esModule: true, default: (...args) => mockUseSWR(...args) }))
jest.mock('@src/utils', () => ({ fetcher: jest.fn() }))
jest.mock('@components/Admin/BaseComponents', () => ({ MaterialButton: () => null }))

const TranscoderSessions = require('@components/Admin/Stats/TranscoderSessions').default
const { shapeTranscoderDashboard } = require('@src/utils/admin/transcoderSessionsJoin')

const session = (id, kind, file, extra = {}) => ({
  id,
  kind,
  path_key: Buffer.from(`movies/${file}`).toString('base64url'),
  encoder: kind === 'audio' ? 'aac' : 'qsv',
  outputs: 6,
  head: 10,
  ahead: 4,
  idle_ms: id,
  age_ms: 5000,
  speed: 2,
  reason: 'cold',
  ...extra,
})

function show(sessions) {
  const data = shapeTranscoderDashboard(
    [{ serverId: 'default', endpoint: 'https://t.example', result: { ok: true, ms: 4, data: { schema: 1, sessions } } }],
    new Map(),
    new Map()
  )
  mockUseSWR.mockReturnValue({ data, mutate: jest.fn(), isValidating: false })
  render(<TranscoderSessions />)
}

const rowOf = (file) => within(screen.getByText(file).closest('li'))

it('marks the low-priority sessions and no others', () => {
  show([
    session(1, 'video', 'clip.mkv', { priority: 'low' }),
    session(2, 'audio', 'clip.mkv', { priority: 'low' }),
    session(3, 'video', 'watched.mkv', { priority: 'normal' }),
    session(4, 'audio', 'watched.mkv', { priority: 'normal' }),
  ])

  expect(screen.getAllByText('Low priority')).toHaveLength(1)
  expect(rowOf('clip.mkv').getByText('Low priority')).toBeInTheDocument()
  expect(rowOf('clip.mkv').getByText('Audio · AAC · 1 rendition · low priority')).toBeInTheDocument()
  expect(rowOf('watched.mkv').queryByText(/low priority/i)).toBeNull()
})

it('tells them apart where a title has both', () => {
  show([
    session(1, 'video', 'both.mkv', { priority: 'normal' }),
    session(2, 'video', 'both.mkv', { priority: 'low' }),
    session(3, 'audio', 'both.mkv', { priority: 'normal' }),
    session(4, 'audio', 'both.mkv', { priority: 'low' }),
  ])

  const row = rowOf('both.mkv')
  expect(row.getAllByText('Low priority')).toHaveLength(1)
  expect(row.getByText('Current')).toBeInTheDocument()
  // Not taken for a slot kept after a seek
  expect(row.queryByText('Parked')).toBeNull()
  expect(row.getByText('Audio · AAC · 2 renditions · 1 low priority')).toBeInTheDocument()
})

it('shows an older transcoder’s sessions, which have no priority, as it always did', () => {
  show([session(1, 'video', 'old.mkv'), session(2, 'video', 'old.mkv'), session(3, 'audio', 'old.mkv')])

  expect(screen.queryByText(/low priority/i)).toBeNull()
  expect(rowOf('old.mkv').getByText('Current')).toBeInTheDocument()
  expect(rowOf('old.mkv').getByText('Parked')).toBeInTheDocument()
  expect(rowOf('old.mkv').getByText('Audio · AAC · 1 rendition')).toBeInTheDocument()
})
