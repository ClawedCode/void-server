// /api/memories routes and scopes: search and context take explicit scopes, writes validate the scope,
// and /scopes lists the scopes in use. The memory services are stubbed; nothing real is reached.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-routes-scope-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')

const servicePath = require.resolve('../../server/services/memory-service')
const queryPath = require.resolve('../../server/services/memory-query-service')
const routesPath = require.resolve('../../server/routes/memories')

// Anything a route touches beyond the stub is a test bug: fail loudly instead of reaching a real service.
const strict = (name, stub) => new Proxy(stub, {
  get: (target, key) => (key in target ? target[key] : () => { throw new Error(`unstubbed ${name}.${String(key)}`) })
})

const startApp = async (t, { service = {}, query = {} } = {}) => {
  const saved = [servicePath, queryPath].map(p => [p, require.cache[p]])
  const real = require(servicePath)
  require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: strict('memory-service', { CATEGORIES: real.CATEGORIES, ...service }) }
  require.cache[queryPath] = { id: queryPath, filename: queryPath, loaded: true, exports: strict('memory-query-service', query) }
  delete require.cache[routesPath]
  const router = require(routesPath)
  for (const [p, entry] of saved) require.cache[p] = entry
  delete require.cache[routesPath]

  const app = express()
  app.use(express.json())
  app.use('/api/memories', router)
  app.use(errorHandler)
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

test('GET /search passes explicit scopes, shared only by default', async (t) => {
  const seen = []
  const call = await startApp(t, {
    service: {
      searchMemoriesWithProvenance: async (q, opts) => { seen.push(opts); return { memories: [], search: { mode: 'hybrid', notes: [], k: 60 } } }
    }
  })
  assert.equal((await call('GET', '/search?q=x')).status, 200)
  assert.equal((await call('GET', '/search?q=x&scopes=space:work,person:ana')).status, 200)
  assert.deepEqual(seen.map(o => o.scopes), [['shared'], ['shared', 'space:work', 'person:ana']])
})

test('GET /search rejects malformed scopes with 400 before searching', async (t) => {
  const call = await startApp(t, { service: { searchMemoriesWithProvenance: async () => assert.fail('should not search') } })
  for (const bad of ['space:', 'everything', 'space:a,<b>']) {
    const res = await call('GET', `/search?q=x&scopes=${encodeURIComponent(bad)}`)
    assert.equal(res.status, 400, bad)
    assert.match(res.body.error, /scope/)
  }
})

test('GET /context passes scopes to chat recall', async (t) => {
  const seen = []
  const call = await startApp(t, {
    query: {
      retrieveRelevantMemories: async (ctx) => { seen.push(ctx.scopes); return { memories: [], search: null } },
      formatMemoriesForPrompt: () => ''
    }
  })
  assert.equal((await call('GET', '/context?message=hi&scopes=space:work')).status, 200)
  assert.equal((await call('GET', '/context?message=hi')).status, 200)
  assert.deepEqual(seen, [['shared', 'space:work'], ['shared']])
  assert.equal((await call('GET', '/context?message=hi&scopes=nope')).status, 400)
})

test('POST and PUT reject a malformed scope with 400 and pass a good one through', async (t) => {
  const { HttpError } = require('../../server/lib/http-error')
  const { parseScope } = require('../../server/services/memory-scope')
  const created = []
  const call = await startApp(t, {
    service: {
      createMemory: async (data) => { parseScope(data.scope); created.push(data.scope); return { id: 'm1', scope: data.scope } },
      updateMemory: async (id, updates) => {
        if (updates.scope !== undefined && updates.scope !== 'shared') throw new HttpError(400, 'scope "x" must be ...')
        return { success: true, memory: { id, scope: updates.scope } }
      }
    }
  })
  assert.equal((await call('POST', '/', { content: { text: 'x' }, scope: 'room:1' })).status, 400)
  const ok = await call('POST', '/', { content: { text: 'x' }, scope: 'space:work' })
  assert.equal(ok.status, 201)
  assert.equal(ok.body.memory.scope, 'space:work')
  assert.deepEqual(created, ['space:work'])
  assert.equal((await call('PUT', '/m1', { scope: 'x' })).status, 400)
  assert.equal((await call('PUT', '/m1', { scope: 'shared' })).status, 200)
})

test('GET /scopes lists the scopes in use with counts', async (t) => {
  const call = await startApp(t, { service: { listScopes: async () => [{ scope: 'shared', count: 3 }, { scope: 'space:work', count: 1 }] } })
  const res = await call('GET', '/scopes')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.scopes, [{ scope: 'shared', count: 3 }, { scope: 'space:work', count: 1 }])
})
