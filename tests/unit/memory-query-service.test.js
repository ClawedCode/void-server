// Chat context retrieval: hybrid search feeds the RAG memories and their provenance reaches the debug info.
const test = require('node:test')
const assert = require('node:assert/strict')

const { retrieveRelevantMemories, buildMemoryDebug } = require('../../server/services/memory-query-service')

const mem = (id, extra = {}) => ({ properties: { id, content: `memory ${id}`, category: 'void', importance: 0.5, ...extra } })

const fakeDb = ({ available = true, user = [], category = [], recent = [] } = {}) => ({
  isAvailable: async () => available,
  read: async (cypher) => {
    if (cypher.includes(':MENTIONS]')) return user.map(id => ({ m: mem(id) }))
    if (cypher.includes('{category: $category}')) return category.map(id => ({ m: mem(id) }))
    if (cypher.includes('m.importance >= $minImportance')) return recent.map(id => ({ m: mem(id) }))
    throw new Error(`unexpected cypher: ${cypher}`)
  }
})

const prov = (sources, fusedScore) => ({ sources, vectorRank: 1, vectorScore: 0.9, textRank: null, textScore: null, fusedScore })

const fakeSearch = (results, { mode = 'hybrid', notes = [] } = {}) => {
  const calls = []
  return {
    calls,
    search: async (text, opts) => {
      calls.push({ text, opts })
      return { results, mode, notes, k: 60 }
    }
  }
}

test('chat retrieval uses hybrid search and keeps each memory\'s provenance', async () => {
  const search = fakeSearch([
    { memory: mem('a'), provenance: prov(['vector', 'fulltext'], 2 / 61) },
    { memory: mem('b'), provenance: prov(['fulltext'], 1 / 62) }
  ])
  const out = await retrieveRelevantMemories({ message: 'tell me about the void', limit: 5 }, { db: fakeDb({ recent: ['r', 'a'] }), search })
  assert.equal(search.calls[0].text, 'tell me about the void')
  assert.deepEqual(out.search, { mode: 'hybrid', notes: [], k: 60 })
  assert.deepEqual(out.memories.map(m => m.id), ['a', 'b', 'r'])
  assert.equal(out.memories[0].matchSource, 'hybrid')
  assert.deepEqual(out.memories[0].provenance.sources, ['vector', 'fulltext'])
  assert.equal(out.memories[0].similarity, 0.9, 'vector cosine kept as similarity (MCP recall score)')
  assert.equal(out.memories[2].similarity, undefined)
  assert.equal(out.memories[2].matchSource, 'recent')
  assert.equal(out.memories[2].provenance, null)
  assert.equal(out.memories.filter(m => m.id === 'a').length, 1, 'deduplicated, hybrid entry wins')
})

test('hybrid relevance is scaled by fused score so the best fused memory ranks first', async () => {
  const search = fakeSearch([
    { memory: mem('weak'), provenance: prov(['fulltext'], 1 / 70) },
    { memory: mem('strong'), provenance: prov(['vector', 'fulltext'], 2 / 61) }
  ])
  const out = await retrieveRelevantMemories({ message: 'x' }, { db: fakeDb(), search })
  assert.deepEqual(out.memories.map(m => m.id), ['strong', 'weak'])
  assert.ok(out.memories[0].relevanceScore <= 12 && out.memories[0].relevanceScore > out.memories[1].relevanceScore)
})

test('a degraded search reports its mode and notes alongside the memories', async () => {
  const search = fakeSearch([{ memory: mem('a'), provenance: prov(['fulltext'], 1 / 61) }], { mode: 'fulltext-only', notes: ['embedding-unavailable'] })
  const out = await retrieveRelevantMemories({ message: 'x' }, { db: fakeDb(), search })
  assert.deepEqual(out.search, { mode: 'fulltext-only', notes: ['embedding-unavailable'], k: 60 })
})

test('provided keywords are searched when there is no message', async () => {
  const search = fakeSearch([])
  await retrieveRelevantMemories({ keywords: ['void', 'cats'] }, { db: fakeDb(), search })
  assert.equal(search.calls[0].text, 'void cats')
})

test('no Neo4j means no memories and no search', async () => {
  const search = fakeSearch([])
  const out = await retrieveRelevantMemories({ message: 'x' }, { db: fakeDb({ available: false }), search })
  assert.deepEqual(out, { memories: [], search: null })
  assert.equal(search.calls.length, 0)
})

test('buildMemoryDebug lists recalled memories with why they matched', () => {
  const memories = [
    { id: 'a', content: 'A', category: 'void', importance: 0.7, relevanceScore: 11.5, matchSource: 'hybrid', provenance: prov(['vector'], 1 / 61), embedding: [1] },
    { id: 'u', content: 'U', category: 'social', importance: 0.5, relevanceScore: 10, matchSource: 'user', provenance: null }
  ]
  const debug = buildMemoryDebug(memories, { mode: 'hybrid', notes: [], k: 60 })
  assert.deepEqual(debug.memorySearch, { mode: 'hybrid', notes: [], k: 60 })
  assert.deepEqual(debug.memoriesRetrieved[0], {
    id: 'a', content: 'A', category: 'void', importance: 0.7, relevanceScore: 11.5, matchSource: 'hybrid', provenance: prov(['vector'], 1 / 61)
  })
  assert.equal(debug.memoriesRetrieved[1].provenance, null)
  assert.equal(buildMemoryDebug([], null).memorySearch, null)
})
