/** @jest-environment node */
const mockGetAllServers = jest.fn()
jest.mock('@src/utils/config', () => ({ getAllServers: () => mockGetAllServers() }))
jest.mock('@src/utils/webhookServer', () => ({ getWebhookIdForServer: async (id) => `key-of-${id}` }))

import { getCaptionServers } from '@src/lib/captions/captionServers'

const realFetch = global.fetch
const mockFetch = jest.fn()

beforeEach(() => {
  global.fetch = mockFetch.mockReset()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  global.fetch = realFetch
  jest.restoreAllMocks()
})

const health = { status: 'ready', statusReason: null, engine: { gpuBackend: 'vulkan', model: 'base.en' }, models: [{ name: 'base.en' }] }

describe('getCaptionServers', () => {
  it('asks each processor with its own key, over the internal endpoint when there is one', async () => {
    mockGetAllServers.mockReturnValue([
      { id: 'default', internalEndpoint: 'http://processor:3000/', syncEndpoint: 'https://one.example' },
      { id: 'server2', displayName: 'Attic', syncEndpoint: 'https://two.example/node' },
    ])
    mockFetch.mockImplementation(async () => Response.json(health))

    const servers = await getCaptionServers()

    expect(mockFetch.mock.calls.map(([url, { headers }]) => [url, headers['X-Webhook-ID']])).toEqual([
      ['http://processor:3000/api/captions/health', 'key-of-default'],
      ['https://two.example/node/api/captions/health', 'key-of-server2'],
    ])
    expect(servers).toEqual([
      expect.objectContaining({ id: 'default', label: 'Default', error: null, status: 'ready', gpuBackend: 'vulkan' }),
      expect.objectContaining({ id: 'server2', label: 'Attic', error: null, model: 'base.en', models: health.models }),
    ])
  })

  it.each([
    ['is down', async () => { throw new Error('connect ECONNREFUSED internal-host:3000') }, 'did not answer'],
    ['refuses the key', async () => new Response('no', { status: 401 }), 'answered 401'],
    ['is an older version', async () => Response.json({ status: 'ready' }), 'too old to list its models'],
    ['answers without JSON', async () => new Response('<html>'), 'did not answer'],
  ])('says why when a processor %s, without naming its address', async (_what, answer, reason) => {
    mockGetAllServers.mockReturnValue([{ id: 'default', syncEndpoint: 'http://internal-host:3000' }])
    mockFetch.mockImplementation(answer)

    const [server] = await getCaptionServers()
    expect(server.error).toContain(reason)
    expect(server.error).not.toContain('internal-host')
    expect(server.models).toEqual([])
  })
})
