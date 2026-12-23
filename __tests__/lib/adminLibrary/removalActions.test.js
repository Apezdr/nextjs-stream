/**
 * @jest-environment node
 *
 * What the page may ask to delete (src/lib/adminLibrary/removalActions.ts). That
 * only an admin may ask is adminActionAuthorization.test.js's.
 */
const mockCheck = jest.fn()
const mockRemove = jest.fn()
jest.mock('@src/lib/roles/gates', () => ({ adminGate: { action: async () => ({ id: 'a1', name: 'An Admin' }) } }))
jest.mock('@src/lib/adminLibrary/removal', () => ({
  checkRemovals: (keys) => mockCheck(keys),
  removeTitle: (...args) => mockRemove(...args),
}))

const { checkRemovalsAction, deleteTitleAction } = require('@src/lib/adminLibrary/removalActions')

beforeEach(() => {
  mockCheck.mockReset()
  mockRemove.mockReset()
})

test('checks each title once, and deletes one in the admin’s name', async () => {
  await checkRemovalsAction(['movie:Heat', 'movie:Heat', 'tv:Dark'])
  expect(mockCheck).toHaveBeenCalledWith(['movie:Heat', 'tv:Dark'])
  await deleteTitleAction('movie:Heat')
  expect(mockRemove).toHaveBeenCalledWith('movie:Heat', { userId: 'a1', userName: 'An Admin' })
})

test.each([
  ['nothing', undefined],
  ['a query object', { $ne: null }],
  ['a list', ['movie:Heat']],
  ['another kind', 'book:Heat'],
  ['a kind with no title', 'tv:'],
])('refuses to delete %s', async (_name, key) => {
  await expect(deleteTitleAction(key)).rejects.toThrow('Not a library title.')
  expect(mockRemove).not.toHaveBeenCalled()
})

test('refuses to check more than the page can tick', async () => {
  await expect(checkRemovalsAction(Array(101).fill('movie:Heat'))).rejects.toThrow('Not a list of library titles.')
  expect(mockCheck).not.toHaveBeenCalled()
})
