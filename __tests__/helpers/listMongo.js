/**
 * An in-memory MongoDB for the watchlist code: it keeps values as they are
 * (ObjectIds, Dates), enforces the Watchlist collection's two unique indexes,
 * and runs the aggregation stages a playlist's order is made of (listOrder.js).
 * memoryMongo stores documents as JSON, which that code can't read back.
 */
const { ObjectId } = require('mongodb')
const { matches } = require('./memoryMongo')

const read = (doc, path) => path.split('.').reduce((value, key) => value?.[key], doc)
const plain = (value) => (value instanceof ObjectId ? value.toHexString() : value instanceof Date ? value.getTime() : value)
const fold = (value, collation) => (collation && typeof value === 'string' ? value.toLowerCase() : value)

/** The aggregation expressions listOrder.js sorts by. */
function evaluate(expression, doc, vars = {}) {
  const value = (operand) => evaluate(operand, doc, vars)
  if (typeof expression === 'string' && expression.startsWith('$$')) return vars[expression.slice(2)]
  if (typeof expression === 'string' && expression.startsWith('$')) return read(doc, expression.slice(1))
  if (expression === null || typeof expression !== 'object') return expression
  const [[operator, operand]] = Object.entries(expression)
  switch (operator) {
    case '$literal': return operand
    case '$toString': return String(value(operand))
    case '$type': { const v = value(operand); return v === undefined ? 'missing' : typeof v }
    case '$eq': return value(operand[0]) === value(operand[1])
    case '$gt': return value(operand[0]) > value(operand[1])
    case '$lt': return value(operand[0]) < value(operand[1])
    case '$and': return operand.every(value)
    case '$cond': return value(operand[0]) ? value(operand[1]) : value(operand[2])
    case '$indexOfArray': return value(operand[0]).indexOf(value(operand[1]))
    case '$let': return evaluate(operand.in, doc, { ...vars, ...Object.fromEntries(Object.entries(operand.vars).map(([name, v]) => [name, value(v)])) })
    default: throw new Error(`listMongo: unsupported expression ${operator}`)
  }
}

function sorted(rows, spec, collation) {
  return [...rows].sort((a, b) => {
    for (const [field, direction] of Object.entries(spec)) {
      const [x, y] = [a, b].map((row) => fold(plain(read(row, field)), collation))
      if (x === y) continue
      return (x === undefined || x < y ? -1 : 1) * direction
    }
    return 0
  })
}

const KEYS = ['tmdbId', 'libraryMediaId']
function assertUnique(docs, candidate, self) {
  const clash = docs.some((other) =>
    other !== self && String(other.playlistId) === String(candidate.playlistId) && other.mediaType === candidate.mediaType &&
    KEYS.some((key) => key in candidate && key in other && other[key] === candidate[key])
  )
  if (clash) throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 })
}

function createCollection(name) {
  const c = {
    docs: [],
    createIndex: async () => 'index',
    find(filter = {}) {
      let found = c.docs.filter((doc) => matches(doc, filter))
      const cursor = {
        sort: (spec) => { found = sorted(found, spec); return cursor },
        limit: (n) => { found = found.slice(0, n); return cursor },
        toArray: async () => found.map((doc) => ({ ...doc })),
      }
      return cursor
    },
    findOne: async (filter) => (await c.find(filter).toArray())[0] ?? null,
    countDocuments: async (filter) => (await c.find(filter).toArray()).length,
    aggregate(pipeline, { collation } = {}) {
      let rows = c.docs.map((doc) => ({ ...doc }))
      for (const stage of pipeline) {
        const [[operator, spec]] = Object.entries(stage)
        if (operator === '$match') rows = rows.filter((row) => matches(row, spec))
        else if (operator === '$sort') rows = sorted(rows, spec, collation)
        else if (operator === '$skip') rows = rows.slice(spec)
        else if (operator === '$limit') rows = rows.slice(0, spec)
        else if (operator === '$addFields') rows = rows.map((row) => ({ ...row, ...Object.fromEntries(Object.entries(spec).map(([field, expression]) => [field, evaluate(expression, row)])) }))
        else if (operator === '$project') {
          const kept = Object.keys(spec).filter((field) => spec[field])
          rows = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([field]) => (kept.length > 0 ? field === '_id' || kept.includes(field) : !(field in spec)))))
        } else if (operator === '$group') {
          const counts = new Map()
          for (const row of rows) { const by = read(row, spec._id.slice(1)); counts.set(String(by), { _id: by, count: (counts.get(String(by))?.count ?? 0) + 1 }) }
          rows = [...counts.values()]
        } else throw new Error(`listMongo: unsupported stage ${operator}`)
      }
      return { toArray: async () => rows }
    },
    async updateOne(filter, update, { upsert = false } = {}) {
      const doc = c.docs.find((candidate) => matches(candidate, filter))
      if (!doc && !upsert) return { matchedCount: 0, modifiedCount: 0 }
      const next = { ...(doc ?? { _id: new ObjectId(), ...filter, ...update.$setOnInsert }), ...update.$set }
      for (const field of Object.keys(update.$unset ?? {})) delete next[field]
      if (name === 'Watchlist') assertUnique(c.docs, next, doc)
      if (!doc) { c.docs.push(next); return { matchedCount: 0, modifiedCount: 0, upsertedId: next._id } }
      c.docs[c.docs.indexOf(doc)] = next
      return { matchedCount: 1, modifiedCount: 1 }
    },
    async updateMany(filter, update) {
      const hits = c.docs.filter((doc) => matches(doc, filter))
      for (const doc of hits) await c.updateOne({ _id: doc._id }, update)
      return { modifiedCount: hits.length }
    },
    async findOneAndUpdate(filter, update, options) {
      const { upsertedId } = await c.updateOne(filter, update, options)
      return c.findOne(upsertedId ? { _id: upsertedId } : filter)
    },
    async bulkWrite(operations) {
      for (const { updateOne } of operations) await c.updateOne(updateOne.filter, updateOne.update)
      return {}
    },
    async deleteMany(filter) {
      const kept = c.docs.filter((doc) => !matches(doc, filter))
      const deletedCount = c.docs.length - kept.length
      c.docs = kept
      return { deletedCount }
    },
    deleteOne: async (filter) => c.deleteMany({ _id: (await c.findOne(filter))?._id }),
  }
  return c
}

function createListMongo() {
  const collections = new Map()
  const collection = (name) => {
    if (!collections.has(name)) collections.set(name, createCollection(name))
    return collections.get(name)
  }
  return { client: { db: () => ({ collection }) }, collection }
}

module.exports = { createListMongo }
