// /api/memories/hygiene/* routes: validation (400), Neo4j down (503), service calls and audit entries.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const { createHygieneRouter } = require('../../server/routes/memory-hygiene')
const { errorHandler } = require('../../server/middleware/error-handler')

const runningJob = { status: 'running', dimension: 768, total: null, processed: 0, updated: 0, skipped: 0 }

const startApp = async (t, { available = true, hygiene = {}, reembed = {} } = {}) => {
  const calls = []
  const audits = []
  const record = (name, result) => async (...args) => {
    calls.push({ name, args })
    if (result instanceof Error) throw result
    return result
  }
  const service = {
    findDuplicates: record('findDuplicates', { threshold: 0.95, method: 'vector-index', notes: [], groups: [] }),
    mergeMemories: record('mergeMemories', { survivorId: 'a', merged: ['b'], movedRelationships: 1, importance: 0.9, mergedFrom: ['b'] }),
    findMissingSource: record('findMissingSource', { total: 0, memories: [] }),
    backfillSource: record('backfillSource', { source: 'manual', updated: ['a'], skipped: [] }),
    ...hygiene
  }
  const reembedJob = {
    status: () => ({ status: 'idle' }),
    start: record('reembed.start', runningJob),
    cancel: () => { calls.push({ name: 'reembed.cancel', args: [] }); return runningJob },
    ...reembed
  }
  const app = express()
  app.use(express.json())
  app.use('/api/memories/hygiene', createHygieneRouter({
    hygiene: service,
    isAvailable: async () => available,
    indexStatus: () => ({ vectorDimension: 768, reembedNeeded: { count: 2, dimension: 768, previousDimension: 384 } }),
    reembed: reembedJob,
    audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) }
  }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/memories/hygiene`
  const call = async (method, route, body) => {
    const res = await fetch(base + route, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, calls, audits }
}

test('GET duplicates passes the parsed threshold and returns the groups', async (t) => {
  const { call, calls } = await startApp(t)
  const res = await call('GET', '/duplicates?threshold=0.9')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(res.body.method, 'vector-index')
  assert.deepEqual(calls[0], { name: 'findDuplicates', args: [{ threshold: 0.9 }] })
})

test('GET duplicates rejects a bad threshold with 400', async (t) => {
  const { call, calls } = await startApp(t)
  for (const q of ['abc', '0.1', '2', '']) {
    const res = await call('GET', `/duplicates?threshold=${q}`)
    assert.equal(res.status, 400, q)
    assert.match(res.body.error, /threshold/)
  }
  assert.equal(calls.length, 0)
})

test('POST merge validates, merges and audits', async (t) => {
  const { call, calls, audits } = await startApp(t)
  assert.equal((await call('POST', '/merge', {})).status, 400)
  assert.equal((await call('POST', '/merge', { survivorId: 'a', duplicateIds: ['a'] })).status, 400)
  assert.equal(calls.length, 0)
  const res = await call('POST', '/merge', { survivorId: 'a', duplicateIds: ['b'] })
  assert.equal(res.status, 200)
  assert.equal(res.body.survivorId, 'a')
  assert.deepEqual(calls[0].args, [{ survivorId: 'a', duplicateIds: ['b'] }])
  assert.deepEqual(audits, [{ action: 'memory.merge', target: 'a', detail: { merged: ['b'], movedRelationships: 1 } }])
})

test('POST merge of an unknown memory is 404 with the message', async (t) => {
  const { HttpError } = require('../../server/lib/http-error')
  const { call, audits } = await startApp(t, { hygiene: { mergeMemories: async () => { throw new HttpError(404, 'Memories not found: zz') } } })
  const res = await call('POST', '/merge', { survivorId: 'a', duplicateIds: ['zz'] })
  assert.equal(res.status, 404)
  assert.match(res.body.error, /zz/)
  assert.equal(audits.length, 0)
})

test('GET missing-source validates limit', async (t) => {
  const { call, calls } = await startApp(t)
  assert.equal((await call('GET', '/missing-source?limit=0')).status, 400)
  const res = await call('GET', '/missing-source?limit=25')
  assert.equal(res.status, 200)
  assert.deepEqual(calls[0].args, [{ limit: 25 }])
})

test('POST backfill-source validates, backfills and audits', async (t) => {
  const { call, calls, audits } = await startApp(t)
  assert.equal((await call('POST', '/backfill-source', { ids: ['a'] })).status, 400)
  assert.equal((await call('POST', '/backfill-source', { ids: [], source: 'manual' })).status, 400)
  assert.equal((await call('POST', '/backfill-source', { ids: ['a'], source: 'bad<label>' })).status, 400)
  assert.equal(calls.length, 0)
  const res = await call('POST', '/backfill-source', { ids: ['a'], source: 'manual' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.updated, ['a'])
  assert.deepEqual(calls[0].args, [{ ids: ['a'], source: 'manual' }])
  assert.deepEqual(audits, [{ action: 'memory.source.backfill', target: null, detail: { source: 'manual', updated: 1 } }])
})

test('GET index-status reports the vector index and re-embedding needs', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/index-status')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.indexes.reembedNeeded, { count: 2, dimension: 768, previousDimension: 384 })
})

test('every hygiene route answers 503 while Neo4j is down', async (t) => {
  const { call, calls } = await startApp(t, { available: false })
  for (const [method, route, body] of [['GET', '/duplicates'], ['POST', '/merge', { survivorId: 'a', duplicateIds: ['b'] }], ['GET', '/missing-source'], ['POST', '/backfill-source', { ids: ['a'], source: 'x' }]]) {
    const res = await call(method, route, body)
    assert.equal(res.status, 503, route)
    assert.match(res.body.error, /Neo4j/)
  }
  assert.equal(calls.length, 0)
  assert.equal((await call('GET', '/index-status')).status, 200, 'cached index state answers while Neo4j is down')
})

test('POST reembed starts the job (202) and audits it', async (t) => {
  const { call, calls, audits } = await startApp(t)
  const res = await call('POST', '/reembed', {})
  assert.equal(res.status, 202)
  assert.deepEqual(res.body.job, runningJob)
  assert.deepEqual(calls.map(c => c.name), ['reembed.start'])
  assert.deepEqual(audits, [{ action: 'memory.reembed', target: null, detail: { dimension: 768 } }])
})

test('POST reembed passes on the job refusals (409 running, 503 model unreachable) without auditing', async (t) => {
  const { HttpError } = require('../../server/lib/http-error')
  for (const [status, message] of [[409, 'Re-embedding is already running'], [503, 'The embedding model is not reachable']]) {
    const { call, audits } = await startApp(t, { reembed: { start: async () => { throw new HttpError(status, message) } } })
    const res = await call('POST', '/reembed', {})
    assert.equal(res.status, status)
    assert.equal(res.body.error, message)
    assert.equal(audits.length, 0)
  }
})

test('GET reembed and cancel answer from the job state, even while Neo4j is down', async (t) => {
  const { call, calls } = await startApp(t, { available: false })
  const status = await call('GET', '/reembed')
  assert.equal(status.status, 200)
  assert.deepEqual(status.body.job, { status: 'idle' })
  const cancel = await call('POST', '/reembed/cancel', {})
  assert.equal(cancel.status, 200)
  assert.deepEqual(calls.map(c => c.name), ['reembed.cancel'])
  assert.equal((await call('POST', '/reembed', {})).status, 503, 'starting needs Neo4j')
})

test('POST reembed/cancel with nothing running is 409', async (t) => {
  const { HttpError } = require('../../server/lib/http-error')
  const { call } = await startApp(t, { reembed: { cancel: () => { throw new HttpError(409, 'Re-embedding is not running') } } })
  const res = await call('POST', '/reembed/cancel', {})
  assert.equal(res.status, 409)
  assert.match(res.body.error, /not running/)
})
