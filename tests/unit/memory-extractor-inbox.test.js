// Model-proposed memories (<memory> tags in a reply) go to the review inbox unless the owner turned on
// auto-approve, in which case they are written straight to the graph as before. Either way they carry the
// chat's scope. Inbox and graph are fakes.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-extract-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')

const extractor = require('../../server/services/memory-extractor')
const memoryService = require('../../server/services/memory-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')

const reply = 'Sure.\n<memory category="social" importance="0.8" tags="cats, ana">Ana likes cats</memory>\nBye'
const meta = { chatId: 'chat-1', templateId: 'tpl', userMessage: 'hi', scope: 'space:work' }

const fakeInbox = (autoApproveModel) => {
  const proposals = []
  return {
    proposals,
    getSettings: async () => ({ autoApproveModel }),
    propose: async (items) => { proposals.push(...items); return { held: items.map((_, i) => ({ id: `inbox_${i}` })), skipped: [] } }
  }
}

test('with auto-approve off, model memories are held in the inbox, not saved', async () => {
  const inbox = fakeInbox(false)
  const saved = []
  const out = await extractor.processResponse(reply, meta, { inbox, save: async (m) => { saved.push(m); return { saved: m.length } } })
  assert.equal(out.response, 'Sure.\n\nBye')
  assert.equal(out.memoriesExtracted, 0)
  assert.equal(out.memoriesProposed, 1)
  assert.equal(saved.length, 0)
  assert.deepEqual(inbox.proposals, [{
    kind: 'model',
    reason: 'Proposed by the model in a chat reply',
    source: { chatId: 'chat-1', templateId: 'tpl' },
    proposed: { text: 'Ana likes cats', category: 'social', importance: 0.8, tags: ['cats', 'ana'], scope: 'space:work' }
  }])
})

test('with auto-approve on, model memories are saved straight away with the chat scope', async () => {
  const inbox = fakeInbox(true)
  const saved = []
  const out = await extractor.processResponse(reply, meta, { inbox, save: async (m, md) => { saved.push({ m, md }); return { saved: m.length } } })
  assert.equal(out.memoriesExtracted, 1)
  assert.equal(out.memoriesProposed, 0)
  assert.equal(inbox.proposals.length, 0)
  assert.equal(saved[0].md.scope, 'space:work')
})

test('memories saved straight away from chat are queued for the local model\'s analysis; held ones are not', async () => {
  const analyzed = []
  const save = async (m) => ({ saved: m.length, memories: m.map((_, i) => ({ id: `mem_${i}` })) })
  await extractor.processResponse(reply, meta, { inbox: fakeInbox(true), save, analyze: (list) => analyzed.push(...list.map(x => x.id)) })
  assert.deepEqual(analyzed, ['mem_0'])
  await extractor.processResponse(reply, meta, { inbox: fakeInbox(false), save, analyze: () => assert.fail('a held memory is analysed only once approved') })
})

test('a reply without memory tags touches neither the inbox nor the graph', async () => {
  const inbox = { getSettings: async () => assert.fail('no settings read'), propose: async () => assert.fail('nothing proposed') }
  const out = await extractor.processResponse('plain reply', meta, { inbox, save: async () => assert.fail('nothing saved') })
  assert.deepEqual(out, { response: 'plain reply', memoriesExtracted: 0, memoriesProposed: 0 })
})

test('saveExtractedMemories writes each memory with the chat scope through the create path', async (t) => {
  const db = getNeo4jService()
  const savedAvailable = db.isAvailable
  const savedCreate = memoryService.createMemory
  const created = []
  db.isAvailable = async () => true
  memoryService.createMemory = async (data) => { created.push(data); return { ...data, id: 'mem_1' } }
  t.after(() => { db.isAvailable = savedAvailable; memoryService.createMemory = savedCreate })
  const out = await extractor.saveExtractedMemories([{ content: 'Ana likes cats', category: 'social', importance: 0.8, tags: [] }], meta)
  assert.equal(out.saved, 1)
  assert.equal(created[0].scope, 'space:work')
  assert.equal(created[0].source, 'llm-extracted')
})
