const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/walkthrough/runner.js')
const loadBridge = () => import('../../client/src/walkthrough/bridge.js')

const harness = ({ scenario, sendImpl, state = {}, eventResult = true }) => {
  const log = []
  const progress = []
  let clock = 0
  const h = {
    log, progress,
    get clock() { return clock },
    state,
    opts: {
      scenario,
      send: async (frame, msg) => {
        log.push(['send', frame, msg.action, msg.args])
        return sendImpl ? sendImpl(frame, msg) : { ok: true }
      },
      waitForEvent: async (frame, name, ms) => { log.push(['event', frame, name, ms]); return eventResult },
      getState: async () => h.state,
      sleep: async (ms) => { clock += ms; log.push(['sleep', ms]) },
      onProgress: p => progress.push(p)
    }
  }
  return h
}

const scenario = {
  phases: [
    { steps: [{ action: 'a.one', args: { x: 1 }, delay: 100 }, { frame: 2, action: 'a.two' }] },
    { steps: [{ action: 'a.three' }] }
  ]
}

test('runner executes steps in order', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario })
  const result = await createRunner(h.opts).run()
  assert.equal(result, 'completed')
  assert.deepEqual(h.log.filter(e => e[0] === 'send').map(e => [e[1], e[2]]), [[1, 'a.one'], [2, 'a.two'], [1, 'a.three']])
  assert.deepEqual(h.log[0], ['sleep', 100])
  assert.deepEqual(h.progress.map(p => `${p.phase}.${p.step}.${p.status}`),
    ['0.0.running', '0.0.done', '0.1.running', '0.1.done', '1.0.running', '1.0.done'])
})

test('runner fails on action error', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario, sendImpl: (f, m) => (m.action === 'a.two' ? { ok: false, error: 'boom' } : { ok: true }) })
  const result = await createRunner(h.opts).run()
  assert.equal(result, 'failed')
  assert.deepEqual(h.progress.at(-1), { phase: 0, step: 1, status: 'failed', error: 'boom' })
  assert.equal(h.log.some(e => e[2] === 'a.three'), false)
})

test('runner times out state wait', async () => {
  const { createRunner } = await load()
  const sc = { phases: [{ steps: [{ wait: { state: 'ready', equals: true }, timeout: 2000 }] }] }
  const h = harness({ scenario: sc, state: { ready: false } })
  const result = await createRunner(h.opts).run()
  assert.equal(result, 'failed')
  assert.equal(h.clock, 2000)
  assert.match(h.progress.at(-1).error, /^Timed out waiting: state ready equals true/)
})

test('runner satisfies state wait once state changes, and event waits', async () => {
  const { createRunner } = await load()
  const sc = { phases: [{ steps: [{ wait: { state: 'n', in: [2, 3] } }, { frame: 3, wait: { event: 'done' }, timeout: 700 }] }] }
  const h = harness({ scenario: sc, state: { n: 1 } })
  const base = h.opts.sleep
  h.opts.sleep = async (ms) => { await base(ms); if (h.clock >= 1000) h.state = { n: 2 } }
  assert.equal(await createRunner(h.opts).run(), 'completed')
  assert.equal(h.clock, 1000)
  assert.deepEqual(h.log.at(-1), ['event', 3, 'done', 700])

  const h2 = harness({ scenario: sc, state: { n: 2 }, eventResult: false })
  assert.equal(await createRunner(h2.opts).run(), 'failed')
  assert.equal(h2.progress.at(-1).error, 'Timed out waiting: event done')
})

test('runner resumes from given phase/step', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario })
  assert.equal(await createRunner(h.opts).run(0, 1), 'completed')
  assert.deepEqual(h.log.filter(e => e[0] === 'send').map(e => e[2]), ['a.two', 'a.three'])
})

test('stop halts before next step', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario })
  const orig = h.opts.send
  let runner
  h.opts.send = async (f, m) => { const r = await orig(f, m); runner.stop(); return r }
  runner = createRunner(h.opts)
  assert.equal(await runner.run(), 'stopped')
  assert.deepEqual(h.log.filter(e => e[0] === 'send').map(e => e[2]), ['a.one'])
})

test('stop during delay sends no further action', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario })
  let runner
  const base = h.opts.sleep
  h.opts.sleep = async (ms) => { await base(ms); runner.stop() }
  runner = createRunner(h.opts)
  assert.equal(await runner.run(), 'stopped')
  assert.equal(h.log.some(e => e[0] === 'send'), false)
})

test('pause holds the next step until resume', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario })
  const orig = h.opts.send
  let runner
  h.opts.send = async (f, m) => { const r = await orig(f, m); if (m.action === 'a.one') runner.pause(); return r }
  runner = createRunner(h.opts)
  const done = runner.run()
  await new Promise(r => setImmediate(r))
  assert.deepEqual(h.log.filter(e => e[0] === 'send').map(e => e[2]), ['a.one'])
  runner.resume()
  assert.equal(await done, 'completed')
})

test('bridge ignores foreign origins and answers commands/queries', async () => {
  const { createBridge, isWalkthroughFrame } = await loadBridge()
  const posted = []
  let listener
  const win = {
    location: { origin: 'http://h', search: '?walkthrough=1' },
    addEventListener: (_, fn) => { listener = fn },
    removeEventListener: () => {}
  }
  win.parent = { postMessage: (m, o) => posted.push([m, o]) }
  assert.equal(isWalkthroughFrame(win), true)
  assert.equal(isWalkthroughFrame({ ...win, parent: undefined, location: win.location }), true)
  const self = { location: win.location }
  self.parent = self
  assert.equal(isWalkthroughFrame(self), false)

  const b = createBridge({
    win,
    actions: { current: { 'm.go': async ({ n }) => n + 1, 'm.bad': () => { throw new Error('nope') } } },
    getState: { current: () => ({ s: 1 }) }
  })
  b.start()
  assert.deepEqual(posted[0], [{ type: 'walkthrough:ready', actions: ['m.go', 'm.bad'] }, 'http://h'])
  await listener({ origin: 'http://evil', data: { type: 'walkthrough:query', id: 'x' } })
  assert.equal(posted.length, 1)
  await listener({ origin: 'http://h', data: { type: 'walkthrough:command', id: 1, action: 'm.go', args: { n: 1 } } })
  await listener({ origin: 'http://h', data: { type: 'walkthrough:command', id: 2, action: 'm.bad' } })
  await listener({ origin: 'http://h', data: { type: 'walkthrough:command', id: 3, action: 'm.none' } })
  await listener({ origin: 'http://h', data: { type: 'walkthrough:query', id: 4 } })
  await listener({ origin: 'http://h', data: { type: 'walkthrough:command', id: 5, action: 'constructor' } })
  b.emit('ev', { k: 1 })
  assert.deepEqual(posted.slice(1).map(p => p[0]), [
    { type: 'walkthrough:response', id: 1, ok: true, result: 2 },
    { type: 'walkthrough:response', id: 2, ok: false, error: 'nope' },
    { type: 'walkthrough:response', id: 3, ok: false, error: 'Unknown action: m.none' },
    { type: 'walkthrough:state', id: 4, state: { s: 1 } },
    { type: 'walkthrough:response', id: 5, ok: false, error: 'Unknown action: constructor' },
    { type: 'walkthrough:event', name: 'ev', data: { k: 1 } }
  ])
})

const domScenario = {
  phases: [{ steps: [{ action: 'click', selector: '#go', frame: 2 }, { action: 'a.one' }, { action: 'type', selector: '#q', text: 'x', wait: { event: 'typed' } }] }]
}

test('DOM steps run through dom() with fresh events, page actions through send', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario: domScenario })
  h.opts.clearEvents = (frame) => h.log.push(['clear', frame])
  h.opts.dom = async (frame, step, signal) => { h.log.push(['dom', frame, step.action, signal.aborted]); return null }
  assert.equal(await createRunner(h.opts).run(), 'completed')
  assert.deepEqual(h.log.map(e => e.slice(0, 3)), [
    ['clear', 2], ['dom', 2, 'click'], ['send', 1, 'a.one'], ['clear', 1], ['dom', 1, 'type'], ['event', 1, 'typed']
  ])
})

test('a failing DOM step fails the run with its message; without dom() it fails clearly', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario: domScenario })
  h.opts.dom = async () => 'Element not found: #go (waited 10000 ms)'
  assert.equal(await createRunner(h.opts).run(), 'failed')
  assert.equal(h.progress.at(-1).error, 'Element not found: #go (waited 10000 ms)')

  const bare = harness({ scenario: domScenario })
  assert.equal(await createRunner(bare.opts).run(), 'failed')
  assert.equal(bare.progress.at(-1).error, 'DOM actions are not available')
})

test('stop returns at once while an action is still pending', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario })
  h.opts.send = () => new Promise(() => {})
  const runner = createRunner(h.opts)
  const done = runner.run()
  await new Promise(r => setImmediate(r))
  runner.stop()
  assert.equal(await done, 'stopped')
})

test('sleep resolves early and clears its timer when the signal aborts', async () => {
  const { sleep } = await load()
  const timers = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length
  const before = timers()
  const controller = new AbortController()
  const nap = sleep(600000, controller.signal)
  assert.equal(timers(), before + 1)
  controller.abort()
  await nap
  assert.equal(timers(), before)
  await sleep(1, controller.signal)
  await sleep(5)
})

const loopScenario = { phases: [{ steps: [{ action: 'a.one' }, { action: 'a.two' }] }] }

test('loop mode restarts the scenario after each completed run until stopped', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario: loopScenario })
  let runner
  const completed = []
  h.opts.loop = true
  h.opts.loopPauseMs = 5000
  h.opts.onRunComplete = async () => {
    completed.push(h.clock)
    if (completed.length === 3) runner.stop()
  }
  runner = createRunner(h.opts)
  assert.equal(await runner.run(0, 1), 'stopped')
  assert.deepEqual(h.log.filter(e => e[0] === 'send').map(e => e[2]), ['a.two', 'a.one', 'a.two', 'a.one', 'a.two'])
  assert.deepEqual(completed, [0, 5000, 10000])
  assert.deepEqual(h.log.filter(e => e[0] === 'sleep').map(e => e[1]), [5000, 5000])
})

test('loop mode stops at once during the pause between runs, leaving no timer behind', async () => {
  const { createRunner, sleep } = await load()
  const h = harness({ scenario: loopScenario })
  const timers = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length
  const before = timers()
  let runner
  h.opts.sleep = sleep
  h.opts.loop = true
  h.opts.loopPauseMs = 600000
  h.opts.onRunComplete = async () => { setImmediate(() => runner.stop()) }
  runner = createRunner(h.opts)
  const started = Date.now()
  assert.equal(await runner.run(), 'stopped')
  assert.ok(Date.now() - started < 1000)
  assert.equal(timers(), before)
  assert.equal(h.log.filter(e => e[0] === 'send').length, 2)
})

test('loop mode ends on a failed run and holds the next run while paused', async () => {
  const { createRunner } = await load()
  const h = harness({ scenario: loopScenario, sendImpl: () => ({ ok: false, error: 'boom' }) })
  h.opts.loop = true
  let runs = 0
  h.opts.onRunComplete = async () => { runs++ }
  assert.equal(await createRunner(h.opts).run(), 'failed')
  assert.equal(runs, 0)

  const p = harness({ scenario: loopScenario })
  let runner
  p.opts.loop = true
  p.opts.onRunComplete = async () => { if (++runs === 1) runner.pause(); else runner.stop() }
  runner = createRunner(p.opts)
  const done = runner.run()
  await new Promise(r => setImmediate(r))
  assert.equal(p.log.filter(e => e[0] === 'send').length, 2, 'second run waits for resume')
  runner.resume()
  assert.equal(await done, 'stopped')
  assert.equal(p.log.filter(e => e[0] === 'send').length, 4)
})
