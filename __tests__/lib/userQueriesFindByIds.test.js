/**
 * @jest-environment node
 *
 * userQueries.findByIds: users are stored under ObjectIds, so ids given as text
 * have to be converted or the query matches nobody.
 */
const { ObjectId } = require('mongodb')

const mockFind = jest.fn()
jest.mock('@src/lib/mongodb', () => ({ mongoClient: { db: () => ({ collection: () => ({ find: (...args) => mockFind(...args) }) }) } }))
jest.mock('@src/lib/authSessionStore', () => ({ forgetUserSessions: jest.fn() }))

const { userQueries } = require('@src/lib/userQueries')

const TEXT = '65a1b2c3d4e5f60718293a4b'
const OID = new ObjectId('65a1b2c3d4e5f60718293a4c')

beforeEach(() => mockFind.mockReset().mockReturnValue({ toArray: async () => [{ _id: OID, name: 'Ada' }] }))

test('asks for text ids and ObjectIds alike as ObjectIds', async () => {
  await expect(userQueries.findByIds([TEXT, OID, null], { name: 1 })).resolves.toEqual([{ _id: OID, name: 'Ada' }])
  const [query, options] = mockFind.mock.calls[0]
  expect(query._id.$in).toHaveLength(2)
  expect(query._id.$in.every((id) => id instanceof ObjectId)).toBe(true)
  expect(query._id.$in.map(String)).toEqual([TEXT, String(OID)])
  expect(options).toEqual({ projection: { name: 1 } })
})

test('asks nothing for no ids', async () => {
  await expect(userQueries.findByIds([])).resolves.toEqual([])
  expect(mockFind).not.toHaveBeenCalled()
})
