// Routes for the chat folding settings and the fold view. Services are stubbed.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { EventEmitter } = require('node:events')

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

let settings = { folding: { enabled: true, budgetTokens: 8000 } }
const foldCalls = []
stub('services/prompt-executor.js', {})
stub('services/chat-service.js', { getChat: (id) => (id === 'c1' ? { id } : null) })
stub('services/chat-settings.js', {
  getChatSettings: () => settings,
  updateChatSettings: (patch) => {
    if (patch.folding?.budgetTokens === 1) return { success: false, error: 'too small' }
    settings = { folding: { ...settings.folding, ...patch.folding } }
    return { success: true, settings }
  }
})
stub('services/chat-fold.js', {
  getFoldView: (chatId, branchId) => {
    foldCalls.push([chatId, branchId])
    return { boundaryMessageId: 'm5', recollection: 'r', foldedCount: 6 }
  }
})
const router = require('../../server/routes/chat')

const call = (method, url, body) => new Promise((resolve) => {
  const req = new EventEmitter()
  // the express app parses the query string; a bare router does not
  const query = Object.fromEntries(new URL(url, 'http://localhost').searchParams)
  Object.assign(req, { method, url, originalUrl: url, headers: {}, body, query })
  const res = { statusCode: 200 }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; resolve(res); return res }
  router.handle(req, res, () => resolve({ statusCode: 404 }))
})

test('GET /settings returns the chat settings, not a chat lookup', async () => {
  const res = await call('GET', '/settings')
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { success: true, settings })
})

test('PUT /settings saves valid settings and rejects invalid ones with 400', async () => {
  const ok = await call('PUT', '/settings', { folding: { enabled: false } })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.body.settings.folding.enabled, false)
  const bad = await call('PUT', '/settings', { folding: { budgetTokens: 1 } })
  assert.equal(bad.statusCode, 400)
  assert.equal(bad.body.error, 'too small')
})

test('GET /:id/fold returns the fold view for the requested branch', async () => {
  const res = await call('GET', '/c1/fold?branchId=b2')
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.fold.recollection, 'r')
  assert.deepEqual(foldCalls.at(-1), ['c1', 'b2'])
  assert.equal((await call('GET', '/nope/fold')).statusCode, 404)
})
