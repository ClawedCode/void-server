const test = require('node:test')
const assert = require('node:assert/strict')
const { parseLimit, parsePage, pageResult } = require('../../server/lib/pagination')

const status400 = (fn, pattern) => assert.throws(fn, (err) => err.status === 400 && pattern.test(err.message))

test('parseLimit uses the fallback when absent and accepts integers in range', () => {
  assert.equal(parseLimit(undefined, { fallback: 20, max: 100 }), 20)
  assert.equal(parseLimit('1', { fallback: 20, max: 100 }), 1)
  assert.equal(parseLimit('100', { fallback: 20, max: 100 }), 100)
})

test('parseLimit refuses anything else with a 400', () => {
  for (const bad of ['0', '-1', '1.5', 'x', '', '101', '1e2', ' 5', ['5', '6'], {}]) {
    status400(() => parseLimit(bad, { fallback: 20, max: 100 }), /^limit must be an integer from 1 to 100$/)
  }
})

test('parsePage reads limit and offset with defaults', () => {
  assert.deepEqual(parsePage({}, { defaultLimit: 50, maxLimit: 200 }), { limit: 50, offset: 0 })
  assert.deepEqual(parsePage({ limit: '10', offset: '30' }, { defaultLimit: 50, maxLimit: 200 }), { limit: 10, offset: 30 })
})

test('parsePage refuses a bad offset', () => {
  for (const bad of ['-1', '1.5', 'x', '', ['1', '2']]) {
    status400(() => parsePage({ offset: bad }, { defaultLimit: 50, maxLimit: 200 }), /^offset must be a non-negative integer$/)
  }
  status400(() => parsePage({ limit: '500' }, { defaultLimit: 50, maxLimit: 200 }), /limit must be an integer from 1 to 200/)
})

test('pageResult reports whether more items follow', () => {
  assert.deepEqual(pageResult({ items: ['a', 'b'], total: 5 }, { limit: 2, offset: 0 }), { items: ['a', 'b'], total: 5, limit: 2, offset: 0, hasMore: true })
  assert.equal(pageResult({ items: ['e'], total: 5 }, { limit: 2, offset: 4 }).hasMore, false)
  assert.equal(pageResult({ items: [], total: 0 }, { limit: 2, offset: 0 }).hasMore, false)
})

test('parseLimit with clamp turns a limit above max into max and still refuses bad values', () => {
  assert.equal(parseLimit('5000', { fallback: 20, max: 100, clamp: true }), 100)
  assert.equal(parseLimit('7', { fallback: 20, max: 100, clamp: true }), 7)
  assert.equal(parseLimit(undefined, { fallback: undefined, max: 100, clamp: true }), undefined)
  for (const bad of ['0', '-1', 'x', '1e9']) {
    status400(() => parseLimit(bad, { fallback: 20, max: 100, clamp: true }), /^limit must be an integer from 1 to 100$/)
  }
  assert.deepEqual(parsePage({ limit: '999' }, { defaultLimit: 10, maxLimit: 50, clamp: true }), { limit: 50, offset: 0 })
})
