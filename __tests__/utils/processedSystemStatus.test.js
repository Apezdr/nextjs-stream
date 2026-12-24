/**
 * @jest-environment node
 *
 * getProcessedSystemStatus feeds the signed-in status banner and
 * /api/authenticated/system-status. A file server that does not answer is
 * reported as 'unknown' — never as 'normal', and never with its transport
 * error, which can name an internal host — but only once it has missed two
 * checks in a row: one slow answer is not an outage. One computation serves
 * every caller for the cache window.
 */

const mockHttpGet = jest.fn()

jest.mock('@src/utils/config', () => ({
  getAllServers: () => [
    { id: 'default', syncEndpoint: 'http://default.test/node' },
    { id: 'server2', syncEndpoint: 'http://server2.test/node' },
  ],
}))
jest.mock('@src/utils/webhookServer', () => ({ getWebhookIdForServer: async () => null }))
jest.mock('@src/lib/httpHelper', () => ({ httpGet: (...args) => mockHttpGet(...args) }))
// admin_utils' own imports, so its real getSystemStatusMessage can load.
jest.mock('p-limit', () => () => (fn) => fn())
jest.mock('@src/utils/admin_utils', () => ({
  ...jest.requireActual('@src/utils/admin_utils'),
  getLatestSystemStatus: async () => ({}),
}))

/** Per-server answers, keyed by server id; an Error rejects. */
function answer(byServer) {
  mockHttpGet.mockImplementation(async (url) => {
    const id = url.includes('server2') ? 'server2' : 'default'
    const result = byServer[id]
    if (result instanceof Error) throw result
    return { data: { status: result }, headers: {} }
  })
}

let getProcessedSystemStatus
let getSystemStatusFor
let warn

/** The next check, as an open tab asks for it: 30 s later, past the cache. */
async function nextCheck(afterMs = 30_000) {
  jest.advanceTimersByTime(afterMs)
  return getProcessedSystemStatus()
}

beforeEach(() => {
  // The builder races each fetch against 2 s and 5 s timers; fake timers keep
  // those from outliving the test and let it move the clock past the cache.
  jest.useFakeTimers()
  jest.resetModules()
  delete globalThis[Symbol.for('nextjs-stream.systemStatus')] // nothing remembered from the test before
  ;({ getProcessedSystemStatus, getSystemStatusFor } = require('@src/utils/getProcessedSystemStatus'))
  mockHttpGet.mockReset()
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
  jest.useRealTimers()
})

test('a file server that misses two checks is unknown, named, and its error stays in the log', async () => {
  answer({ default: 'normal', server2: new Error('connect ECONNREFUSED 10.0.0.20:3000') })

  await getProcessedSystemStatus()
  const status = await nextCheck()

  expect(status.servers.map((s) => s.level)).toEqual(['normal', 'unknown'])
  expect(status.servers[1].message).toBe('Server unreachable')
  expect(status.overall.level).toBe('unknown')
  expect(status.overall.message).toBe("Can't reach Server 2. Titles stored there may not play right now.")
  expect(JSON.stringify(status)).not.toContain('10.0.0.20')
  expect(warn).toHaveBeenCalledWith(
    'System status: server2 did not answer:',
    'connect ECONNREFUSED 10.0.0.20:3000'
  )
})

test('one missed check repeats the last answer and warns nobody', async () => {
  answer({ default: 'normal', server2: 'elevated' })
  await getProcessedSystemStatus()
  answer({ default: 'normal', server2: new Error('Server timeout') })

  const status = await nextCheck()

  expect(status.servers[1]).toMatchObject({ level: 'elevated', checkMissed: true })
  expect(status.overall.level).toBe('elevated')
})

test('one missed check with no earlier answer says unknown for the server, not for the whole', async () => {
  answer({ default: 'normal', server2: new Error('Server timeout') })

  const status = await getProcessedSystemStatus()

  expect(status.servers[1]).toMatchObject({ level: 'unknown', checkMissed: true })
  expect(status.overall.level).toBe('normal')
  expect((await getSystemStatusFor({ role: 'user' })).overall.level).toBe('normal')
})

test('the message names only the servers that missed two checks', async () => {
  answer({ default: 'normal', server2: new Error('timeout') })
  await getProcessedSystemStatus()
  // The other one's last answer is too old to repeat by its first miss
  globalThis[Symbol.for('nextjs-stream.systemStatus')].servers.delete('default')
  answer({ default: new Error('timeout'), server2: new Error('timeout') })

  expect((await nextCheck()).overall.message).toBe("Can't reach Server 2. Titles stored there may not play right now.")
})

test('an answer in between starts the count again', async () => {
  const levels = []
  for (const result of [new Error('timeout'), 'normal', new Error('timeout'), new Error('timeout'), 'normal']) {
    answer({ default: 'normal', server2: result })
    levels.push((await nextCheck()).overall.level)
  }
  expect(levels).toEqual(['normal', 'normal', 'normal', 'unknown', 'normal'])
})

test('misses hours apart are not in a row, and an old answer is not repeated', async () => {
  answer({ default: 'normal', server2: 'heavy' })
  await getProcessedSystemStatus()
  answer({ default: 'normal', server2: new Error('timeout') })

  expect((await nextCheck(3_600_000)).servers[1]).toMatchObject({ level: 'unknown', checkMissed: true })
  expect((await nextCheck(3_600_000)).overall.level).toBe('normal')
})

test('the two copies of this module in the build share one check', async () => {
  answer({ default: 'normal', server2: new Error('timeout') })
  const first = await getProcessedSystemStatus()

  jest.resetModules()
  const copy = require('@src/utils/getProcessedSystemStatus')

  // The banner and the page's first poll, a moment apart: one miss, not two
  expect(await copy.getProcessedSystemStatus()).toBe(first)
  expect(mockHttpGet).toHaveBeenCalledTimes(2)
})

test('a load level on any server outranks an unreachable one', async () => {
  answer({ default: 'heavy', server2: new Error('timeout') })

  await getProcessedSystemStatus()
  const status = await nextCheck()

  expect(status.overall.level).toBe('heavy')
})

test('servers that all answer normally are normal', async () => {
  answer({ default: 'normal', server2: 'normal' })

  const status = await getProcessedSystemStatus()

  expect(status.overall.level).toBe('normal')
  expect(status.overall.message).toBe('All systems operational.')
})

test('one computation serves every caller inside the cache window', async () => {
  answer({ default: 'normal', server2: 'normal' })

  // Concurrent callers share the computation in flight.
  const [first, second] = await Promise.all([getProcessedSystemStatus(), getProcessedSystemStatus()])
  expect(second).toBe(first)
  expect(mockHttpGet).toHaveBeenCalledTimes(2) // one probe per server

  // A later caller inside the window gets the same result without probing.
  jest.advanceTimersByTime(14_000)
  expect(await getProcessedSystemStatus()).toBe(first)
  expect(mockHttpGet).toHaveBeenCalledTimes(2)

  // Past the window it is computed again.
  jest.advanceTimersByTime(1_001)
  expect(await getProcessedSystemStatus()).not.toBe(first)
  expect(mockHttpGet).toHaveBeenCalledTimes(4)
})
