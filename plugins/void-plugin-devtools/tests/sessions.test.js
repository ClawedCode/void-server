// Agent console sessions: one at a time, streamed to subscribers, cancellable, persisted with a capped and
// scrubbed output, pruned to the newest sessions, and marked interrupted when the server stopped mid-run.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { createAgentSessions } = require('../server/sessions')
const { readJson, writeJsonAtomic } = require('../../../server/lib/atomic-json')
const { scrub } = require('../../../server/lib/scrub')
const { isSafeId, resolveInside } = require('../../../server/lib/safe-path')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')

const TOKEN = `${'ghp'}_${'b2'.repeat(18)}`
const AGENTS = [
  { id: 'codex-sub', name: 'Codex', harness: 'codex', harnessLabel: 'Codex', offered: true, reason: null },
  { id: 'direct-api', name: 'Direct', harness: 'direct', harnessLabel: 'Built-in', offered: false, reason: 'no CLI' }
]

// A checkout whose runAgent the test drives: emit(text) streams, finish(result) ends the run
const fakeCheckout = () => {
  const runs = []
  return {
    runs,
    agents: () => AGENTS,
    runAgent: (opts) => new Promise((resolve, reject) => {
      const run = { opts, emit: (text) => opts.onOutput(text, 'stdout'), finish: resolve, fail: reject }
      opts.signal.addEventListener('abort', () => resolve({ success: false, errorCode: 'cancelled', error: 'Cancelled', exitCode: null }))
      runs.push(run)
    })
  }
}

const make = (t, over = {}) => {
  const dir = path.join(tmpDir('devtools-sessions-', t), 'sessions')
  const checkout = over.checkout || fakeCheckout()
  let clock = Date.parse('2026-12-11T10:00:00Z')
  const sessions = createAgentSessions({
    dir,
    checkout,
    lib: { readJson, writeJsonAtomic, scrubSecrets: scrub, isSafeId, resolveInside },
    now: () => new Date(clock += 1000),
    keep: over.keep ?? 100,
    outputCap: over.outputCap ?? 256 * 1024
  })
  return { sessions, checkout, dir }
}

test('a run streams to subscribers, ends with its exit code and is stored with a scrubbed output', async (t) => {
  const { sessions, checkout, dir } = make(t)
  await sessions.init()
  const started = await sessions.start({ preset: 'codex-sub', prompt: 'What does server/index.js do?', timeoutMinutes: 5 })
  assert.equal(started.status, 'running')
  assert.equal(started.harness, 'codex')
  assert.equal(checkout.runs[0].opts.timeoutMs, 5 * 60 * 1000)
  assert.equal(checkout.runs[0].opts.preset, 'codex-sub')

  const events = []
  const off = sessions.subscribe(started.id, e => events.push(e))
  checkout.runs[0].emit('Reading files...\n')
  checkout.runs[0].emit(`found ${TOKEN}\n`)
  assert.equal((await sessions.get(started.id)).output.includes('Reading files'), true)
  checkout.runs[0].finish({ success: true, exitCode: 0, content: 'done' })
  await sessions.idle()
  off()

  assert.deepEqual(events.filter(e => e.type === 'output').map(e => e.text)[0], 'Reading files...\n')
  assert.ok(events.every(e => !JSON.stringify(e).includes(TOKEN)))
  const end = events.find(e => e.type === 'end')
  assert.equal(end.session.status, 'done')
  assert.equal(end.session.exitCode, 0)

  const stored = JSON.parse(fs.readFileSync(path.join(dir, `${started.id}.json`), 'utf8'))
  assert.equal(stored.prompt, 'What does server/index.js do?')
  assert.equal(stored.status, 'done')
  assert.equal(stored.exitCode, 0)
  assert.ok(stored.endedAt > stored.startedAt)
  assert.ok(!stored.output.includes(TOKEN))
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, `${started.id}.json`)).mode & 0o777, 0o600)
})

test('only one session runs at a time; bad input and presets that are not offered are refused', async (t) => {
  const { sessions, checkout } = make(t)
  await sessions.init()
  const status = (body) => sessions.start(body).then(() => 200, err => err.status)
  assert.equal(await status({ preset: 'direct-api', prompt: 'hi' }), 409)
  assert.equal(await status({ preset: 'missing', prompt: 'hi' }), 404)
  assert.equal(await status({ preset: '../x', prompt: 'hi' }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: '' }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: 'hi', timeoutMinutes: 0 }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: 'hi', timeoutMinutes: 61 }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: 'hi', timeoutMinutes: '5' }), 400)
  assert.equal(checkout.runs.length, 0)
  const first = await sessions.start({ preset: 'codex-sub', prompt: 'one' })
  assert.equal(await status({ preset: 'codex-sub', prompt: 'two' }), 409)
  checkout.runs[0].finish({ success: false, exitCode: 2, error: 'boom' })
  await sessions.idle()
  const done = await sessions.get(first.id)
  assert.equal(done.status, 'failed')
  assert.equal(done.exitCode, 2)
  assert.equal(done.error, 'boom')
  assert.equal(await status({ preset: 'codex-sub', prompt: 'two' }), 200)
})

test('cancel aborts the running session; a run that throws ends as failed', async (t) => {
  const { sessions, checkout } = make(t)
  await sessions.init()
  const s = await sessions.start({ preset: 'codex-sub', prompt: 'long job' })
  await assert.rejects(sessions.cancel('other-id'), err => err.status === 409)
  await sessions.cancel(s.id)
  await sessions.idle()
  assert.equal((await sessions.get(s.id)).status, 'cancelled')
  assert.equal(checkout.runs[0].opts.signal.aborted, true)

  const t2 = await sessions.start({ preset: 'codex-sub', prompt: 'not ready' })
  checkout.runs[1].fail(Object.assign(new Error('Preset "codex-sub" is not ready: Codex is not installed'), { status: 409 }))
  await sessions.idle()
  const failed = await sessions.get(t2.id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /not installed/)
})

test('a timeout is recorded as such', async (t) => {
  const { sessions, checkout } = make(t)
  await sessions.init()
  const s = await sessions.start({ preset: 'codex-sub', prompt: 'slow' })
  checkout.runs[0].finish({ success: false, errorCode: 'timeout', error: 'Harness timed out after 600000ms', exitCode: null })
  await sessions.idle()
  assert.equal((await sessions.get(s.id)).status, 'timeout')
})

test('output is capped and marked truncated', async (t) => {
  const { sessions, checkout } = make(t, { outputCap: 10 })
  await sessions.init()
  const s = await sessions.start({ preset: 'codex-sub', prompt: 'chatty' })
  checkout.runs[0].emit('0123456')
  checkout.runs[0].emit('789abcdef')
  checkout.runs[0].finish({ success: true, exitCode: 0 })
  await sessions.idle()
  const done = await sessions.get(s.id)
  assert.equal(done.output, '0123456789')
  assert.equal(done.outputTruncated, true)
})

test('history lists newest first without output, prunes to keep, and get refuses unsafe ids', async (t) => {
  const { sessions, checkout, dir } = make(t, { keep: 2 })
  await sessions.init()
  for (let i = 0; i < 3; i++) {
    await sessions.start({ preset: 'codex-sub', prompt: `job ${i}` })
    checkout.runs[i].finish({ success: true, exitCode: 0 })
    await sessions.idle()
  }
  const list = await sessions.list()
  assert.deepEqual(list.map(s => s.prompt), ['job 2', 'job 1'])
  assert.ok(list.every(s => s.output === undefined))
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.json')).length, 2)
  await assert.rejects(sessions.get('../../etc/passwd'), err => err.status === 400)
  await assert.rejects(sessions.get('nope'), err => err.status === 404)
})

test('a session left running by a restart is marked interrupted', async (t) => {
  const { sessions, dir } = make(t)
  fs.mkdirSync(dir, { recursive: true })
  await writeJsonAtomic(path.join(dir, 'old-1.json'), { id: 'old-1', status: 'running', prompt: 'x', startedAt: '2026-12-10T00:00:00.000Z', output: '' })
  await sessions.init()
  const old = await sessions.get('old-1')
  assert.equal(old.status, 'interrupted')
  assert.ok(old.endedAt)
})

test('a session that has ended never reads as running, even while its final state is being written', async (t) => {
  const dir = path.join(tmpDir('devtools-sessions-slow-', t), 'sessions')
  const checkout = fakeCheckout()
  let releaseWrite = null
  const slowWrite = (file, data, options) => (data.status !== 'running' && !releaseWrite
    ? new Promise(resolve => { releaseWrite = () => resolve(writeJsonAtomic(file, data, options)) })
    : writeJsonAtomic(file, data, options))
  const sessions = createAgentSessions({ dir, checkout, lib: { readJson, writeJsonAtomic: slowWrite, scrubSecrets: scrub, isSafeId, resolveInside } })
  await sessions.init()
  const s = await sessions.start({ preset: 'codex-sub', prompt: 'x' })
  const events = []
  assert.equal(typeof sessions.subscribe(s.id, e => events.push(e)), 'function')
  checkout.runs[0].finish({ success: true, exitCode: 0 })
  while (!releaseWrite) await new Promise(resolve => setImmediate(resolve))
  assert.equal((await sessions.get(s.id)).status, 'done')
  assert.deepEqual(events, [], 'end is announced only once stored')
  releaseWrite()
  await sessions.idle()
  assert.equal(events.at(-1).type, 'end')
  assert.equal(sessions.subscribe(s.id, () => {}), null)
  assert.equal((await sessions.get(s.id)).status, 'done')
})
