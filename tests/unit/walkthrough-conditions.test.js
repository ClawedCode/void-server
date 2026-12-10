const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/walkthrough/conditions.js')

test('evaluateCondition handles equals/exists/in and missing paths', async () => {
  const { evaluateCondition } = await load()
  const state = { a: { b: 3, list: [1, 2] }, name: 'x', nul: null }
  assert.equal(evaluateCondition({ state: 'a.b', equals: 3 }, state), true)
  assert.equal(evaluateCondition({ state: 'a.b', equals: 4 }, state), false)
  assert.equal(evaluateCondition({ state: 'a.list', equals: [1, 2] }, state), true)
  assert.equal(evaluateCondition({ state: 'a.list', equals: [2, 1] }, state), false)
  assert.equal(evaluateCondition({ state: 'a.b', exists: true }, state), true)
  assert.equal(evaluateCondition({ state: 'a.zzz', exists: true }, state), false)
  assert.equal(evaluateCondition({ state: 'a.zzz', exists: false }, state), true)
  assert.equal(evaluateCondition({ state: 'nul', exists: true }, state), false)
  assert.equal(evaluateCondition({ state: 'name', in: ['x', 'y'] }, state), true)
  assert.equal(evaluateCondition({ state: 'name', in: ['y'] }, state), false)
  assert.equal(evaluateCondition({ state: 'q.r.s', equals: 1 }, state), false)
  assert.equal(evaluateCondition({ state: 'q.r.s', equals: 1 }, undefined), false)
  assert.equal(evaluateCondition({ state: 'name' }, state), false)
})
