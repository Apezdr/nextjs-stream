/**
 * The banner follows the checks an open page makes.
 *
 * Before: the status the page loaded with came back whenever nothing was wrong
 * any more, so "Can't reach Default" stayed up until a reload.
 */
import { fireEvent, render, screen } from '@testing-library/react'

let mockContext
jest.mock('next/navigation', () => ({ usePathname: () => '/list' }))
jest.mock('@src/contexts/SystemStatusContext', () => ({
  useSystemStatus: () => ({ status: mockContext, loading: false, refetch: jest.fn() }),
}))
jest.mock('next/server', () => ({ connection: async () => {} }))
jest.mock('@src/lib/cachedAuth', () => ({ getSession: async () => ({ user: { id: 'user-1' } }) }))
const mockGetStatus = jest.fn()
jest.mock('@src/utils/getProcessedSystemStatus', () => ({ getSystemStatusFor: () => mockGetStatus() }))

const StatusBannerClient = require('@components/system/StatusBannerClient').default
const ServerStatusBanner = require('@components/system/ServerStatusBanner').default

const UNREACHABLE = { level: 'unknown', message: "Can't reach Default." }
// What SystemStatusContext holds before its first answer
const PLACEHOLDER = { overall: { level: 'normal', message: 'All systems operational' }, servers: [] }
const answered = (overall, server = {}) => ({
  overall: { updatedAt: '2026-01-01T00:00:00.000Z', ...overall },
  servers: [{ serverId: 'default', level: overall.level, ...server }],
})

test('shows what the page loaded with until the first answer, and goes once the server is back', () => {
  mockContext = PLACEHOLDER
  const { rerender, container } = render(<StatusBannerClient status={UNREACHABLE} />)
  expect(screen.getByText("Can't reach Default.")).toBeInTheDocument()

  mockContext = answered({ level: 'normal', message: 'All systems operational.' })
  rerender(<StatusBannerClient status={UNREACHABLE} />)
  expect(container).toBeEmptyDOMElement()
})

test('comes back after a dismissal when the server is lost a second time', () => {
  mockContext = answered(UNREACHABLE)
  const { rerender, container } = render(<StatusBannerClient status={UNREACHABLE} />)
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(container).toBeEmptyDOMElement()

  mockContext = answered({ level: 'normal' })
  rerender(<StatusBannerClient status={UNREACHABLE} />)
  mockContext = answered(UNREACHABLE)
  rerender(<StatusBannerClient status={UNREACHABLE} />)
  expect(screen.getByText("Can't reach Default.")).toBeInTheDocument()
})

describe('in production, on a page load', () => {
  const env = process.env.NODE_ENV
  beforeAll(() => {
    process.env.NODE_ENV = 'production'
  })
  afterAll(() => {
    process.env.NODE_ENV = env
  })

  test('a server that missed one check shows nothing, until the page finds it missing too', async () => {
    mockGetStatus.mockResolvedValue(answered({ level: 'normal' }, { level: 'unknown', checkMissed: true }))
    mockContext = PLACEHOLDER
    const banner = await ServerStatusBanner()
    const { rerender, container } = render(banner)
    expect(container).toBeEmptyDOMElement()

    mockContext = answered(UNREACHABLE)
    rerender(<StatusBannerClient {...banner.props} />)
    expect(screen.getByText("Can't reach Default.")).toBeInTheDocument()
  })

  test('nothing is rendered when every server answered', async () => {
    mockGetStatus.mockResolvedValue(answered({ level: 'normal' }))
    expect(await ServerStatusBanner()).toBeNull()
  })
})
