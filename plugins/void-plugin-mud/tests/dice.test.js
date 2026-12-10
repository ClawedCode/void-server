const test = require('node:test')
const assert = require('node:assert/strict')
const dice = require('../server/engine/dice')

const sequence = (seed) => {
  dice.seed(seed)
  return [dice.roll('3d6+2').total, dice.rollDie(20), dice.rollAttack(2, 12, true).roll, dice.rollDamage('1d8+1').damage]
}

test('dice is deterministic for a seed', (t) => {
  t.after(() => dice.seed(null))
  assert.deepEqual(sequence(1234), sequence(1234))
  assert.notDeepEqual(sequence(1234), sequence(99))
})

test('dice rolls stay within range', (t) => {
  t.after(() => dice.seed(null))
  dice.seed(7)
  for (let i = 0; i < 200; i++) {
    const d = dice.rollDie(6)
    assert.ok(d >= 1 && d <= 6)
  }
  assert.throws(() => dice.roll('nope'), /Invalid dice notation/)
})
