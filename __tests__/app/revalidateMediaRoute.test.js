/**
 * @jest-environment node
 *
 * The sync (and its background cleanup) revalidates through POST
 * /api/authenticated/admin/revalidate-media. The /list banner is a cached list
 * of movies: this route must expire it outright when movies changed or were
 * removed, and leave it alone for the TV-only changes most syncs make.
 */

const mockRevalidateTag = jest.fn()
jest.mock('next/cache', () => ({
  revalidateTag: (...args) => mockRevalidateTag(...args),
  updateTag: jest.fn(),
}))

jest.mock('@src/lib/roles/gates', () => ({
  adminGate: { route: jest.fn() },
  adminOrWebhook: jest.fn(async () => true),
}))

// The route's other dependencies play no part in revalidate-media.
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({}) }))
jest.mock('@src/utils', () => ({ buildURL: jest.fn() }))
jest.mock('@src/utils/admin_database', () => ({}))
jest.mock('@src/utils/flatDatabaseUtils', () => ({}))
jest.mock('@src/utils/playbackPresence/database', () => ({}))
jest.mock('@src/utils/playbackPresence/attach', () => ({}))
jest.mock('@src/utils/playbackPresence/live', () => ({}))
jest.mock('mongodb', () => ({ ObjectId: jest.fn() }))
jest.mock('@src/lib/userQueries', () => ({ userQueries: {} }))
jest.mock('@src/utils/admin_utils', () => ({}))
jest.mock('axios', () => ({ __esModule: true, default: {} }))
jest.mock('@src/utils/sync_db', () => ({}))
jest.mock('@src/utils/config', () => ({}))
jest.mock('@src/utils/monitor_server_load', () => ({ monitorConfig: {} }))
jest.mock('@src/utils/server_track_processes', () => ({}))
jest.mock('@src/utils/backendAuth', () => ({ getBackendAuthHeaders: jest.fn(async () => ({})) }))
jest.mock('@src/utils/sync/run/syncAllServers', () => ({}))
jest.mock('@src/utils/sync/core/events', () => ({ syncEventBus: {} }))
jest.mock('@src/utils/sync/core/types', () => ({ SyncEventType: {} }))
jest.mock('@src/utils/sync/infrastructure', () => ({}))
jest.mock('@src/utils/auth_utils', () => ({}))
jest.mock('@src/utils/notifications/NotificationManager.js', () => ({ NotificationManager: {} }))
jest.mock('@src/lib/logger', () => ({
  createLogger: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })),
}))

const { POST } = require('@src/app/api/authenticated/[...admin]/route')

const revalidate = (body) =>
  POST(
    new Request('http://127.0.0.1:3000/api/authenticated/admin/revalidate-media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-ID': 'internal-hook' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ admin: ['admin', 'revalidate-media'] }) }
  )

beforeEach(() => {
  mockRevalidateTag.mockReset()
  jest.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  console.log.mockRestore()
})

it('expires the banner when movies changed', async () => {
  const response = await revalidate({ movies: ['Heat'], shows: [], seasons: [], episodes: [] })

  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toMatchObject({ bannerExpired: true })
  expect(mockRevalidateTag).toHaveBeenCalledWith('banner', { expire: 0 })
  // Everything else keeps stale-while-revalidate
  expect(mockRevalidateTag).toHaveBeenCalledWith('movies', 'max')
  expect(mockRevalidateTag).not.toHaveBeenCalledWith('movies', { expire: 0 })
})

it('expires the list windows outright and moves the library stamp for /changes', async () => {
  const { REVISION, stamp } = require('@src/utils/changes/revisions')
  const before = stamp(REVISION.LIBRARY)

  await revalidate({ movies: [], shows: ['Severance'], seasons: [], episodes: [] })

  // A client that /changes sends to refetch a row must get the new row,
  // not one more stale-while-revalidate copy
  expect(mockRevalidateTag).toHaveBeenCalledWith('media-library', { expire: 0 })
  expect(mockRevalidateTag).not.toHaveBeenCalledWith('media-library', 'max')
  expect(stamp(REVISION.LIBRARY)).not.toBe(before)
})

it('leaves the banner alone when only TV changed', async () => {
  const response = await revalidate({
    movies: [],
    shows: ['Severance'],
    seasons: [{ title: 'Severance', season: 2 }],
    episodes: [{ title: 'Severance', season: 2, episode: 1 }],
  })

  await expect(response.json()).resolves.toMatchObject({ bannerExpired: false })
  expect(mockRevalidateTag).not.toHaveBeenCalledWith('banner', expect.anything())
})

describe('the banner’s clips', () => {
  const { SOON } = require('@src/lib/clipWarmUp/request')

  afterEach(() => {
    delete globalThis[SOON]
  })

  it('are looked at soon after movies changed, and not for a TV-only change', async () => {
    globalThis[SOON] = jest.fn()
    await revalidate({ movies: [], shows: ['A Show'], seasons: [], episodes: [] })
    expect(globalThis[SOON]).not.toHaveBeenCalled()
    await revalidate({ movies: ['A Film', 'Another'], shows: [], seasons: [], episodes: [] })
    expect(globalThis[SOON]).toHaveBeenCalledTimes(1)
  })

  it('are no concern of a server that isn’t making them', async () => {
    const response = await revalidate({ movies: ['A Film'], shows: [], seasons: [], episodes: [] })
    expect(response.status).toBe(200)
  })
})
