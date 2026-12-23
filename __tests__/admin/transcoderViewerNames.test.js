/**
 * @jest-environment node
 *
 * The Transcoder card names who is watching each session.
 */
const mockFindByIds = jest.fn()
jest.mock('server-only', () => ({}))
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({ db: () => ({}) }) }))
jest.mock('@src/lib/userQueries', () => ({ userQueries: { findByIds: (...args) => mockFindByIds(...args) } }))
jest.mock('@src/utils/monitor_server_load', () => ({ recordSamplerDuration: jest.fn() }))
jest.mock('@src/utils/admin/titlesByVideoId', () => ({ lookupTitles: async () => new Map() }))
jest.mock('@src/utils/playbackPresence/live', () => ({ findLiveSessions: jest.fn() }))
jest.mock('@src/utils/jit/transcoderAdmin', () => ({ getTranscoderTargets: jest.fn(), fetchTargetSessions: jest.fn() }))
// The join has its own test; here it hands back the viewers it was given
jest.mock('@src/utils/admin/transcoderSessionsJoin', () => ({
  sessionVideoId: (key) => key,
  shapeTranscoderDashboard: (_transcoders, _titles, viewers) => viewers,
}))

const { findLiveSessions } = require('@src/utils/playbackPresence/live')
const { getTranscoderTargets, fetchTargetSessions } = require('@src/utils/jit/transcoderAdmin')
const { getTranscoderDashboard } = require('@src/utils/admin/transcoderSessions')

test('a viewer is found by the text id their live session carries', async () => {
  getTranscoderTargets.mockResolvedValue([{ id: 'default', endpoints: ['http://transcoder'] }])
  fetchTargetSessions.mockResolvedValue({ ok: true, data: { sessions: [{ path_key: 'v1' }], recent_problems: [] } })
  const session = { normalizedVideoId: 'v1', state: 'playing', device: { label: 'TV' } }
  findLiveSessions.mockResolvedValue([{ ...session, userId: 'a' }, { ...session, userId: 'gone' }])
  mockFindByIds.mockResolvedValue([{ _id: { toString: () => 'a' }, name: 'Ada' }])

  const viewers = await getTranscoderDashboard()

  expect(mockFindByIds.mock.calls[0][0]).toEqual(['a', 'gone'])
  expect(viewers.get('v1').map((viewer) => viewer.name)).toEqual(['Ada', 'Unknown user'])
})
