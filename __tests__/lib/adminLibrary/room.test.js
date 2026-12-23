/**
 * @jest-environment node
 */
import { daysOfRoom, findRoom, formatDaysLeft, isRoomLow, parseSize } from '@src/lib/adminLibrary/room'

const GIB = 1024 ** 3
const server = (serverId, ...drives) => ({ serverId, metrics: { disk: { drives } } })

test('reads the sizes a file server sends', () => {
  expect(parseSize('442.31 GB')).toBeCloseTo(442.31 * GIB)
  expect(parseSize('39.1 TB')).toBeCloseTo(39.1 * 1024 * GIB)
  expect(parseSize('0 B')).toBe(0)
  for (const bad of [null, undefined, 12, '', 'lots', '12 parsecs']) expect(parseSize(bad)).toBeNull()
})

test('takes a server’s largest drive as its media drive', () => {
  const room = findRoom(
    [server('default', { mount: '/', size: '100 GB', available: '1 GB' }, { mount: '/media', size: '40 TB', available: '700 GB' })],
    { default: 100 * GIB }
  )
  expect(room).toEqual({ serverId: 'default', freeBytes: 700 * GIB, totalBytes: 40 * 1024 * GIB, perDayBytes: 100 * GIB, days: 7 })
})

test('picks the server that runs out first', () => {
  const servers = [
    server('default', { size: '1 TB', available: '100 GB' }),
    server('server2', { size: '40 TB', available: '700 GB' }),
  ]
  expect(findRoom(servers, { default: 1 * GIB, server2: 100 * GIB }).serverId).toBe('server2')
  // Nothing arrives on either: the one with less left
  expect(findRoom(servers, {})).toMatchObject({ serverId: 'default', days: null })
})

test('has no answer when no server reports a readable drive', () => {
  expect(findRoom([], {})).toBeNull()
  expect(findRoom(undefined, {})).toBeNull()
  expect(findRoom([{ serverId: 'default', level: 'unknown' }, server('server2', { size: 'x', available: 'y' })], {})).toBeNull()
})

test('is low under two weeks, and never without a pace', () => {
  expect(isRoomLow({ days: 13 })).toBe(true)
  expect(isRoomLow({ days: 14 })).toBe(false)
  expect(isRoomLow({ days: null })).toBe(false)
  expect(isRoomLow(null)).toBe(false)
  expect(daysOfRoom(10, 0)).toBeNull()
})

test('says how many days are left', () => {
  expect([0, 1, 7].map(formatDaysLeft)).toEqual(['Under a day left', '1 day left', '7 days left'])
})
