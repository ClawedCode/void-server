// /api/memories graph routes (entities, timeline, review, reasoning, links): strict ids, 503 without the graph,
// audit entries with ids and kinds only (never memory text, names or notes), and mounted before /:id.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const { createMemoryGraphRouter } = require('../../server/routes/memory-graph-reasoning')
const { errorHandler } = require('../../server/middleware/error-handler')

const ENT = 'ent_0123456789ab'
const REV = 'review_0123456789abcdef'

const listen = async (t, app) => {
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/memories`
  return async (method, route, body) => {
    const res = await fetch(base + route, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    })
    return { status: res.status, body: await res.json() }
  }
}

const startApp = async (t, { available = true } = {}) => {
  const calls = []
  const audits = []
  const rec = (name, result) => async (...args) => {
    calls.push({ name, args })
    return typeof result === 'function' ? result(...args) : result
  }
  const app = express()
  app.use(express.json())
  app.use('/api/memories', createMemoryGraphRouter({
    entities: () => ({
      list: rec('entities.list', []),
      create: rec('entities.create', (body) => ({ entity: { id: ENT, name: body.name, kind: 'person' }, linked: 2 })),
      update: rec('entities.update', { entity: { id: ENT }, linked: 0 }),
      remove: rec('entities.remove', { id: ENT, links: 3 }),
      ownerLink: rec('entities.link', (id, memoryId) => ({ entityId: id, memoryId, linked: true })),
      unlink: rec('entities.unlink', (id, memoryId) => ({ entityId: id, memoryId, revoked: true })),
      ofMemory: rec('entities.ofMemory', [])
    }),
    links: () => ({
      supersede: rec('links.supersede', (a) => ({ type: 'SUPERSEDES', from: a.newerId, to: a.olderId })),
      contradict: rec('links.contradict', (a) => ({ type: 'CONTRADICTS', from: a.aId, to: a.bId })),
      revoke: rec('links.revoke', (a) => ({ ...a, revoked: true })),
      linksOf: rec('links.linksOf', [])
    }),
    timeline: () => ({ topic: rec('timeline.topic', (q) => ({ query: q, memories: [] })), entity: rec('timeline.entity', { entity: { id: ENT }, memories: [] }) }),
    review: () => ({
      list: rec('review.list', { items: [], count: 0 }),
      approve: rec('review.approve', (id) => ({ id, kind: 'contradiction', resolution: 'supersede' })),
      dismiss: rec('review.dismiss', (id) => ({ id, kind: 'entity' }))
    }),
    reasoning: () => ({
      status: rec('reasoning.status', { model: { available: false } }),
      analyze: rec('reasoning.analyze', { queued: true, position: 1 }),
      startScan: rec('reasoning.scan', { status: 'running', total: 4 }),
      cancelScan: () => ({ status: 'running', cancelling: true })
    }),
    localPresets: () => [{ id: 'ollama', name: 'Ollama' }],
    saveSettings: (patch) => ({ analyzeChat: true, preset: null, tier: 'light', ...patch }),
    isAvailable: async () => available,
    audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) }
  }))
  app.use(errorHandler)
  return { call: await listen(t, app), calls, audits }
}

test('entities: create, edit, link, unlink and delete, with strict ids and audits without names', async (t) => {
  const { call, calls, audits } = await startApp(t)
  const created = await call('POST', '/entities', { name: 'Secret Name', kind: 'person' })
  assert.equal(created.status, 201)
  assert.equal((await call('GET', '/entities/nope')).status, 400)
  assert.equal((await call('POST', `/entities/${ENT}/link`, {})).status, 400, 'memoryId is required')
  assert.equal((await call('POST', `/entities/${ENT}/unlink`, { memoryId: 'm1' })).body.revoked, true)
  assert.equal((await call('DELETE', `/entities/${ENT}`)).body.links, 3)
  assert.deepEqual(calls.find(c => c.name === 'entities.unlink').args, [ENT, 'm1'])
  assert.deepEqual(audits.map(a => a.action), ['memory.entity.create', 'memory.entity.unlink', 'memory.entity.delete'])
  assert.doesNotMatch(JSON.stringify(audits), /Secret Name/)
})

test('timeline: needs q, answers 503 without the graph', async (t) => {
  const { call, calls } = await startApp(t)
  assert.equal((await call('GET', '/timeline')).status, 400)
  const ok = await call('GET', '/timeline?q=coffee&scopes=space:work')
  assert.equal(ok.status, 200)
  assert.deepEqual(calls.find(c => c.name === 'timeline.topic').args, ['coffee', { scopes: ['shared', 'space:work'], limit: 30 }])
  const down = await startApp(t, { available: false })
  assert.equal((await down.call('GET', '/timeline?q=coffee')).status, 503)
})

test('review: approve and dismiss take review ids only, audited with kinds, never notes', async (t) => {
  const { call, calls, audits } = await startApp(t)
  assert.equal((await call('POST', '/review/inbox_0123456789abcdef/approve', {})).status, 400)
  const approved = await call('POST', `/review/${REV}/approve`, { resolution: 'supersede', note: 'private note' })
  assert.equal(approved.status, 200)
  assert.deepEqual(calls.find(c => c.name === 'review.approve').args, [REV, { resolution: 'supersede', note: 'private note' }])
  await call('POST', `/review/${REV}/dismiss`)
  assert.deepEqual(audits, [
    { action: 'memory.review.approve', target: REV, detail: { kind: 'contradiction', resolution: 'supersede' } },
    { action: 'memory.review.dismiss', target: REV, detail: { kind: 'entity' } }
  ])
})

test('reasoning: status with the local presets, settings, analyze and scan', async (t) => {
  const { call, audits } = await startApp(t)
  assert.deepEqual((await call('GET', '/reasoning')).body.presets, [{ id: 'ollama', name: 'Ollama' }])
  assert.equal((await call('PUT', '/reasoning/settings', { analyzeChat: false })).body.settings.analyzeChat, false)
  assert.equal((await call('POST', '/reasoning/analyze/m1')).status, 202)
  assert.equal((await call('POST', '/reasoning/scan', { limit: 20 })).status, 202)
  assert.equal((await call('POST', '/reasoning/scan/cancel')).body.scan.cancelling, true)
  assert.deepEqual(audits.map(a => a.action), ['memory.reasoning.settings', 'memory.reasoning.analyze', 'memory.reasoning.scan'])
})

test('links: supersede, contradicts and revoke, audited without notes', async (t) => {
  const { call, calls, audits } = await startApp(t)
  assert.equal((await call('POST', '/m2/supersede', {})).status, 400, 'olderId is required')
  await call('POST', '/m2/supersede', { olderId: 'm1', note: 'my private note' })
  assert.deepEqual(calls.find(c => c.name === 'links.supersede').args[0], { newerId: 'm2', olderId: 'm1', note: 'my private note', by: 'owner' })
  await call('POST', '/m3/contradicts', { otherId: 'm4' })
  await call('POST', '/links/revoke', { type: 'SUPERSEDES', fromId: 'm2', toId: 'm1' })
  assert.equal((await call('GET', '/m2/links')).status, 200)
  assert.deepEqual(audits.map(a => [a.action, a.target]), [['memory.link.supersede', 'm2'], ['memory.link.contradict', 'm3'], ['memory.link.revoke', 'm2']])
  assert.doesNotMatch(JSON.stringify(audits), /private note/)
})

test('in the memories router the graph routes come before /:id', async (t) => {
  process.env.NEO4J_URI = process.env.NEO4J_URI || 'bolt://127.0.0.1:9'
  const memoriesRouter = require('../../server/routes/memories')
  const app = express()
  app.use(express.json())
  app.use('/api/memories', memoriesRouter)
  app.use(errorHandler)
  const call = await listen(t, app)
  const res = await call('GET', '/entities')
  // With Neo4j unreachable the entities route answers 503; GET /:id would have said the memory was not found
  assert.equal(res.status, 503)
  assert.match(res.body.error, /entities need the graph database/)
})
