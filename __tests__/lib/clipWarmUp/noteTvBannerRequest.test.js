/**
 * @jest-environment node
 *
 * noteTvBannerRequest (src/lib/clipWarmUp/record.ts): the banner route is asked
 * every few seconds, and noting that a TV device did must cost it nothing.
 */
const { createMemoryMongo } = require('../../helpers/memoryMongo')

const mockMongo = createMemoryMongo()
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve(mockMongo.client) }))
const mockLog = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
jest.mock('@src/lib/logger', () => ({ __esModule: true, createLogger: () => mockLog }))
const mockAfter = jest.fn()
jest.mock('next/server', () => ({ after: (...args) => mockAfter(...args) }))

const { noteTvBannerRequest } = require('@src/lib/clipWarmUp/record')

const HOUR = 60 * 60_000
const records = () => mockMongo.collection('app_config', 'clipWarmUp')
let now = new Date('2026-12-25T12:00:00Z').getTime()

beforeEach(() => {
  jest.clearAllMocks()
  mockAfter.mockImplementation(() => {})
  records().docs = []
  // Past the hour the last test's write holds
  now += 2 * HOUR
  jest.spyOn(Date, 'now').mockImplementation(() => now)
})

afterEach(() => {
  jest.restoreAllMocks()
})

it('is written once the response has gone out', async () => {
  noteTvBannerRequest()
  expect(records().docs).toEqual([])

  await mockAfter.mock.calls[0][0]()
  expect(records().docs).toEqual([{ _id: 'banner', tvAskedAt: new Date(now).toISOString() }])
})

it('is written at most once an hour', () => {
  noteTvBannerRequest()
  now += HOUR - 1
  noteTvBannerRequest()
  expect(mockAfter).toHaveBeenCalledTimes(1)
  now += 1
  noteTvBannerRequest()
  expect(mockAfter).toHaveBeenCalledTimes(2)
})

it('a write that fails is logged and goes no further', async () => {
  jest.spyOn(records(), 'updateOne').mockRejectedValueOnce(new Error('connection reset'))
  noteTvBannerRequest()
  await expect(mockAfter.mock.calls[0][0]()).resolves.toBeUndefined()
  expect(mockLog.warn).toHaveBeenCalledTimes(1)
})

it('leaves what a run keeps in the same record alone', async () => {
  records().docs = [{ _id: 'banner', tvAskedAt: 'old', leaseOwner: 'a-run', askedFor: { k: 'then' } }]
  noteTvBannerRequest()
  await mockAfter.mock.calls[0][0]()
  expect(records().docs).toEqual([
    { _id: 'banner', tvAskedAt: new Date(now).toISOString(), leaseOwner: 'a-run', askedFor: { k: 'then' } },
  ])
})
