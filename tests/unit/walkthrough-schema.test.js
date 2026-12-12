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

const withSteps = (steps) => {
  const s = minimal()
  s.phases[0].steps = steps
  return validateScenario(s)
}

test('validateScenario accepts built-in DOM actions', () => {
  const result = withSteps([
    { action: 'click', selector: '#go' },
    { action: 'hover', selector: '.card:first-child', timeout: 2000 },
    { action: 'type', selector: 'input[name="q"]', text: 'hello' },
    { action: 'type', selector: 'textarea', text: '' },
    { action: 'scroll', selector: '#footer' },
    { action: 'scroll', to: 'top' },
    { action: 'scroll', to: 'bottom', wait: { event: 'seen' } },
    { action: 'scroll', to: { x: 0, y: 400 } }
  ])
  assert.deepEqual(result.errors, undefined)
  assert.equal(result.ok, true)
})

test('validateScenario rejects malformed DOM steps with a clear error', () => {
  const cases = [
    [{ action: 'click' }, /selector is required/],
    [{ action: 'hover', selector: '' }, /selector is required/],
    [{ action: 'click', selector: 42 }, /selector is required/],
    [{ action: 'click', selector: 'a'.repeat(501) }, /selector must be at most 500/],
    [{ action: 'type', selector: '#q' }, /text must be a string/],
    [{ action: 'type', selector: '#q', text: 'x'.repeat(501) }, /text must be at most 500/],
    [{ action: 'type', selector: 'input[type=password]', text: 'x' }, /password or file/],
    [{ action: 'type', selector: '#Password', text: 'x' }, /password or file/],
    [{ action: 'type', selector: 'input[type="file"]', text: 'x' }, /password or file/],
    [{ action: 'scroll' }, /scroll needs a selector or to/],
    [{ action: 'scroll', selector: '#a', to: 'top' }, /scroll needs a selector or to/],
    [{ action: 'scroll', to: 'middle' }, /to must be "top", "bottom" or/],
    [{ action: 'scroll', to: { x: -1, y: 0 } }, /to must be "top", "bottom" or/],
    [{ action: 'scroll', to: { x: 0 } }, /to must be "top", "bottom" or/],
    [{ action: 'click', selector: '#a', text: 'x' }, /text is only for type/],
    [{ action: 'click', selector: '#a', to: 'top' }, /to is only for scroll/],
    [{ action: 'click', selector: '#a', args: {} }, /args is only for page actions/],
    [{ action: 'mud.go', selector: '#a' }, /selector is only for click, type, scroll and hover/],
    [{ action: 'drag', selector: '#a' }, /action must look like/],
    [{ action: 'navigate', selector: '#a' }, /action must look like/]
  ]
  for (const [step, pattern] of cases) {
    const result = withSteps([step])
    assert.equal(result.ok, false, JSON.stringify(step))
    assert.ok(result.errors.some(e => pattern.test(e)), `${JSON.stringify(step)} -> ${result.errors}`)
  }
})
