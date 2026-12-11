const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createWalkthroughService, transition } = require('../../server/services/walkthrough-service')

const scenario = (id = 'demo') => ({
  id,
  name: `Scenario ${id}`,
  target: { route: '/x', frames: 1 },
  phases: [
    { name: 'A', steps: [{ action: 'a.one' }, { action: 'a.two' }] },
    { name: 'B', steps: [{ action: 'b.one' }, { wait: { event: 'done' } }] }
  ]
})

const setup = (withPlugin = false) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'))
  const events = []
  let plugins = []
  if (withPlugin) {
    const dir = path.join(root, 'plugin-walkthroughs')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify(scenario('plug')))
    fs.writeFileSync(path.join(dir, 'bad.json'), '{"id":"bad"}')
    plugins = [{ name: 'void-plugin-demo', walkthroughsDir: dir }]
  }
  const service = createWalkthroughService({
    dataRoot: path.join(root, 'data'),
    getPlugins: () => plugins,
    broadcast: (event, payload) => events.push([event, payload])
  })
  return { root, service, events }
}

test('transition rejects running->created', () => {
  const session = { status: 'running' }
  assert.throws(() => transition(session, 'created'), e => e.status === 409)
  assert.throws(() => transition({ status: 'completed' }, 'running'), e => e.status === 409)
  assert.equal(transition({ status: 'running' }, 'paused').status, 'paused')
  assert.equal(transition({ status: 'paused' }, 'running').status, 'running')
})

test('progress advances completedSteps', async () => {
  const { service, events } = setup()
  service.createScenario(scenario())
  const { id } = service.createSession('demo')
  await service.act(id, 'boot')
  await service.act(id, 'start')
  let s = await service.progress(id, { phase: 0, step: 1 })
  assert.equal(s.completedSteps, 1)
  s = await service.progress(id, { phase: 1, step: 1 })
  assert.equal(s.completedSteps, 3)
  s = await service.progress(id, { phase: 0, step: 0 })
  assert.equal(s.completedSteps, 3, 'never moves backwards')
  s = await service.progress(id, { phase: 1, step: 2, status: 'completed' })
  assert.equal(s.status, 'completed')
  assert.equal(s.completedSteps, 4)
  assert.equal(events.at(-1)[0], 'walkthrough:session')
  await assert.rejects(service.progress(id, { phase: 0, step: 0 }), e => e.status === 409)
  s = await service.act(id, 'reset')
  assert.deepEqual([s.status, s.completedSteps, s.currentPhase], ['created', 0, 0])
})

test('progress rejects out-of-range positions and non-running sessions', async () => {
  const { service } = setup()
  service.createScenario(scenario())
  const { id } = service.createSession('demo')
  await assert.rejects(service.progress(id, { phase: 0, step: 0 }), e => e.status === 409)
  await service.act(id, 'boot')
  await service.act(id, 'start')
  await assert.rejects(service.progress(id, { phase: 9, step: 0 }), e => e.status === 400)
  await assert.rejects(service.progress(id, { phase: 'x', step: 0 }), e => e.status === 400)
})

test('concurrent progress calls are serialized', async () => {
  const { service } = setup()
  service.createScenario(scenario())
  const { id } = service.createSession('demo')
  await service.act(id, 'boot')
  await service.act(id, 'start')
  await Promise.all([service.progress(id, { phase: 0, step: 1 }), service.progress(id, { phase: 1, step: 1 })])
  assert.equal(service.getSession(id).completedSteps, 3)
})

test('scenario id traversal rejected', () => {
  const { service } = setup()
  for (const bad of ['../x', 'a/b', 'UP', '..%2f', '']) {
    assert.throws(() => service.getScenario(bad), e => e.status === 400)
  }
  assert.throws(() => service.createScenario({ ...scenario(), id: '../evil' }), e => e.status === 400)
  assert.throws(() => service.getSession('../../etc/passwd'), e => e.status === 400)
  assert.throws(() => service.createSession('../x'), e => e.status === 400)
})

test('scenario CRUD round-trips and conflicts', () => {
  const { service, root } = setup()
  service.createScenario(scenario())
  assert.throws(() => service.createScenario(scenario()), e => e.status === 409)
  assert.equal(service.getScenario('demo').source, 'user')
  const updated = service.updateScenario('demo', { ...scenario(), name: 'Renamed' })
  assert.equal(updated.name, 'Renamed')
  assert.throws(() => service.updateScenario('demo', scenario('other')), e => e.status === 400)
  assert.throws(() => service.updateScenario('nope', scenario('nope')), e => e.status === 404)
  assert.equal(service.listScenarios().length, 1)
  assert.deepEqual(fs.readdirSync(path.join(root, 'data/walkthroughs/scenarios')), ['demo.json'])
  service.deleteScenario('demo')
  assert.throws(() => service.getScenario('demo'), e => e.status === 404)
})

test('plugin scenarios are read-only, listed with source, and duplicable', () => {
  const { service } = setup(true)
  const list = service.listScenarios()
  assert.deepEqual(list.map(s => [s.id, s.source, s.readOnly]), [['plug', 'void-plugin-demo', true]])
  assert.throws(() => service.updateScenario('plug', scenario('plug')), e => e.status === 409)
  assert.throws(() => service.deleteScenario('plug'), e => e.status === 409)
  assert.throws(() => service.createScenario(scenario('plug')), e => e.status === 409)
  assert.throws(() => service.duplicateScenario('plug', 'plug'), e => e.status === 409)
  const copy = service.duplicateScenario('plug', 'plug-copy')
  assert.equal(copy.source, 'user')
  assert.equal(service.listScenarios().length, 2)
  service.deleteScenario('plug-copy')
})

test('createSession requires an existing scenario; deleteSession removes it', () => {
  const { service } = setup()
  assert.throws(() => service.createSession('missing'), e => e.status === 404)
  service.createScenario(scenario())
  const session = service.createSession('demo')
  assert.match(session.id, /^wt-\d+-[0-9a-f]{4}$/)
  assert.equal(service.listSessions().length, 1)
  service.deleteSession(session.id)
  assert.throws(() => service.getSession(session.id), e => e.status === 404)
})

test('bad files never break scenario or session listing', (t) => {
  const lines = []
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  const { service, root } = setup(true)
  fs.writeFileSync(path.join(root, 'plugin-walkthroughs', 'broken.json'), '{ not json')
  service.createScenario(scenario())
  const userDir = path.join(root, 'data/walkthroughs/scenarios')
  fs.writeFileSync(path.join(userDir, 'corrupt.json'), '{{')
  fs.writeFileSync(path.join(userDir, 'Foo.json'), JSON.stringify(scenario('foo')))
  const ids = service.listScenarios().map(s => s.id).sort()
  assert.deepEqual(ids, ['demo', 'plug'])
  assert.equal(service.getScenario('plug').source, 'void-plugin-demo')
  assert.throws(() => service.getScenario('corrupt'), e => e.status === 404)
  service.createScenario(scenario('fresh'))

  const session = service.createSession('demo')
  const sessionDir = path.join(root, 'data/walkthroughs/sessions')
  fs.writeFileSync(path.join(sessionDir, 'wt-1-bad.json'), 'garbage')
  fs.writeFileSync(path.join(sessionDir, 'bad name.json'), '{}')
  assert.deepEqual(service.listSessions().map(s => s.id), [session.id])
  assert.throws(() => service.getSession('wt-1-bad'), e => e.status === 404)

  // Corrupt files are logged by their last two path segments only (logs reach unauthenticated sockets)
  assert.ok(lines.some(l => l.includes('plugin-walkthroughs/broken.json')), lines.join('\n'))
  assert.ok(lines.some(l => l.includes('scenarios/corrupt.json')), lines.join('\n'))
  assert.equal(lines.some(l => l.includes(root)), false)
})

// The Walkthroughs page renders target route, frame count and phase count from the list.
test('listed scenarios include their target and phases', () => {
  const { service } = setup(true)
  const [listed] = service.listScenarios()
  assert.equal(typeof listed.target?.route, 'string')
  assert.ok(Array.isArray(listed.phases))
})

test('createSession validates loop options and starts at run 1', () => {
  const { service } = setup()
  service.createScenario(scenario())
  const plain = service.createSession('demo')
  assert.equal(plain.run, 1)
  assert.equal(plain.loop, undefined)
  const looped = service.createSession('demo', { loop: true, loopPauseSec: 30 })
  assert.deepEqual([looped.loop, looped.loopPauseSec, looped.run], [true, 30, 1])
  assert.equal(service.createSession('demo', { loop: true }).loopPauseSec, 0)
  assert.equal(service.createSession('demo', { loop: false }).loop, undefined)
  for (const opts of [{ loop: 'yes' }, { loop: true, loopPauseSec: 601 }, { loop: true, loopPauseSec: -1 },
    { loop: true, loopPauseSec: 1.5 }, { loopPauseSec: 10 }, { loop: false, loopPauseSec: 10 }]) {
    assert.throws(() => service.createSession('demo', opts), e => e.status === 400, JSON.stringify(opts))
  }
})

test('a loop session counts runs on completion and stays running until stopped', async () => {
  const { service } = setup()
  service.createScenario(scenario())
  const { id } = service.createSession('demo', { loop: true, loopPauseSec: 5 })
  await service.act(id, 'boot')
  await service.act(id, 'start')
  await service.progress(id, { phase: 1, step: 1 })
  let s = await service.progress(id, { phase: 1, step: 1, status: 'failed', error: 'nope' })
  assert.equal(s.status, 'failed', 'a failed run still ends the session')
  await service.act(id, 'reset')
  await service.act(id, 'boot')
  await service.act(id, 'start')
  s = await service.progress(id, { phase: 1, step: 2, status: 'completed' })
  assert.deepEqual([s.status, s.run, s.currentPhase, s.currentStep, s.completedSteps], ['running', 2, 0, 0, 0])
  s = await service.progress(id, { phase: 0, step: 1 })
  assert.equal(s.completedSteps, 1)
  s = await service.progress(id, { phase: 1, step: 2, status: 'completed' })
  assert.equal(s.run, 3)
  s = await service.act(id, 'stop')
  assert.deepEqual([s.status, s.run], ['stopped', 3])
  await assert.rejects(service.progress(id, { phase: 1, step: 2, status: 'completed' }), e => e.status === 409)
  s = await service.act(id, 'reset')
  assert.deepEqual([s.status, s.run, s.loop, s.loopPauseSec], ['created', 1, true, 5])
})
