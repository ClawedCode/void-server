// server/lib/neo4j-time.js: a memory's timestamp as a UTC instant in Cypher that never fails a query. Cypher's
// datetime() throws on a string it cannot read, so one bad timestamp (a restored backup, an old graph) must not reach
// it: strings are read by their parts after a strict pattern, and every date filter and grouping uses this.
const test = require('node:test')
const assert = require('node:assert/strict')
const { utcInstant, PLAIN_UTC } = require('../../server/lib/neo4j-time')
const { scopeWhere } = require('../../server/services/memory-graph-scope')
const { buildMemoryListQuery } = require('../../server/services/memory-list-query')

test('only strings in a plain UTC form are read as dates', () => {
  // Cypher's =~ matches the whole string
  const plain = new RegExp(`^(?:${PLAIN_UTC})$`)
  for (const value of ['2026-03-05', '2026-03-05T10:20', '2026-03-05T10:20:30', '2026-03-05T10:20:30.123Z', '0000-01-01']) {
    assert.ok(plain.test(value), value)
  }
  for (const value of ['2026-03-05T10:20:30+02:00', '2026-13-01', '2026-00-10', '2026-03-32', '2026-03-05T24:00', 'not a date', '', '+10000-01-01']) {
    assert.ok(!plain.test(value), value)
  }
})

test('no timestamp reaches datetime() as a raw value: only typed temporals and parts do', () => {
  const expression = utcInstant('m')
  // Each branch is guarded by a type predicate that is false for null (null IS :: T is true otherwise)
  for (const type of ['ZONED DATETIME', 'LOCAL DATETIME', 'DATE', 'STRING']) assert.ok(expression.includes(`m.timestamp IS :: ${type} NOT NULL`), type)
  // datetime() is only ever given a map
  assert.doesNotMatch(expression, /datetime\((?!\{)/)
  assert.match(utcInstant('a'), /a\.timestamp IS :: STRING NOT NULL/)

  // Every date filter goes through it
  const { where } = scopeWhere({ category: null, from: '2026-01-01', to: '2026-02-01' })
  const { cypher } = buildMemoryListQuery({ from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' })
  for (const query of [where, cypher]) {
    assert.doesNotMatch(query, /datetime\((?!\{|\$)/, 'datetime() only over a map or a checked parameter')
    assert.ok(query.includes(utcInstant('m')))
  }
})
