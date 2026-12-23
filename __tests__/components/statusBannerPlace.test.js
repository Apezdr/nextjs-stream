/**
 * Where the system status banner sits: beside the admin menu on admin pages,
 * across the window everywhere else.
 */
import { fireEvent, render, screen } from '@testing-library/react'

let mockPath
let mockLevel
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }))
jest.mock('@src/contexts/SystemStatusContext', () => ({
  useSystemStatus: () => ({ status: null, loading: false, refetch: jest.fn() }),
}))

const StatusBannerClient = require('@components/system/StatusBannerClient').default
const show = () => render(<StatusBannerClient status={{ level: mockLevel, message: 'Busy.' }} />).container.firstChild
const barHeight = () => document.documentElement.style.getPropertyValue('--system-bar-height')

beforeEach(() => {
  mockLevel = 'critical'
})

test.each(['/admin', '/admin/media'])('starts where the admin menu ends on %s', (path) => {
  mockPath = path
  expect(show()).toHaveClass('left-0', 'lg:left-72')
  mockLevel = 'elevated'
  expect(show()).toHaveClass('lg:left-[calc(50%+9rem)]')
})

test.each(['/list', '/administrators'])('spans the window on %s', (path) => {
  mockPath = path
  expect(show()).toHaveClass('left-0')
  expect(show()).not.toHaveClass('lg:left-72')
})

test('a page moves down for the critical bar only, and back once it is dismissed', () => {
  mockPath = '/admin'
  const { unmount } = render(<StatusBannerClient status={{ level: 'elevated', message: 'Busy.' }} />)
  expect(barHeight()).toBe('')
  unmount()
  show()
  expect(barHeight()).toBe('0px') // jsdom measures nothing, but it is set
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(barHeight()).toBe('')
})
