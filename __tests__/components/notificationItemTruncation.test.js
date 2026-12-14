/**
 * A notification's title is one line, cut with an ellipsis when it is longer
 * than the list it sits in (the bell's panel is 320 px wide).
 *
 * jsdom lays nothing out, so this cannot measure the overflow itself:
 * e2e/notification-panel.spec.js does that in a real browser. What it checks
 * is the rule that decides whether `truncate` can work at all. A flex item is
 * by default at least as wide as its content (`min-width: auto`), so every
 * flex item between the text and the box that sets the width has to be
 * allowed to shrink. One that is not grows to the full length of the title:
 * nothing is cut, and the list scrolls sideways.
 */
import { render, screen } from '@testing-library/react'

jest.mock('@src/hooks/useNotifications', () => ({
  useNotifications: () => ({ markAsRead: jest.fn(), dismissNotification: jest.fn() }),
}))
jest.mock('@src/lib/auth-client', () => ({ authClient: { useSession: () => ({ data: null }) } }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))

const NotificationItem = require('@src/components/notifications/NotificationItem').default

const classesOf = (el) => (typeof el.className === 'string' ? el.className.split(/\s+/) : [])
const has = (el, ...names) => names.some((name) => classesOf(el).includes(name))
// A row flex container: its children are flex items whose width is the main axis
const laysOutInARow = (el) => has(el, 'flex', 'inline-flex') && !has(el, 'flex-col', 'flex-col-reverse')
// Tailwind classes that let a flex item be narrower than its content
const canShrink = (el) => has(el, 'min-w-0', 'overflow-hidden', 'overflow-x-hidden', 'truncate')

/** The flex items between `from` and `root` that cannot be narrower than their content. */
function rigidFlexItems(from, root) {
  const rigid = []
  for (let el = from; el && el !== root; el = el.parentElement) {
    if (el.parentElement && laysOutInARow(el.parentElement) && !canShrink(el)) rigid.push(el)
  }
  return rigid
}

const describeEl = (el) => `<${el.tagName.toLowerCase()} class="${classesOf(el).join(' ')}">`

const notice = (extra = {}) => ({
  _id: 'n1',
  type: 'new_content',
  subtype: 'new_movie',
  title: 'New Movie: A Title Long Enough That It Cannot Fit On One Line Of The Panel',
  message: 'It has been added to your library.',
  read: false,
  priority: 'normal',
  createdAt: new Date().toISOString(),
  actionUrl: '/list/movie/A%20Long%20Title',
  data: { contentType: 'movie' },
  ...extra,
})

describe('a notification with a long title', () => {
  it('can be cut to one line: nothing between the title and the list holds it at full width', () => {
    const { container } = render(<NotificationItem notification={notice()} onClose={jest.fn()} />)
    const title = screen.getByText(notice().title)

    expect(title).toHaveClass('truncate')
    expect(rigidFlexItems(title, container).map(describeEl)).toEqual([])
  })

  it('still can beside the admin badge', () => {
    const { container } = render(<NotificationItem notification={notice({ adminOnly: true })} onClose={jest.fn()} />)
    const title = screen.getByText(notice().title)

    expect(screen.getByText('ADMIN')).toBeInTheDocument()
    expect(rigidFlexItems(title, container).map(describeEl)).toEqual([])
  })

  it('lets a long message wrap inside the same column', () => {
    const message = 'x'.repeat(400)
    const { container } = render(<NotificationItem notification={notice({ message })} onClose={jest.fn()} />)

    expect(rigidFlexItems(screen.getByText(message), container).map(describeEl)).toEqual([])
  })
})
