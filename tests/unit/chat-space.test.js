// A chat's space: stored on the chat, validated, and turned into the chat's active recall scopes and the
// default scope of memories written in it. Real chat service on a temp data dir; memory services are fakes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-space-'))

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const recalls = []
const extracted = []
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async () => ({ ready: true }),
  getProvider: () => ({ generate: async () => ({ success: true, content: 'reply <memory category="social">Ana likes cats</memory>', model: 'fake' }) }),
  getPreset: () => ({ enabled: true })
})
stub('neo4j-service.js', { getNeo4jService: () => ({ isMemoryEnabled: () => true, isAvailable: async () => true }) })
stub('memory-query-service.js', {
  retrieveRelevantMemories: async (context) => { recalls.push(context); return { memories: [], search: null } },
  formatMemoriesForPrompt: () => '',
  buildMemoryDebug: () => ({ memorySearch: null, memoriesRetrieved: [] })
})
stub('memory-extractor.js', {
  getMemoryInstructions: () => '',
  processResponse: async (response, metadata) => {
    extracted.push(metadata)
    return { response: 'reply', memoriesExtracted: 0, memoriesProposed: 1 }
  }
})

const executor = require('../../server/services/prompt-executor')
const chatService = require('../../server/services/chat-service')

test('a chat stores its space; bad space ids are refused and null clears it', async () => {
  const { chat } = await chatService.createChat('chat', 'spaced', null, 'work')
  assert.equal(chat.space, 'work')
  assert.equal((await chatService.listChats()).find(c => c.id === chat.id).space, 'work')

  for (const bad of ['', 'a b', 'space:work', 'x'.repeat(65), 7]) {
    const r = await chatService.updateChat(chat.id, { space: bad })
    assert.equal(r.success, false, String(bad))
    assert.equal(r.status, 400)
  }
  assert.equal((await chatService.getChat(chat.id)).space, 'work')
  assert.equal((await chatService.updateChat(chat.id, { space: 'home' })).chat.space, 'home')
  assert.equal((await chatService.updateChat(chat.id, { space: null })).chat.space, undefined)
  assert.equal((await chatService.createChat('chat', 'bad', null, 'no spaces')).success, false)
})

test('a chat with a space recalls shared plus its space and writes into its space', async () => {
  const { chat } = await chatService.createChat('chat', 'work chat', null, 'work')
  const r = await executor.executeChat(chat.id, 'hello', {})
  assert.equal(r.success, true, r.error)
  assert.deepEqual(recalls.at(-1).scopes, ['shared', 'space:work'])
  assert.equal(extracted.at(-1).scope, 'space:work')
  assert.equal(extracted.at(-1).chatId, chat.id)
  assert.equal(r.memoriesProposed, 1)
})

test('a chat without a space recalls and writes shared memories only', async () => {
  const { chat } = await chatService.createChat('chat', 'plain chat')
  await executor.executeChat(chat.id, 'hello', {})
  assert.deepEqual(recalls.at(-1).scopes, ['shared'])
  assert.equal(extracted.at(-1).scope, 'shared')
})

test('PUT /api/chat/:id answers 400 for a bad space and 404 for an unknown chat', async (t) => {
  const express = require('express')
  const router = require('../../server/routes/chat')
  const app = express()
  app.use(express.json())
  app.use('/api/chat', router)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/chat`
  const put = (id, body) => fetch(`${base}/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
  const { chat } = await chatService.createChat('chat', 'route chat')
  assert.equal((await put(chat.id, { space: 'not ok' })).status, 400)
  assert.equal((await put(chat.id, { space: 'work' })).status, 200)
  assert.equal((await put('chat-missing', { space: 'work' })).status, 404)
  const created = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ templateId: 'chat', space: 'home' }), signal: AbortSignal.timeout(5000) })
  assert.equal(created.status, 201)
  assert.equal((await created.json()).chat.space, 'home')
})
