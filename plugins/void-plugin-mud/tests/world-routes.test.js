const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { listen } = require('../../../tests/unit/helpers/http-server')
const { buildPluginContext } = require('../../../server/plugin-loader')
const mudPlugin = require('../server')
const { generate: fakeDress } = require('../support/fake-world-ai')
const { LIBRARY_MAP } = require('./support/world-fixture')

// The plugin on a fresh app with a stand-in AI provider and audit log; the owner guard is bypassed
// (covered by core tests). `worker` replaces the worker service when the capability is declared.
const startPlugin = async (t, { capabilities = ['ai'], reply = fakeDress, worker } = {}) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-world-routes-'))
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }))
  t.mock.method(console, 'log', () => {})
  const audits = []
  const prompts = []
  const aiProvider = {
    generate: async (prompt, opts) => {
      prompts.push({ prompt, opts })
      return { success: true, content: await reply(prompt) }
    }
  }
  const ctx = buildPluginContext({
    manifest: { capabilities },
    pluginName: 'void-plugin-mud',
    mountPath: '/mud',
    core: { dataRoot, express, aiProvider, audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) } }
  })
  ctx.guards = { requireOwner: (req, res, next) => next() }
  if (worker) ctx.services.worker = worker
  const app = express()
  await mudPlugin(app, ctx)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const { url } = await listen(app, t)
  const base = `${url}/api/mud`
  const call = (method, route, body) => fetch(`${base}${route}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  }).then(async res => ({ status: res.status, body: await res.json() }))
  return { call, audits, prompts, dataDir: ctx.dataDir }
}

// Polls for the outcome; the deadline only turns a stuck entry into a failure, so it is generous enough
// for a heavily loaded machine (a healthy run reaches the status in well under a second)
const waitFor = async (call, id, statuses) => {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const res = await call('GET', `/staging/${id}`)
    if (statuses.includes(res.body.entry?.status)) return res
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`staged world ${id} never reached ${statuses.join('/')}`)
}

test('world routes: a batch is generated in the background, reviewed, promoted and audited', async (t) => {
  const { call, audits, prompts } = await startPlugin(t)
  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 11, roomCount: 6 }] })
  assert.equal(queued.status, 202, JSON.stringify(queued.body))
  const [entry] = queued.body.entries
  assert.equal(entry.status, 'queued')

  const review = await waitFor(call, entry.id, ['ready', 'failed'])
  assert.equal(review.body.entry.status, 'ready', review.body.entry.error)
  assert.equal(prompts[0].opts.modelType, 'medium')
  assert.match(prompts[0].prompt, /Return ONLY a JSON object/)
  assert.equal(review.body.diff.target.replaces, false)
  assert.ok(review.body.diff.rooms.added.length >= 3)
  assert.deepEqual(review.body.diff.items.added.map(i => i.id), ['test_lantern'])
  assert.deepEqual(review.body.diff.encounters.added.map(e => e.id), ['test_warden'])
  assert.equal(typeof review.body.report.counts.error, 'number')

  const listed = await call('GET', '/staging')
  assert.deepEqual(listed.body.entries.map(e => e.id), [entry.id])
  assert.deepEqual(listed.body.queue, { running: null, pending: 0, max: 20 })
  assert.equal(listed.body.worker, null)
  assert.equal(listed.body.fakeAi, false)

  const promoted = await call('POST', `/staging/${entry.id}/promote`, { acceptErrors: true })
  assert.equal(promoted.status, 200, JSON.stringify(promoted.body))
  assert.equal(promoted.body.entry.status, 'promoted')
  const map = await call('GET', `/library/maps/${entry.mapId}`)
  assert.equal(map.status, 200)
  assert.equal(map.body.source, 'staged')
  assert.deepEqual(audits.map(a => [a.action, a.target]), [['plugin.mud.staging.promote', entry.id]])
  assert.equal(audits[0].detail.mapId, entry.mapId)

  assert.equal((await call('POST', `/staging/${entry.id}/promote`, {})).status, 409)
})

test('world routes: discard is audited; bad batches, unknown themes and missing maps are refused', async (t) => {
  const { call, audits } = await startPlugin(t)
  assert.equal((await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'enormous' }] })).status, 400)
  const unknownTheme = await call('POST', '/staging/batch', { requests: [{ theme: 'no_such_theme' }] })
  assert.equal(unknownTheme.status, 400)
  assert.match(unknownTheme.body.error, /Unknown theme/)
  assert.equal((await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', replaceMapId: 'map_gone' }] })).status, 400)
  const wrongTheme = await call('POST', '/staging/batch', { requests: [{ theme: 'void', replaceMapId: LIBRARY_MAP }] })
  assert.match(wrongTheme.body.error, /terminal map/)

  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 3, roomCount: 5 }] })
  const [entry] = queued.body.entries
  await waitFor(call, entry.id, ['ready', 'failed'])
  const discarded = await call('DELETE', `/staging/${entry.id}`)
  assert.equal(discarded.status, 200)
  assert.deepEqual(audits.map(a => [a.action, a.target, a.detail.status]), [['plugin.mud.staging.discard', entry.id, 'ready']])
  assert.equal((await call('GET', `/staging/${entry.id}`)).status, 404)
  assert.equal((await call('GET', '/staging/..%2Fetc')).status, 400)
})

test('world routes: a model reply that breaks the schema fails the entry and writes nothing to the library', async (t) => {
  const { call } = await startPlugin(t, { reply: async () => '{"rooms": [{"id": "R1", "name": "x", "description": "y", "onEnter": "eval(1)"}]}' })
  const before = (await call('GET', '/library/maps')).body
  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 1, roomCount: 5 }] })
  const failed = await waitFor(call, queued.body.entries[0].id, ['ready', 'failed'])
  assert.equal(failed.body.entry.status, 'failed')
  assert.match(failed.body.entry.error, /unknown key onEnter/)
  assert.deepEqual((await call('GET', '/library/maps')).body, before)
})

test('world routes: without an AI provider a batch entry fails with the 503 reason', async (t) => {
  const { call } = await startPlugin(t, { capabilities: [] })
  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 2, roomCount: 5 }] })
  const failed = await waitFor(call, queued.body.entries[0].id, ['ready', 'failed'])
  assert.match(failed.body.entry.error, /^AI provider unavailable/)
})

test('world routes: with the worker capability the queue is handed to the worker', async (t) => {
  const registered = []
  const worker = { register: (def) => registered.push(def), status: () => ({ state: 'running' }) }
  const { call } = await startPlugin(t, { capabilities: ['ai', 'worker'], worker })
  assert.equal(registered.length, 1)
  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 4, roomCount: 5 }] })
  const id = queued.body.entries[0].id
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal((await call('GET', `/staging/${id}`)).body.entry.status, 'queued', 'nothing runs until the worker starts')
  assert.deepEqual((await call('GET', '/staging')).body.worker, { state: 'running' })

  await registered[0].start()
  t.after(() => registered[0].stop())
  assert.equal((await waitFor(call, id, ['ready', 'failed'])).body.entry.status, 'ready')
})

test('world routes: VOID_MUD_FAKE_AI=1 generates without any AI provider and says so', async (t) => {
  process.env.VOID_MUD_FAKE_AI = '1'
  t.after(() => { delete process.env.VOID_MUD_FAKE_AI })
  const { call, prompts } = await startPlugin(t, { capabilities: [] })
  assert.equal((await call('GET', '/staging')).body.fakeAi, true)
  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 9, roomCount: 5 }] })
  const ready = await waitFor(call, queued.body.entries[0].id, ['ready', 'failed'])
  assert.equal(ready.body.entry.status, 'ready', ready.body.entry.error)
  assert.equal(prompts.length, 0)
})

test('world routes: balance runs on library and staged worlds are stored, listed, compared and deleted', async (t) => {
  const { call } = await startPlugin(t)
  const worlds = (await call('GET', '/balance/worlds')).body.worlds
  assert.ok(worlds.some(w => w.source === 'map' && w.id === LIBRARY_MAP))

  const report = await call('GET', `/balance/report?source=map&id=${LIBRARY_MAP}`)
  assert.equal(report.status, 200)
  assert.deepEqual(report.body.report.analysis.beyondGoal, ['R6', 'R7'])

  const first = await call('POST', '/balance/runs', { source: 'map', id: LIBRARY_MAP, policy: 'explorer', seed: 11 })
  assert.equal(first.status, 201, JSON.stringify(first.body))
  assert.match(first.body.run.id, /^run_\d+_[0-9a-f]{6}$/)
  assert.deepEqual(first.body.run.world, { source: 'map', id: LIBRARY_MAP, name: 'Test Dungeon Template' })
  assert.ok(first.body.run.moveLog.length > 0)

  const queued = await call('POST', '/staging/batch', { requests: [{ theme: 'terminal', size: 'small', seed: 21, roomCount: 6 }] })
  const stagedId = queued.body.entries[0].id
  await waitFor(call, stagedId, ['ready'])
  const second = await call('POST', '/balance/runs', { source: 'staging', id: stagedId, policy: 'random', seed: 5, maxSteps: 50 })
  assert.equal(second.status, 201, JSON.stringify(second.body))
  assert.equal(second.body.run.world.source, 'staging')

  const runs = (await call('GET', '/balance/runs')).body.runs
  assert.deepEqual(runs.map(r => r.id), [second.body.run.id, first.body.run.id])
  assert.equal(runs[0].moveLog, undefined, 'lists carry no move logs')

  const compared = await call('GET', `/balance/compare?a=${first.body.run.id}&b=${second.body.run.id}`)
  assert.equal(compared.body.rows.find(r => r.key === 'steps').a, first.body.run.steps)

  assert.equal((await call('POST', '/balance/runs', { source: 'map', id: LIBRARY_MAP, policy: 'cheater', seed: 1 })).status, 400)
  assert.equal((await call('POST', '/balance/runs', { source: 'web', id: 'x', policy: 'random' })).status, 400)
  assert.equal((await call('DELETE', `/balance/runs/${first.body.run.id}`)).status, 200)
  assert.equal((await call('GET', `/balance/runs/${first.body.run.id}`)).status, 404)
})
