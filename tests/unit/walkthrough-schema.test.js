const test = require('node:test')
const assert = require('node:assert/strict')
const { validateScenario } = require('../../server/lib/walkthrough-schema')

const minimal = () => ({
  id: 'demo',
  name: 'Demo',
  target: { route: '/mud', frames: 1 },
  phases: [{ name: 'One', steps: [{ action: 'mud.click' }] }]
})

test('validateScenario accepts minimal scenario', () => {
  const result = validateScenario(minimal())
  assert.equal(result.ok, true)
  assert.equal(result.scenario.id, 'demo')
})

test('validateScenario accepts wait-only and full steps', () => {
  const s = minimal()
  s.boot = { lines: ['hello'] }
  s.target.frames = 2
  s.phases[0].steps = [
    { frame: 2, action: 'mud.sendTurn', args: { n: 1 }, delay: 500, timeout: 1000, description: 'go' },
    { wait: { state: 'game.status', in: ['a', 'b'] } },
    { wait: { event: 'turn:done' } }
  ]
  assert.equal(validateScenario(s).ok, true)
})

test('validateScenario only accepts same-origin target routes', () => {
  for (const route of ['/', '/mud', '/mud/games?x=1', '/a//b']) {
    const s = minimal()
    s.target.route = route
    assert.equal(validateScenario(s).ok, true, route)
  }
  for (const route of ['//evil.example', '/\\evil.example', '//', 'https://evil.example', 'mud', '']) {
    const s = minimal()
    s.target.route = route
    const result = validateScenario(s)
    assert.equal(result.ok, false, route)
    assert.ok(result.errors.some(e => /target\.route/.test(e)), route)
  }
})

test('validateScenario rejects step without action or wait', () => {
  const s = minimal()
  s.phases[0].steps = [{ description: 'nothing' }]
  const result = validateScenario(s)
  assert.equal(result.ok, false)
  assert.match(result.errors[0], /needs an action or wait/)
})

test('validateScenario rejects frames > 4', () => {
  const s = minimal()
  s.target.frames = 5
  const result = validateScenario(s)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some(e => /target\.frames/.test(e)))
})

test('validateScenario rejects bad ids, routes, actions and ranges', () => {
  const s = minimal()
  s.id = 'Bad_ID'
  s.target.route = 'mud'
  s.phases[0].steps = [{ action: 'nodot' }, { action: 'a.b', delay: 600001 }, { action: 'a.b', timeout: 99 }, { action: 'a.b', frame: 3 }]
  const result = validateScenario(s)
  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 6)
})
