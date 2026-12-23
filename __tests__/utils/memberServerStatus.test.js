/**
 * @jest-environment node
 *
 * A drive that fills up is the admin's business: every signed-in member used to
 * get the full-width red "System Performance Degraded" bar for it, with the
 * drive's path. Members still hear about load and about a server that is down.
 */
import { memberServerStatus } from '@src/utils/memberServerStatus'

const DRIVE_TEXT =
  'System resources are critically constrained. User experience will be degraded. The Disk utilization is at 71.2%. Drive /media/big is at 98.9% capacity with 442.3 GB free.'
const metrics = (cpu, memory) => ({
  cpu: { usage: String(cpu) },
  memory: { usage: String(memory) },
  disk: { drives: [{ mount: '/media/big', use: '98.9%' }] },
})
const lowDrive = {
  serverId: 'default', serverName: 'Default', level: 'critical', status: 'critical', message: DRIVE_TEXT, metrics: metrics(12, 50),
  isIncidentActive: true, incidentStartedAt: 'then', incident: { status: 'critical', message: DRIVE_TEXT, updates: [{ message: DRIVE_TEXT }] },
}

test('a low drive alone is a normal server to a member, with no trace of the drive', () => {
  const shown = memberServerStatus(lowDrive)
  expect(shown).toMatchObject({ level: 'normal', status: 'normal', message: 'System is operating normally.', isIncidentActive: false, incident: null })
  expect(JSON.stringify(shown)).not.toMatch(/drive|\/media|disk/i)
  expect(shown.metrics.cpu).toEqual({ usage: '12' })
})

test('load at the same time still shows, at its own level', () => {
  expect(memberServerStatus({ ...lowDrive, metrics: metrics(88, 50) })).toMatchObject({ level: 'heavy', message: expect.stringMatching(/heavy load/) })
  expect(memberServerStatus({ ...lowDrive, metrics: metrics(20, 93) })).toMatchObject({ level: 'critical' })
})

test('a warning about load alone is passed on, without the drives', () => {
  const busy = { serverId: 'default', level: 'heavy', status: 'heavy', message: 'System is under heavy load. The CPU utilization is at 90.0%.', metrics: metrics(90, 40) }
  const { disk, ...rest } = busy.metrics
  expect(memberServerStatus(busy)).toEqual({ ...busy, metrics: rest })
})

test('an incident that began with a drive does not carry it along', () => {
  const busy = { level: 'heavy', message: 'System is under heavy load.', metrics: metrics(90, 40), incident: { message: DRIVE_TEXT, updates: [] } }
  expect(memberServerStatus(busy)).toMatchObject({ level: 'heavy', incident: null })
})

test('a server that does not answer is unchanged', () => {
  const down = { serverId: 'default', level: 'unknown', message: 'Server unreachable', error: 'Server unreachable' }
  expect(memberServerStatus(down)).toEqual(down)
})
