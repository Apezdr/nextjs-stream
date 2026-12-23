/**
 * @jest-environment node
 *
 * GET /api/authenticated/admin/sidebar: who is watching now and what waits for
 * an admin (src/lib/adminSidebar.ts).
 */
const mockGate = jest.fn()
jest.mock('@src/lib/roles/gates', () => ({ adminGate: { route: () => mockGate() } }))
jest.mock('server-only', () => ({}))
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({ db: () => ({}) }) }))
jest.mock('@src/lib/logger', () => ({ createLogger: () => ({ error: jest.fn() }) }))

const mockLive = jest.fn()
const mockUsers = { find: jest.fn(), count: jest.fn(), toUserId: (id) => `oid:${id}` }
const mockTitles = jest.fn()
const mockRequests = jest.fn()
const mockRoom = jest.fn()
jest.mock('@src/utils/playbackPresence/live', () => ({ findLiveSessions: () => mockLive() }))
jest.mock('@src/lib/userQueries', () => ({ userQueries: mockUsers }))
jest.mock('@src/utils/admin/titlesByVideoId', () => ({ lookupTitles: (_db, ids) => mockTitles(ids) }))
jest.mock('@src/utils/accountDeletion', () => ({ countOpenDeletionRequests: () => mockRequests() }))
jest.mock('@src/lib/adminLibrary/arrivals', () => ({ getRoom: () => mockRoom() }))

const { GET } = require('@src/app/api/authenticated/admin/sidebar/route')
const read = async () => (await GET()).json()

beforeEach(() => {
  mockGate.mockReset().mockResolvedValue({ id: 'admin', role: 'admin' })
  mockLive.mockReset().mockResolvedValue([])
  mockUsers.find.mockReset().mockResolvedValue([])
  mockUsers.count.mockReset().mockResolvedValue(0)
  mockTitles.mockReset().mockResolvedValue(new Map())
  mockRequests.mockReset().mockResolvedValue(0)
  mockRoom.mockReset().mockResolvedValue(null)
})

test('a caller who is not an admin learns nothing', async () => {
  const denied = new Response('{}', { status: 401 })
  mockGate.mockResolvedValue(denied)
  expect(await GET()).toBe(denied)
  expect(mockLive).not.toHaveBeenCalled()
})

test('one line per person, from the first of their ranked sessions', async () => {
  mockLive.mockResolvedValue([
    { userId: 'a', normalizedVideoId: 'v1', state: 'playing' },
    { userId: 'b', normalizedVideoId: 'v2', state: 'paused' },
    { userId: 'a', normalizedVideoId: 'v2', state: 'paused' },
    { userId: 'c', normalizedVideoId: null, state: 'playing' },
  ])
  mockUsers.find.mockResolvedValue([{ _id: 'a', name: 'Ada' }, { _id: 'b', email: 'b@example.invalid' }])
  mockTitles.mockResolvedValue(
    new Map([
      ['v1', { kind: 'movie', title: 'Heat' }],
      ['v2', { kind: 'episode', showTitle: 'Dark', seasonNumber: 1, episodeNumber: 4 }],
    ])
  )
  expect((await read()).watching).toEqual([
    { userId: 'a', name: 'Ada', title: 'Heat', paused: false },
    { userId: 'b', name: 'b@example.invalid', title: 'Dark S1 E4', paused: true },
    { userId: 'c', name: 'Unknown user', title: 'A title not in the library', paused: false },
  ])
  // The users are stored under ObjectIds: ids as text would match nobody
  expect(mockUsers.find.mock.calls[0][0]).toEqual({ _id: { $in: ['oid:a', 'oid:b', 'oid:c'] } })
  expect(mockTitles).toHaveBeenCalledWith(['v1', 'v2'])
})

test('counts what waits, and gives the days of room only when they are few', async () => {
  mockUsers.count.mockResolvedValue(2)
  mockRequests.mockResolvedValue(1)
  mockRoom.mockResolvedValue({ days: 7 })
  expect(await read()).toEqual({ watching: [], usersToApprove: 2, deletionRequests: 1, daysOfRoom: 7 })
  expect(mockUsers.count).toHaveBeenCalledWith({ approved: false })
  mockRoom.mockResolvedValue({ days: 40 })
  expect((await read()).daysOfRoom).toBeNull()
})

test('a part that fails does not take the rest with it', async () => {
  mockLive.mockRejectedValue(new Error('presence is down'))
  mockRoom.mockRejectedValue(new Error('no status'))
  mockUsers.count.mockResolvedValue(3)
  expect(await read()).toEqual({ watching: [], usersToApprove: 3, deletionRequests: 0, daysOfRoom: null })
})
