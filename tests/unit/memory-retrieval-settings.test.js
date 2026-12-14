// Memory recall settings (data/memories/retrieval.json): defaults, validation, partial updates, and the route.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'retrieval-settings-'))
const file = path.join(process.env.VOID_DATA_DIR, 'memories', 'retrieval.json')

const settings = require('../../server/services/memory-retrieval-settings')

test.beforeEach(() => fs.rmSync(file, { force: true }))

test('with no file the defaults apply', () => {
  assert.deepEqual(settings.getRetrievalSettings(), JSON.parse(JSON.stringify(settings.DEFAULTS)))
})

test('a stored value out of range or of the wrong type reads as its default', () => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ graph: { hops: 9, seeds: 3 }, recency: { weight: 'lots' }, context: null }))
  const read = settings.getRetrievalSettings()
  assert.equal(read.graph.hops, settings.DEFAULTS.graph.hops)
  assert.equal(read.graph.seeds, 3)
  assert.equal(read.recency.weight, settings.DEFAULTS.recency.weight)
  assert.deepEqual(read.context, { ...settings.DEFAULTS.context })
})

test('an update changes only the fields it names and is written to the data dir', () => {
  const r = settings.updateRetrievalSettings({ graph: { hops: 2 }, citations: { enabled: false } })
  assert.equal(r.success, true)
  assert.equal(r.settings.graph.hops, 2)
  assert.equal(r.settings.graph.seeds, settings.DEFAULTS.graph.seeds)
  assert.equal(r.settings.citations.enabled, false)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), r.settings)
  assert.deepEqual(settings.getRetrievalSettings(), r.settings)
})

test('a bad update is refused with a message naming the field, and nothing is written', () => {
  for (const [patch, pattern] of [
    [{ graph: { hops: 3 } }, /graph\.hops.*1 to 2/],
    [{ graph: { hops: 1.5 } }, /whole number/],
    [{ recency: { weight: 2 } }, /recency\.weight/],
    [{ context: { budgetTokens: 50 } }, /context\.budgetTokens/],
    [{ citations: { enabled: 'yes' } }, /true or false/],
    [{ graph: { depth: 2 } }, /unknown setting "graph\.depth"/],
    [{ fusion: {} }, /unknown settings group/],
    [{ constructor: {} }, /unknown settings group/],
    [{ graph: { constructor: 1 } }, /unknown setting "graph\.constructor"/],
    [{ graph: { toString: 1 } }, /unknown setting/],
    [JSON.parse('{"__proto__": {"hops": 2}}'), /unknown settings group/],
    [JSON.parse('{"graph": {"__proto__": 1}}'), /unknown setting/],
    [{ graph: [] }, /graph must be an object/],
    [null, /must be an object/]
  ]) {
    const r = settings.updateRetrievalSettings(patch)
    assert.equal(r.success, false, JSON.stringify(patch))
    assert.match(r.error, pattern)
  }
  assert.equal(fs.existsSync(file), false)
})

test('GET and PUT /api/memories/retrieval read and change the settings; a bad body answers 400', async (t) => {
  const express = require('express')
  const { errorHandler } = require('../../server/middleware/error-handler')
  const router = require('../../server/routes/memories')
  const app = express()
  app.use(express.json())
  app.use('/api/memories', router)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const url = `http://127.0.0.1:${server.address().port}/api/memories/retrieval`
  const put = (body) => fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })

  const got = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json()
  assert.equal(got.success, true)
  assert.equal(got.settings.graph.hops, settings.DEFAULTS.graph.hops)
  assert.ok(got.defaults, 'defaults are sent so the page can offer a reset')

  const ok = await put({ recency: { halfLifeDays: 30 } })
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).settings.recency.halfLifeDays, 30)

  const bad = await put({ recency: { halfLifeDays: 0 } })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).error, /halfLifeDays/)

  for (const body of ['{"graph":{"constructor":1}}', '{"__proto__":{"hops":2}}']) {
    const inherited = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(5000) })
    assert.equal(inherited.status, 400, body)
  }
})
