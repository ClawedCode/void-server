const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseInRange, clampOr } = require('../client/lib/numberInput.js')

test('parseInRange accepts 0 inside a range that starts below it', () => {
  assert.equal(parseInRange('0', -2, 2, { integer: true }), 0)
  assert.equal(parseInRange('-2', -2, 2, { integer: true }), -2)
})

test('parseInRange holds back partial or out-of-range text while typing', () => {
  assert.equal(parseInRange('1', 3, 20, { integer: true }), null) // first digit of "12"
  assert.equal(parseInRange('12', 3, 20, { integer: true }), 12)
  assert.equal(parseInRange('', 1, 12), null)
  assert.equal(parseInRange('-', -2, 2), null)
  assert.equal(parseInRange('25', 3, 20), null)
  assert.equal(parseInRange('4.5', 3, 20, { integer: true }), null)
  assert.equal(parseInRange('0.25', 0.1, 0.5), 0.25)
})

test('clampOr clamps numbers and keeps the fallback for empty or invalid text', () => {
  assert.equal(clampOr('0', -2, 2, 1, { integer: true }), 0)
  assert.equal(clampOr('1', 3, 20, 6, { integer: true }), 3)
  assert.equal(clampOr('99', 3, 20, 6), 20)
  assert.equal(clampOr('', 1, 12, 4), 4)
  assert.equal(clampOr('abc', 1, 12, 4), 4)
  assert.equal(clampOr('2.5', 1, 12, 4, { integer: true }), 4)
})
