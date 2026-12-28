/**
 * @jest-environment node
 *
 * resolveJitOverride: an episode follows its own delivery setting, then its
 * season's, then its show's. Served episodes carry seasonId and showId as
 * strings; the documents they name have ObjectIds.
 */
import { ObjectId } from 'mongodb'

const mockDocs = { FlatSeasons: [], FlatTVShows: [] }
jest.mock('@src/lib/mongodb', () => ({
  __esModule: true,
  default: Promise.resolve({
    db: () => ({
      collection: (name) => ({
        // As the server compares: a string is never equal to an ObjectId
        findOne: jest.fn(async ({ _id }) => {
          const { ObjectId } = jest.requireActual('mongodb')
          return mockDocs[name].find((doc) => _id instanceof ObjectId && doc._id.equals(_id)) ?? null
        }),
      }),
    }),
  }),
}))

import { resolveJitOverride, _resetJitOverrideCacheForTests } from '@src/utils/jit/overrides'

const seasonId = new ObjectId()
const showId = new ObjectId()
const realEnv = process.env.NODE_ENV

const served = (overrides = {}) => ({ seasonId: seasonId.toString(), showId: showId.toString(), ...overrides })
const settings = ({ season, show }) => {
  mockDocs.FlatSeasons = [{ _id: seasonId, ...(season && { jitServeOverride: season }) }]
  mockDocs.FlatTVShows = [{ _id: showId, ...(show && { jitServeOverride: show }) }]
}

beforeEach(() => {
  _resetJitOverrideCacheForTests()
  process.env.NODE_ENV = 'production' // under `test` the season and the show are not looked up
})

afterEach(() => {
  process.env.NODE_ENV = realEnv
})

it('takes the season setting for an episode without one', async () => {
  settings({ season: 'off', show: 'on' })
  expect(await resolveJitOverride(served())).toBe('off')
})

it('takes the show setting when the season has none', async () => {
  settings({ show: 'off' })
  expect(await resolveJitOverride(served())).toBe('off')
})

it('finds them by ObjectId as well', async () => {
  settings({ show: 'off' })
  expect(await resolveJitOverride({ seasonId, showId })).toBe('off')
})

it('puts the episode before both', async () => {
  settings({ season: 'off', show: 'off' })
  expect(await resolveJitOverride(served({ jitServeOverride: 'on' }))).toBe('on')
})

it('has none when nobody set one, or an id is no id', async () => {
  settings({})
  expect(await resolveJitOverride(served())).toBeNull()
  expect(await resolveJitOverride({ seasonId: 'nonsense', showId: 'nonsense' })).toBeNull()
})
