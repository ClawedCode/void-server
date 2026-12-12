// server/services/health-service.js: concurrent probes with per-probe timeouts, overall status,
// and warning dismissals stored in data/health/dismissed.json (keyed by id + message hash).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createHealthService, messageHash } = require('../../server/services/health-service')

const tmpFile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'health', 'dismissed.json')
}

const probe = (id, result, delay = 0) => ({
  id,
  label: id.toUpperCase(),
  run: () => new Promise(resolve => setTimeout(() => resolve(typeof result === 'function' ? result() : result), delay))
})

const make = (t, probes, extra = {}) => createHealthService({
  probes,
  timeoutMs: 100,
  dismissedFile: tmpFile(t),
  getVersion: () => ({ version: '9.9.9', commit: 'c'.repeat(40), shortCommit: 'ccccccc', branch: 'main' }),
  publicRoutes: [{ methods: ['GET'], pattern: '^\\/api\\/version\\/?$' }],
  ...extra
})

const byId = (report) => Object.fromEntries(report.subsystems.map(s => [s.id, s]))

test('overall status is the worst subsystem status', async (t) => {
  const ok = { status: 'ok', message: 'fine' }
  const warn = { status: 'warn', message: 'meh', hint: 'do x' }
  const fail = { status: 'fail', message: 'down', hint: 'start it' }
  assert.equal((await make(t, [probe('a', ok), probe('b', ok)]).check()).status, 'ok')
  assert.equal((await make(t, [probe('a', ok), probe('b', warn)]).check()).status, 'warn')
  assert.equal((await make(t, [probe('a', warn), probe('b', fail)]).check()).status, 'fail')
  const report = await make(t, [probe('a', ok), probe('b', warn)]).check()
  assert.deepEqual(byId(report).b, { id: 'b', label: 'B', status: 'warn', message: 'meh', hint: 'do x', details: null, dismissed: false, durationMs: byId(report).b.durationMs })
  assert.equal(report.version.version, '9.9.9')
  assert.equal(report.version.shortCommit, 'ccccccc')
  assert.deepEqual(report.publicRoutes, [{ methods: ['GET'], pattern: '^\\/api\\/version\\/?$' }])
  assert.equal(typeof report.checkedAt, 'string')
})

// check() resolving at all proves the hanging probe was cut off; the test timeout turns a hang into a failure
test('a hanging probe times out on its own while the others report', { timeout: 30_000 }, async (t) => {
  const hang = { id: 'hang', label: 'Hang', run: () => new Promise(() => {}) }
  const report = await make(t, [hang, probe('quick', { status: 'ok', message: 'up' }, 10)]).check()
  const subs = byId(report)
  assert.equal(subs.quick.status, 'ok')
  assert.equal(subs.hang.status, 'fail')
  assert.match(subs.hang.message, /No answer within 100 ms/)
  assert.equal(report.status, 'fail')
})

test('probes run concurrently, and a probe may set its own timeout', async (t) => {
  // Each probe answers only once all three have started, so run one at a time the first would time out
  let started = 0
  let allStarted
  const gate = new Promise(resolve => { allStarted = resolve })
  const gated = (p) => ({ ...p, run: () => { if (++started === 3) allStarted(); return gate.then(p.run) } })
  const slowAllowed = { ...probe('slow', { status: 'ok', message: 'eventually' }, 150), timeoutMs: 300 }
  const report = await make(t, [probe('a', { status: 'ok', message: '' }), probe('b', { status: 'ok', message: '' }), slowAllowed].map(gated)).check()
  assert.deepEqual(report.subsystems.map(s => [s.id, s.status]), [['a', 'ok'], ['b', 'ok'], ['slow', 'ok']])
})

test('a probe that throws or returns junk becomes a fail', async (t) => {
  const report = await make(t, [
    { id: 'boom', label: 'Boom', run: async () => { throw new Error('kaput') } },
    { id: 'sync', label: 'Sync', run: () => { throw new Error('sync kaput') } },
    probe('junk', { status: 'great' })
  ]).check()
  const subs = byId(report)
  assert.equal(subs.boom.status, 'fail')
  assert.match(subs.boom.message, /kaput/)
  assert.equal(subs.sync.status, 'fail')
  assert.equal(subs.junk.status, 'fail')
})

test('dismissal round-trip: dismiss, persists across instances, restore', async (t) => {
  const file = tmpFile(t)
  const probes = [probe('ok', { status: 'ok', message: 'fine' }), probe('ollama', { status: 'warn', message: 'Ollama is not running', hint: 'start it' })]
  const health = make(t, probes, { dismissedFile: file })
  const before = await health.check()
  assert.equal(before.status, 'warn')

  const afterDismiss = await health.dismiss('ollama')
  assert.equal(byId(afterDismiss).ollama.dismissed, true)
  assert.equal(byId(afterDismiss).ollama.status, 'warn', 'status itself is kept')
  assert.equal(afterDismiss.status, 'ok', 'dismissed warnings do not count')
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(stored.ollama.hash, messageHash('Ollama is not running'))
  assert.equal(typeof stored.ollama.dismissedAt, 'string')

  const fresh = make(t, probes, { dismissedFile: file })
  assert.equal(byId(await fresh.check()).ollama.dismissed, true)

  const restored = await fresh.restore('ollama')
  assert.equal(byId(restored).ollama.dismissed, false)
  assert.equal(restored.status, 'warn')
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {})
})

test('a dismissal stops applying when the warning message changes', async (t) => {
  let message = 'void-plugin-a failed to load'
  const health = make(t, [probe('plugins', () => ({ status: 'warn', message }))])
  await health.check()
  await health.dismiss('plugins')
  assert.equal(byId(await health.check()).plugins.dismissed, true)
  message = 'void-plugin-a, void-plugin-b failed to load'
  const report = await health.check()
  assert.equal(byId(report).plugins.dismissed, false)
  assert.equal(report.status, 'warn')
})

test('dismiss rejects bad ids, unknown ids and non-warnings', async (t) => {
  const health = make(t, [probe('down', { status: 'fail', message: 'x' }), probe('fine', { status: 'ok', message: 'y' })])
  await assert.rejects(health.dismiss('../../etc'), (err) => err.status === 400)
  await assert.rejects(health.dismiss('__proto__'), (err) => err.status === 400)
  await assert.rejects(health.dismiss('nope'), (err) => err.status === 404)
  await assert.rejects(health.dismiss('down'), (err) => err.status === 404)
  await assert.rejects(health.dismiss('fine'), (err) => err.status === 404)
  await assert.rejects(health.restore('../x'), (err) => err.status === 400)
})

test('dismiss without a prior check runs one first', async (t) => {
  const health = make(t, [probe('ipfs', { status: 'warn', message: 'slow' })])
  const report = await health.dismiss('ipfs')
  assert.equal(byId(report).ipfs.dismissed, true)
})

test('a corrupt dismissed.json is surfaced in the report and blocks new dismissals', async (t) => {
  const file = tmpFile(t)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{ broken')
  const health = make(t, [probe('a', { status: 'warn', message: 'm' })], { dismissedFile: file })
  const report = await health.check()
  assert.match(report.dismissalsError, /JSON/)
  assert.equal(byId(report).a.dismissed, false)
  await assert.rejects(health.dismiss('a'), /JSON/)
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken', 'file left for the owner to inspect')
})

test('concurrent checks share one probe run; the next check runs the probes again', async (t) => {
  let runs = 0
  const counted = { id: 'counted', label: 'Counted', run: () => new Promise(resolve => { runs++; setTimeout(() => resolve({ status: 'ok', message: `run ${runs}` }), 20) }) }
  const health = make(t, [counted])
  const [a, b] = await Promise.all([health.check(), health.check()])
  assert.equal(runs, 1)
  assert.deepEqual(a.subsystems, b.subsystems)
  await health.check()
  assert.equal(runs, 2)
})

test('a publicRoutes function is read for each report, so plugin routes opened later show', async (t) => {
  const routes = [{ methods: ['GET'], pattern: '^\\/api\\/version\\/?$' }]
  const health = make(t, [probe('a', { status: 'ok', message: 'fine' })], { publicRoutes: () => routes })
  assert.equal((await health.check()).publicRoutes.length, 1)
  routes.push({ methods: ['POST'], pattern: '^\\/api\\/livecode\\/audience\\/suggestions\\/?$' })
  assert.equal((await health.check()).publicRoutes.length, 2)
})
