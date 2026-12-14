// A notification's title is one line, cut with an ellipsis when it is longer
// than the list it sits in. The bell's panel is 320 px wide and many real
// titles are longer than that ("New Episode: <show>: <episode>").
//
// Only a browser lays the page out, so this is where the overflow itself is
// measured; __tests__/components/notificationItemTruncation.test.js holds the
// class rule behind it for the everyday jest run. The failure this pins: a
// flex item with no `min-w-0` between the title and the list grew to the full
// length of the title, nothing was cut, and the list scrolled sideways.
//
// The notifications come from a fixture, answered in place of the API, so the
// run does not depend on what the account holds and writes nothing.
const { test, expect } = require('./fixtures')

// Longer than the longest real title seen (57 characters)
const LONG_TITLE = 'New Episode: A Show With A Long Name: The One Where The Title Runs Past The Panel'
const UNBROKEN = 'https://files.example.invalid/' + 'a'.repeat(160)

const notice = (id, extra = {}) => ({
  _id: `e2e-notice-${id}`,
  type: 'new_content',
  subtype: 'new_episode',
  category: 'content',
  priority: 'normal',
  title: LONG_TITLE,
  message: 'It has been added to your library.',
  read: false,
  createdAt: new Date().toISOString(),
  actionUrl: '/list',
  data: { contentType: 'episode' },
  ...extra,
})

const NOTICES = [
  notice(1),
  // The admin badge shares the title's line
  notice(2, { read: true, adminOnly: true }),
  // A message with nowhere to break
  notice(3, { title: 'Short title', message: UNBROKEN }),
]

async function answerWithFixture(page) {
  await page.route(
    (url) => url.pathname === '/api/authenticated/notifications',
    (route) => {
      if (route.request().method() !== 'GET') return route.abort()
      const wantsCount = new URL(route.request().url()).searchParams.get('count') === 'true'
      return route.fulfill({ json: wantsCount ? { unreadCount: 2 } : { notifications: NOTICES } })
    }
  )
}

// An account that has never dismissed the full-screen TV apps announcement gets
// it over every page, and it swallows clicks. Escape closes it; the request
// that would remember the dismissal is a write, which the fixture refuses. The
// key is pressed again until it works: the listener arrives with hydration.
async function closeAnnouncement(page) {
  const announcement = page.locator('[data-tv-notification="true"]')
  if ((await announcement.count()) === 0) return
  await expect(async () => {
    await page.keyboard.press('Escape')
    await expect(announcement).toHaveCount(0, { timeout: 3_000 })
  }).toPass({ timeout: 20_000 })
}

/** How far each of `locator`'s elements runs past the right edge of the row it is in (0 when inside it). */
const spillPastRow = (locator) =>
  locator.evaluateAll((els) =>
    els.map((el) => Math.max(0, Math.round(el.getBoundingClientRect().right - el.closest('.group').getBoundingClientRect().right)))
  )

/** A title's own box against its text: cut means the text is wider than the box and ends in an ellipsis. */
const cutOf = (locator) =>
  locator.evaluate((el) => ({ text: el.scrollWidth, box: el.clientWidth, overflow: getComputedStyle(el).textOverflow }))

test('the bell panel cuts a long title instead of scrolling sideways', async ({ page }) => {
  await answerWithFixture(page)
  await page.goto('/list')
  await closeAnnouncement(page)

  await page.getByRole('button', { name: /^Notifications/ }).first().click()
  const panel = page.locator('[data-notification-dropdown="true"]')
  await expect(panel).toBeVisible()
  const titles = panel.getByText(LONG_TITLE)
  await expect(titles).toHaveCount(2)

  // The list is as wide as its panel: nothing to scroll to sideways
  const list = await panel.locator('.overflow-y-auto').evaluate((el) => ({ content: el.scrollWidth, box: el.clientWidth }))
  expect(list.content).toBeLessThanOrEqual(list.box)

  // No title runs past its row, with or without the admin badge beside it
  expect(await spillPastRow(titles)).toEqual([0, 0])
  // And each is cut, which also shows the fixture is long enough to test this
  for (const title of await titles.all()) {
    const cut = await cutOf(title)
    expect(cut.overflow).toBe('ellipsis')
    expect(cut.text).toBeGreaterThan(cut.box)
  }

  // A message with nowhere to break stays inside its row too
  expect(await spillPastRow(panel.getByText(UNBROKEN))).toEqual([0])
})

test('the notifications page cuts a long title on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await answerWithFixture(page)
  await page.goto('/notifications')
  await closeAnnouncement(page)

  const titles = page.getByText(LONG_TITLE)
  await expect(titles).toHaveCount(2)

  expect(await spillPastRow(titles)).toEqual([0, 0])
  for (const title of await titles.all()) {
    const cut = await cutOf(title)
    expect(cut.overflow).toBe('ellipsis')
    expect(cut.text).toBeGreaterThan(cut.box)
  }

  // The page itself has nothing to scroll to sideways
  const doc = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, box: document.documentElement.clientWidth }))
  expect(doc.content).toBeLessThanOrEqual(doc.box)
})
