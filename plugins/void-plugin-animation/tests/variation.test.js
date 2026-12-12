// Seeded variation profiles: the same skill, seed and profile always give the same params, every value
// stays inside its param's bounds, and profiles bias the params that carry a role.
const test = require('node:test')
const assert = require('node:assert/strict')
const { deriveParams, resolveParams, PROFILES } = require('../server/variation')
require('./support/core-lib')

const skill = {
  id: 'demo',
  params: [
    { name: 'speed', type: 'float', min: 0, max: 10, default: 5, role: 'speed', step: null },
    { name: 'count', type: 'int', min: 2, max: 40, default: 10, role: 'density', step: null },
    { name: 'radius', type: 'float', min: 0.1, max: 0.5, default: 0.2, role: 'size', step: 0.05 },
    { name: 'hue', type: 'float', min: 0, max: 1, default: 0.5, role: null, step: null }
  ]
}

test('the named profiles exist', () => {
  assert.deepEqual(Object.keys(PROFILES).sort(), ['balanced', 'calm', 'dense', 'lively', 'sparse'])
})

test('the same skill, seed and profile give the same params; another seed gives others', () => {
  const a = deriveParams(skill, { seed: 42, profile: 'calm' })
  assert.deepEqual(deriveParams(skill, { seed: 42, profile: 'calm' }), a)
  assert.notDeepEqual(deriveParams(skill, { seed: 43, profile: 'calm' }), a)
  assert.notDeepEqual(deriveParams({ ...skill, id: 'other' }, { seed: 42, profile: 'calm' }), a)
})

test('values stay inside bounds, ints are integers and steps are honoured, for many seeds and every profile', () => {
  for (const profile of Object.keys(PROFILES)) {
    for (let seed = 0; seed < 300; seed++) {
      const params = deriveParams(skill, { seed, profile })
      for (const p of skill.params) {
        const v = params[p.name]
        assert.ok(v >= p.min && v <= p.max, `${profile}/${seed}: ${p.name}=${v}`)
        if (p.type === 'int') assert.ok(Number.isInteger(v))
        if (p.step) assert.ok(Math.abs(Math.round((v - p.min) / p.step) * p.step + p.min - v) < 1e-9, `${p.name}=${v} on its step`)
      }
    }
  }
})

test('profiles bias the params that have a role', () => {
  const mean = (profile, name) => {
    let sum = 0
    for (let seed = 0; seed < 200; seed++) sum += deriveParams(skill, { seed, profile })[name]
    return sum / 200
  }
  assert.ok(mean('calm', 'speed') < 3.5)
  assert.ok(mean('lively', 'speed') > 6.5)
  assert.ok(mean('dense', 'count') > mean('sparse', 'count') + 15)
  assert.ok(mean('sparse', 'radius') > mean('dense', 'radius'))
})

test('unknown profiles and bad seeds are 400s', () => {
  assert.throws(() => deriveParams(skill, { seed: 1, profile: 'wild' }), (err) => err.status === 400 && /calm/.test(err.message))
  assert.throws(() => deriveParams(skill, { seed: -1 }), (err) => err.status === 400)
  assert.throws(() => deriveParams(skill, { seed: 1.5 }), (err) => err.status === 400)
})

test('resolveParams fills defaults, keeps given values and refuses unknown or out-of-range ones', () => {
  assert.deepEqual(resolveParams(skill, {}), { speed: 5, count: 10, radius: 0.2, hue: 0.5 })
  assert.deepEqual(resolveParams(skill, { speed: 1, count: 3 }), { speed: 1, count: 3, radius: 0.2, hue: 0.5 })
  assert.throws(() => resolveParams(skill, { speed: 11 }), (err) => err.status === 400 && /speed/.test(err.message))
  assert.throws(() => resolveParams(skill, { count: 2.5 }), (err) => err.status === 400 && /integer/.test(err.message))
  assert.throws(() => resolveParams(skill, { size: 1 }), (err) => err.status === 400 && /Unknown param/.test(err.message))
  assert.throws(() => resolveParams(skill, { hue: '0.5' }), (err) => err.status === 400)
  assert.throws(() => resolveParams(skill, []), (err) => err.status === 400)
})
