// MCP memory tools: argument mapping onto the memory facade, result caps and shaping (no embeddings).
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMemoryTools, LIMITS } = require('../../server/services/mcp/memory-tools')

const memoryNode = (n, extra = {}) => ({
  id: `mem_${n}`,
  content: { text: `memory ${n}`, context: 'chat', impact: '', significance: 'normal' },
  category: 'void',
  importance: 0.6,
  timestamp: '2026-12-01T00:00:00.000Z',
  tags: ['void'],
  type: 'observation',
  source: 'manual',
  embedding: [0.1, 0.2, 0.3],
  metrics: { views: 3 },
  ...extra
})

// Records every call; each method answers from `answers` (a value or a function of the arguments).
const fakeMemory = (answers = {}) => {
  const calls = []
  const method = (name, fallback) => async (...args) => {
    calls.push([name, ...args])
    const answer = answers[name] ?? fallback
    return typeof answer === 'function' ? answer(...args) : answer
  }
  return {
    calls,
    search: method('search', []),
    get: method('get', null),
    related: method('related', []),
    recall: method('recall', []),
    add: method('add', (data) => memoryNode(99, { content: { text: data.content }, source: 'mcp' })),
    categories: () => ['void', 'social']
  }
}

const toolsFor = (memory) => Object.fromEntries(createMemoryTools({ memory }).map(t => [t.name, t]))

test('the six memory tools are defined with object input schemas; only memory_add writes', () => {
  const tools = createMemoryTools({ memory: fakeMemory() })
  assert.deepEqual(tools.map(t => t.name), ['memory_search', 'memory_get', 'memory_related', 'memory_recall', 'memory_timeline', 'memory_add'])
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object', tool.name)
    assert.ok(tool.description.length > 20, tool.name)
    assert.equal(typeof tool.handler, 'function')
  }
  assert.deepEqual(tools.filter(t => t.write).map(t => t.name), ['memory_add'])
})

test('memory_search passes the query and a clamped limit', async () => {
  const memory = fakeMemory({ search: [memoryNode(1)] })
  const tools = toolsFor(memory)
  const result = await tools['memory_search'].handler({ query: 'void cats' })
  assert.deepEqual(memory.calls.at(-1), ['search', 'void cats', 10, ['shared']])
  assert.equal(result.count, 1)
  assert.equal(result.memories[0].id, 'mem_1')
  await tools['memory_search'].handler({ query: 'x', limit: 500 })
  assert.deepEqual(memory.calls.at(-1), ['search', 'x', LIMITS.MAX_ITEMS, ['shared']])
  await tools['memory_search'].handler({ query: 'x', limit: 0 })
  assert.deepEqual(memory.calls.at(-1), ['search', 'x', 1, ['shared']])
  await tools['memory_search'].handler({ query: 'x', limit: 'lots' })
  assert.deepEqual(memory.calls.at(-1), ['search', 'x', 10, ['shared']])
})

test('memory_get, memory_related and memory_recall map onto their services', async () => {
  const memory = fakeMemory({
    get: (id) => (id === 'mem_1' ? memoryNode(1) : null),
    related: [memoryNode(2), memoryNode(3)],
    recall: [{ ...memoryNode(4), content: 'flat text', context: 'chat', relevanceScore: 9.6, similarity: 0.8, matchSource: 'semantic' }]
  })
  const tools = toolsFor(memory)

  const got = await tools['memory_get'].handler({ id: 'mem_1' })
  assert.deepEqual(memory.calls.at(-1), ['get', 'mem_1', ['shared']])
  assert.equal(got.memories[0].content, 'memory 1')
  await assert.rejects(tools['memory_get'].handler({ id: 'mem_404' }), /not found/i)

  const related = await tools['memory_related'].handler({ id: 'mem_1', limit: 2 })
  assert.deepEqual(memory.calls.at(-1), ['related', 'mem_1', 2, ['shared']])
  assert.deepEqual(related.memories.map(m => m.id), ['mem_2', 'mem_3'])

  const recalled = await tools['memory_recall'].handler({ context: 'what do we know about the void?', limit: 3 })
  assert.deepEqual(memory.calls.at(-1), ['recall', 'what do we know about the void?', 3, ['shared']])
  assert.equal(recalled.memories[0].content, 'flat text')
  assert.equal(recalled.memories[0].match, 'semantic')
  assert.equal(recalled.memories[0].score, 0.8)
})

test('memory_add validates input and passes content, category and importance', async () => {
  const memory = fakeMemory()
  const tools = toolsFor(memory)
  await assert.rejects(tools['memory_add'].handler({}), /content/)
  await assert.rejects(tools['memory_add'].handler({ content: '   ' }), /content/)
  await assert.rejects(tools['memory_add'].handler({ content: 'x'.repeat(LIMITS.MAX_ADD_CHARS + 1) }), /content/)
  await assert.rejects(tools['memory_add'].handler({ content: 'ok', category: 'nope' }), /category/)
  await assert.rejects(tools['memory_add'].handler({ content: 'ok', importance: 2 }), /importance/)
  assert.equal(memory.calls.length, 0)

  const added = await tools['memory_add'].handler({ content: ' learned a thing ', category: 'social', importance: 0.9 })
  assert.deepEqual(memory.calls.at(-1), ['add', { content: 'learned a thing', category: 'social', importance: 0.9 }])
  assert.equal(added.count, 1)
  assert.equal(added.memories[0].provenance.source, 'mcp')

  await tools['memory_add'].handler({ content: 'no extras' })
  assert.deepEqual(memory.calls.at(-1), ['add', { content: 'no extras', category: undefined, importance: undefined }])
})

test('query, id and context arguments are required strings of bounded length', async () => {
  const tools = toolsFor(fakeMemory())
  await assert.rejects(tools['memory_search'].handler({}), /query/)
  await assert.rejects(tools['memory_search'].handler({ query: 42 }), /query/)
  await assert.rejects(tools['memory_search'].handler({ query: 'x'.repeat(LIMITS.MAX_QUERY_CHARS + 1) }), /query/)
  await assert.rejects(tools['memory_get'].handler({ id: '' }), /id/)
  await assert.rejects(tools['memory_related'].handler({ id: ['a'] }), /id/)
  await assert.rejects(tools['memory_recall'].handler({ context: '' }), /context/)
})

test('results carry ids and provenance but never embeddings or metrics', async () => {
  const federated = memoryNode(5, {
    source: 'federation',
    provenance: { sourceServerId: 'void-abc', originalId: 'mem_9', importedAt: '2026-11-01T00:00:00.000Z', contentHash: 'h' }
  })
  const tools = toolsFor(fakeMemory({ search: [federated] }))
  const result = await tools['memory_search'].handler({ query: 'x' })
  const [m] = result.memories
  assert.equal(m.id, 'mem_5')
  assert.deepEqual(m.provenance, {
    source: 'federation', type: 'observation', timestamp: '2026-12-01T00:00:00.000Z',
    sourceServerId: 'void-abc', originalId: 'mem_9', importedAt: '2026-11-01T00:00:00.000Z', untrusted: true
  })
  const text = JSON.stringify(result)
  assert.ok(!text.includes('embedding'))
  assert.ok(!text.includes('0.1,0.2'))
  assert.ok(!text.includes('metrics'))
})

test('at most 25 items, each trimmed, are returned even when a service ignores the limit', async () => {
  const many = Array.from({ length: 60 }, (_, i) => memoryNode(i, {
    content: { text: 'x'.repeat(5000), context: 'c'.repeat(1000) },
    tags: Array.from({ length: 40 }, (_, t) => `tag-${t}-${'y'.repeat(100)}`)
  }))
  const tools = toolsFor(fakeMemory({ search: many, related: many, recall: many, get: many[1] }))
  for (const [name, args] of [['memory_search', { query: 'x', limit: 25 }], ['memory_related', { id: 'mem_1', limit: 99 }], ['memory_recall', { context: 'x', limit: 25 }]]) {
    const result = await tools[name].handler(args)
    assert.ok(result.memories.length <= LIMITS.MAX_ITEMS, name)
    for (const m of result.memories) {
      assert.ok(m.content.length <= LIMITS.MAX_CONTENT_CHARS + 1, name)
      assert.ok(m.context.length <= LIMITS.MAX_CONTEXT_CHARS + 1, name)
      assert.ok(m.tags.length <= LIMITS.MAX_TAGS, name)
      assert.ok(m.tags.every(t => t.length <= LIMITS.MAX_TAG_CHARS + 1), name)
    }
  }
})

test('the whole response stays under the byte cap, dropping trailing items and saying so', async () => {
  // 3-byte characters: 25 items x 1000 chars would be ~75 KB without the cap
  const heavy = Array.from({ length: 25 }, (_, i) => memoryNode(i, { content: { text: '€'.repeat(5000) } }))
  const tools = toolsFor(fakeMemory({ search: heavy }))
  const result = await tools['memory_search'].handler({ query: 'x', limit: 25 })
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= LIMITS.MAX_RESPONSE_BYTES)
  assert.equal(result.truncated, true)
  assert.equal(result.count, result.memories.length)
  assert.ok(result.memories.length > 0 && result.memories.length < 25)

  const light = await toolsFor(fakeMemory({ search: [memoryNode(1)] }))['memory_search'].handler({ query: 'x' })
  assert.equal(light.truncated, false)
})

test('withdrawn imported memories are left out of search, related and recall unless kept; get still returns one, marked', async () => {
  const at = '2026-12-11T00:00:05.000Z'
  const imported = (n, record) => memoryNode(n, { source: 'record', record: { root: 'bafkreiroot', head: 'bafkreiroot', author: 'a', withdrawnAt: at, imported: true, kept: false, ...record } })
  const gone = imported(1)
  const kept = imported(2, { kept: true })
  const own = memoryNode(3, { record: { root: 'bafkreiown', head: 'bafkreiown', author: 'b', withdrawnAt: at, imported: false, kept: false } })
  // Recall results come from the query service, which carries the raw marks
  const recalledGone = { ...memoryNode(4), content: 'flat', source: 'record', recordWithdrawnAt: at }
  const tools = toolsFor(fakeMemory({ search: [gone, kept, own], related: [gone, kept, own], recall: [recalledGone, kept], get: (id) => (id === 'mem_1' ? gone : kept) }))
  assert.deepEqual((await tools['memory_search'].handler({ query: 'x' })).memories.map(m => m.id), ['mem_2', 'mem_3'])
  assert.deepEqual((await tools['memory_related'].handler({ id: 'mem_2' })).memories.map(m => m.id), ['mem_2', 'mem_3'])
  assert.deepEqual((await tools['memory_recall'].handler({ context: 'x' })).memories.map(m => m.id), ['mem_2'])
  const got = await tools['memory_get'].handler({ id: 'mem_1' })
  assert.equal(got.count, 1)
  assert.equal(got.memories[0].withdrawn, true)
  assert.equal(got.memories[0].provenance.untrusted, true)
  assert.equal((await tools['memory_get'].handler({ id: 'mem_2' })).memories[0].withdrawn, undefined)
})
