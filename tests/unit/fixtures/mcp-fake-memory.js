// Preloaded (node --require) into the spawned MCP stdio process by mcp-stdio.test.js: replaces the memory
// services with fakes so the test never touches Neo4j. The search fake also logs, to prove console output
// stays off stdout.
const path = require('path')

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

stub('memory-service.js', {
  searchMemories: async (query) => {
    console.log(`🔍 fake search ran`)
    return [{ id: 'mem_1', content: { text: `found for ${query.length} chars` }, source: 'manual', embedding: [0.5] }]
  },
  getMemory: async (id) => (id === 'mem_1' ? { id: 'mem_1', content: { text: 'one' } } : null),
  getRelatedMemories: async () => [],
  createMemory: async (data) => ({ ...data, id: 'mem_2' }),
  isNeo4jAvailable: async () => true,
  CATEGORIES: { void: {} }
})
stub('memory-query-service.js', {
  getRelevantMemories: async () => [{ id: 'mem_3', content: 'recalled', matchSource: 'keyword' }]
})
