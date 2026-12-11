const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { isSafeId, assertSafeId, resolveInside, isInside } = require('../../server/lib/safe-path')

test('isSafeId accepts slugs and rejects traversal', () => {
  assert.equal(isSafeId('mud_terminal_1763'), true)
  for (const bad of ['../x', 'a/b', '', 'a'.repeat(81), 'a b', '%2e%2e', null, 5]) assert.equal(isSafeId(bad), false)
})

test('assertSafeId returns the id or throws 400', () => {
  assert.equal(assertSafeId('abc-1'), 'abc-1')
  assert.throws(() => assertSafeId('../x', 'game'), e => e.status === 400 && e.message === 'Invalid game')
})

test('resolveInside blocks escape', () => {
  assert.equal(resolveInside('/d', 'games', 'g1'), path.resolve('/d/games/g1'))
  assert.equal(resolveInside('/d'), path.resolve('/d'))
  assert.throws(() => resolveInside('/d', '..', 'etc'), e => e.status === 400)
  assert.throws(() => resolveInside('/d', '/etc/passwd'), e => e.status === 400)
  assert.throws(() => resolveInside('/data', '../data2/x'), e => e.status === 400)
})

test('isInside reports containment without throwing', () => {
  assert.equal(isInside('/d', '/d'), true)
  assert.equal(isInside('/d', '/d/a/b'), true)
  assert.equal(isInside('/d', '/d/../etc'), false)
  assert.equal(isInside('/data', '/data2/x'), false)
  assert.equal(isInside('/d', '/etc/passwd'), false)
})
