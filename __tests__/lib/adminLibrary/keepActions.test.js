/**
 * @jest-environment node
 *
 * "Keep" and its undo (src/lib/adminLibrary/keepActions.ts).
 */
const mockGate = jest.fn()
const mockKeep = jest.fn()
const mockStop = jest.fn()
const mockRevalidate = jest.fn()
jest.mock('@src/lib/roles/gates', () => ({ adminGate: { action: () => mockGate() } }))
jest.mock('@src/lib/adminLibrary/keeps', () => ({
  keepTitles: (keys) => mockKeep(keys),
  stopKeepingTitles: (keys) => mockStop(keys),
}))
jest.mock('next/cache', () => ({ revalidatePath: (path) => mockRevalidate(path) }))

const { setKeptAction } = require('@src/lib/adminLibrary/keepActions')

beforeEach(() => {
  for (const mock of [mockGate, mockKeep, mockStop, mockRevalidate]) mock.mockReset()
  mockGate.mockResolvedValue({ id: 'admin' })
})

test('a caller who is not an admin changes nothing', async () => {
  mockGate.mockRejectedValue(new Error('Unauthorized'))
  await expect(setKeptAction(['movie:Heat'], true)).rejects.toThrow('Unauthorized')
  expect(mockKeep).not.toHaveBeenCalled()
})

test('keeps, and stops keeping, then refreshes the Library', async () => {
  await setKeptAction(['movie:Heat', 'tv:Dark'], true)
  expect(mockKeep).toHaveBeenCalledWith(['movie:Heat', 'tv:Dark'])
  expect(mockStop).not.toHaveBeenCalled()
  await setKeptAction(['tv:Dark'], false)
  expect(mockStop).toHaveBeenCalledWith(['tv:Dark'])
  expect(mockRevalidate).toHaveBeenCalledTimes(2)
  expect(mockRevalidate).toHaveBeenCalledWith('/admin/media')
})

test.each([
  ['not a list', 'movie:Heat'],
  ['a query object', [{ $ne: null }]],
  ['another kind', ['book:Heat']],
  ['a kind with no title', ['movie:']],
  ['too many', Array(501).fill('movie:Heat')],
])('refuses %s', async (_name, keys) => {
  await expect(setKeptAction(keys, false)).rejects.toThrow('Not a list of library titles.')
  expect(mockStop).not.toHaveBeenCalled()
})
