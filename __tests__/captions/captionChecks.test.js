/** @jest-environment node */
const mockGetAllServers = jest.fn()
jest.mock('@src/utils/config', () => ({ getAllServers: () => mockGetAllServers() }))
jest.mock('@src/utils/webhookServer', () => ({ getWebhookIdForServer: async (id) => `key-of-${id}` }))

import { getCaptionChecks } from '@src/lib/captions/captionChecks'

const realFetch = global.fetch
const mockFetch = jest.fn()

beforeEach(() => {
  global.fetch = mockFetch.mockReset()
  mockGetAllServers.mockReturnValue([{ id: 'default', syncEndpoint: 'http://internal-host:3000' }])
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  global.fetch = realFetch
  jest.restoreAllMocks()
})

it('gives what each processor found', async () => {
  const report = {
    enabled: true,
    since: '2026-12-01T00:00:00.000Z',
    problem: null,
    waiting: 2,
    counts: { fits: 3, wouldReject: 1, unchecked: 0 },
    items: [{ path: 'movies/A Film/a.es.srt', summary: 'It is 14 seconds late all the way through', wouldReject: true }],
  }
  mockFetch.mockResolvedValue(Response.json(report))

  const { enabled: _enabled, ...found } = report
  expect(await getCaptionChecks()).toEqual([{ id: 'default', label: 'Default', error: null, ...found }])
  expect(mockFetch).toHaveBeenCalledWith(
    'http://internal-host:3000/api/captions/checks',
    expect.objectContaining({ headers: expect.objectContaining({ 'X-Webhook-ID': 'key-of-default' }) })
  )
})

it.each([
  ['has no such route yet', async () => new Response('Not found', { status: 404 }), 'too old to check captions'],
  ['refuses the key', async () => new Response('no', { status: 401 }), 'answered 401'],
  ['is down', async () => { throw new Error('connect ECONNREFUSED internal-host:3000') }, 'did not answer'],
])('says why when a processor %s, without naming its address', async (_what, answer, reason) => {
  mockFetch.mockImplementation(answer)
  const [server] = await getCaptionChecks()
  expect(server.error).toContain(reason)
  expect(server.error).not.toContain('internal-host')
  expect(server.items).toEqual([])
})
