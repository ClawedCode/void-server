// The default MCP memory facade calls the memory services' public functions (stubbed here: no Neo4j).
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const calls = []
const record = (name, answer) => async (...args) => { calls.push([name, ...args]); return answer }
const state = { available: true }

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
stub('memory-service.js', {
  searchMemories: record('searchMemories', Array.from({ length: 30 }, (_, i) => ({ id: `mem_${i}` }))),
  getMemory: record('getMemory', { id: 'mem_1' }),
  getRelatedMemories: record('getRelatedMemories', [{ id: 'mem_2' }]),
  createMemory: async (data) => { calls.push(['createMemory', data]); return { ...data, id: 'mem_9' } },
  isNeo4jAvailable: async () => state.available,
  CATEGORIES: { void: {}, social: {} }
})
stub('memory-query-service.js', {
  getRelevantMemories: record('getRelevantMemories', [{ id: 'mem_3' }])
})

const { defaultMemory } = require('../../server/services/mcp/memory-tools')

test('search uses the memory search and trims to the limit', async () => {
  const found = await defaultMemory.search('cats', 5, ['shared', 'space:work'])
  // withdrawn: false leaves withdrawn imported memories out in the search queries, before the limit
  assert.deepEqual(calls.at(-1), ['searchMemories', 'cats', { limit: 5, scopes: ['shared', 'space:work'], withdrawn: false }])
  assert.equal(found.length, 5)
})

test('get and related use getMemory and getRelatedMemories', async () => {
  assert.deepEqual(await defaultMemory.get('mem_1'), { id: 'mem_1' })
  assert.deepEqual(calls.at(-1), ['getMemory', 'mem_1'])
  await defaultMemory.related('mem_1', 4)
  assert.deepEqual(calls.at(-1), ['getRelatedMemories', 'mem_1', 4, { withdrawn: false }])
})

test('recall is the chat context retrieval: getRelevantMemories with the context as the message', async () => {
  await defaultMemory.recall('tell me about the void', 7, ['shared'])
  assert.deepEqual(calls.at(-1), ['getRelevantMemories', { message: 'tell me about the void', limit: 7, scopes: ['shared'] }])
})

test('add creates an mcp-sourced memory and refuses when the graph is unavailable', async () => {
  await defaultMemory.add({ content: 'a fact', category: 'social', importance: 0.8 })
  const [name, data] = calls.at(-1)
  assert.equal(name, 'createMemory')
  assert.deepEqual(data.content, { text: 'a fact', context: 'mcp', impact: '', significance: 'normal' })
  assert.equal(data.source, 'mcp')
  assert.equal(data.category, 'social')
  assert.equal(data.importance, 0.8)

  state.available = false
  const before = calls.length
  await assert.rejects(defaultMemory.add({ content: 'lost' }), /unavailable/i)
  assert.equal(calls.length, before)
  state.available = true
})

test('categories come from the memory service', () => {
  assert.deepEqual(defaultMemory.categories(), ['void', 'social'])
})
