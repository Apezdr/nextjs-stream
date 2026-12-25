/**
 * @jest-environment node
 *
 * src/lib/clipWarmUp/schedule.ts and request.ts: when the runs happen.
 */
const { AsyncLocalStorage } = require('node:async_hooks')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

jest.mock('@src/lib/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))
jest.mock('@src/lib/clipWarmUp/run', () => ({ runClipWarmUp: jest.fn() }))
jest.mock('@src/lib/mongodb', () => ({ __esModule: true, default: Promise.resolve({}) }))

const { AFTER_BUSY_MS, AFTER_SYNC_MS, FIRST_RUN_MS, RUN_EVERY_MS, startClipWarmUps } = require('@src/lib/clipWarmUp/schedule')
const { SOON, requestClipWarmUp } = require('@src/lib/clipWarmUp/request')
const { LEASE_MS } = require('@src/lib/clipWarmUp/record')

const settled = () => new Promise((resolve) => setImmediate(resolve))
const DONE = { skipped: null, made: 0, fresh: 0, failed: 0, busy: 0, left: 0 }

let once
let every
let run
const timers = { once: (fn, ms) => once.push({ fn, ms }), every: (fn, ms) => every.push({ fn, ms }) }
const fire = async (timer) => {
  timer.fn()
  await settled()
}

beforeEach(() => {
  delete globalThis[Symbol.for('nextjs_stream.clipWarmUpsStarted')]
  delete globalThis[SOON]
  once = []
  every = []
  run = jest.fn(async () => DONE)
})

it('runs shortly after the server starts and then every few hours, started once per process', async () => {
  startClipWarmUps(timers, run)
  startClipWarmUps(timers, run)

  expect(once.map(({ ms }) => ms)).toEqual([FIRST_RUN_MS])
  expect(every.map(({ ms }) => ms)).toEqual([RUN_EVERY_MS])
  expect(run).not.toHaveBeenCalled()
  await fire(once[0])
  await fire(every[0])
  expect(run).toHaveBeenCalledTimes(2)
})

it('runs once, a minute after a sync changed movies, however many changes come in meanwhile', async () => {
  startClipWarmUps(timers, run)
  once = []

  requestClipWarmUp()
  requestClipWarmUp()
  expect(once.map(({ ms }) => ms)).toEqual([AFTER_SYNC_MS])
  expect(run).not.toHaveBeenCalled()
  await fire(once[0])
  expect(run).toHaveBeenCalledTimes(1)

  requestClipWarmUp()
  expect(once).toHaveLength(2)
})

it('looks again when another run had the work, once its lease can have run out', async () => {
  startClipWarmUps(timers, run)
  const [first] = once
  once = []
  run.mockResolvedValueOnce({ ...DONE, skipped: 'held' })

  await fire(first)
  expect(once.map(({ ms }) => ms)).toEqual([LEASE_MS])
  await fire(once[0])
  expect(run).toHaveBeenCalledTimes(2)
  expect(once).toHaveLength(1)
})

it('looks again before long when a transcoder had no room, for as long as it has none', async () => {
  startClipWarmUps(timers, run)
  const [first] = once
  once = []
  run.mockResolvedValueOnce({ ...DONE, busy: 1 }).mockResolvedValueOnce({ ...DONE, busy: 1 })

  await fire(first)
  await fire(once[0])
  await fire(once[1])
  expect(once.map(({ ms }) => ms)).toEqual([AFTER_BUSY_MS, AFTER_BUSY_MS])
  expect(run).toHaveBeenCalledTimes(3)
  expect(AFTER_BUSY_MS).toBeLessThan(RUN_EVERY_MS / 4)
})

it('a sync does not wait for a later look that is already planned, and that one then does nothing', async () => {
  const clock = jest.spyOn(Date, 'now')
  const at = (minutes) => clock.mockReturnValue(minutes * 60_000)
  at(0)
  startClipWarmUps(timers, run)
  const [first] = once
  once = []
  run.mockResolvedValueOnce({ ...DONE, busy: 1 })
  await fire(first)

  at(5)
  requestClipWarmUp()
  expect(once.map(({ ms }) => ms)).toEqual([AFTER_BUSY_MS, AFTER_SYNC_MS])
  // Still busy a minute later: the look after that replaces the first one
  run.mockResolvedValueOnce({ ...DONE, busy: 1 })
  at(6)
  await fire(once[1])
  expect(run).toHaveBeenCalledTimes(2)
  at(15)
  await fire(once[0])
  expect(run).toHaveBeenCalledTimes(2)
  at(21)
  await fire(once[2])
  expect(run).toHaveBeenCalledTimes(3)
  clock.mockRestore()
})

it('does not look again where no TV has the app in use', async () => {
  startClipWarmUps(timers, run)
  const [first] = once
  once = []
  run.mockResolvedValueOnce({ ...DONE, skipped: 'no-tv' })
  await fire(first)
  expect(once).toEqual([])
})

it('a run asked for by a route does not run in that route’s request', async () => {
  const request = new AsyncLocalStorage()
  const seen = []
  run.mockImplementation(async () => {
    seen.push(request.getStore())
    return DONE
  })
  const realTimers = { once: (fn) => setTimeout(fn, 0), every: () => {} }
  startClipWarmUps(realTimers, run)
  await new Promise((resolve) => setTimeout(resolve, 5))

  request.run('a request', () => requestClipWarmUp())
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(seen).toEqual([undefined, undefined])
})

it('asking does nothing where the warm-ups were never started', () => {
  expect(() => requestClipWarmUp()).not.toThrow()
  expect(run).not.toHaveBeenCalled()
})

it('is started by the instrumentation hook, on Node only', () => {
  const source = readFileSync(join(__dirname, '../../../src/instrumentation.ts'), 'utf8')
  expect(source).toMatch(/NEXT_RUNTIME === 'nodejs'\) \{\s+import\('@src\/lib\/clipWarmUp\/schedule'\)/)
  expect(source).toMatch(/export function register\(\) \{[^}]*clipWarmUps\(\)/)
})
