// The `memoryScope` plugin capability: present only when declared; writes go to plugin:<short-name> only, all or
// none, with the web source for untrusted text; supersession only between the plugin's own memories; search
// over the plugin's scope alone.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { buildPluginContext } = require('../../server/plugin-loader')
const { createPluginMemoryScope } = require('../../server/services/plugin-api/plugin-memory-scope')
const { tmpDir } = require('./helpers/tmp-dir')

const fakeStore = ({ available = true, failAt = Infinity } = {}) => {
  const memories = new Map()
  const calls = { create: [], remove: [], supersede: [], search: [], embedPending: 0 }
  let n = 0
  return {
    memories,
    calls,
    isAvailable: async () => available,
    create: async (data) => {
      calls.create.push(data)
      if (calls.create.length > failAt) throw new Error('graph write failed')
      const memory = { id: `mem_${++n}`, timestamp: `2026-12-13T00:00:0${n}Z`, ...data }
      memories.set(memory.id, memory)
      return memory
    },
    remove: async (id) => { calls.remove.push(id); memories.delete(id); return { success: true } },
    get: async (id) => memories.get(id) || null,
    supersede: async (link) => { calls.supersede.push(link); return { type: 'SUPERSEDES', from: link.newerId, to: link.olderId, by: link.by } },
    search: async (query, options) => {
      calls.search.push({ query, options })
      return {
        results: [
          { memory: { properties: { id: 'mem_a', content: 'Neo4j is a graph database.', context: 'Wikipedia: Neo4j', scope: 'plugin:knowledge', timestamp: '2026-12-13T00:00:00Z', tags: ['knowledge'] } }, provenance: { fusedScore: 0.03, vectorScore: 0.8, textScore: null } },
          { memory: { properties: { id: 'mem_b', content: 'leaked', scope: 'shared' } }, provenance: {} }
        ]
      }
    },
    embedPending: async () => { calls.embedPending++ }
  }
}

const item = (text, extra = {}) => ({ text, category: 'knowledge', ...extra })
const quiet = () => {}

test('ctx.services.memoryScope exists only when declared and names the plugin\'s scope', (t) => {
  const dataRoot = tmpDir('plugin-memory-scope-', t)
  const context = (capabilities) => buildPluginContext({
    manifest: { name: 'void-plugin-knowledge', capabilities },
    pluginName: 'void-plugin-knowledge',
    mountPath: '/knowledge',
    core: { dataRoot, express, memoryStore: fakeStore() }
  })
  assert.equal(context(['memory']).services.memoryScope, undefined)
  assert.equal(context(['memoryScope']).services.memoryScope.scope, 'plugin:knowledge')
})

test('add writes every item into the plugin\'s scope without embedding, then embeds in the background', async () => {
  const store = fakeStore()
  const scoped = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  const created = await scoped.add([item(' first ', { tags: ['a', 'a', 'b'], context: 'ctx' }), item('second', { importance: 0.9 })])
  assert.deepEqual(created.map(c => c.id), ['mem_1', 'mem_2'])
  const [first, second] = store.calls.create
  assert.equal(first.scope, 'plugin:knowledge')
  assert.equal(first.source, 'plugin:knowledge')
  assert.deepEqual(first.content, { text: 'first', context: 'ctx', impact: '', significance: 'normal' })
  assert.deepEqual(first.tags, ['a', 'b'])
  assert.equal(first.importance, 0.4)
  assert.equal(second.importance, 0.9)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.calls.embedPending, 1)
})

test('untrusted text gets the web source, so the rest of the server treats it as someone else\'s', async () => {
  const store = fakeStore()
  await createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet }).add([item('fetched')], { untrusted: true })
  assert.equal(store.calls.create[0].source, 'web')
  assert.equal(store.calls.create[0].scope, 'plugin:knowledge')
  assert.equal(require('../../server/services/memory-record-state').isUntrustedSource('web'), true)
})

test('add is all or none: a failed write removes what it wrote', async () => {
  const store = fakeStore({ failAt: 2 })
  const scoped = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  await assert.rejects(scoped.add([item('a'), item('b'), item('c')]), /graph write failed/)
  assert.deepEqual(store.calls.remove, ['mem_1', 'mem_2'])
  assert.equal(store.memories.size, 0)
  assert.equal(store.calls.embedPending, 0)
})

test('add checks every item before writing any, and needs the graph', async () => {
  const store = fakeStore()
  const scoped = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  for (const bad of [[], 'x', [item('')], [item('x'.repeat(4001))], [item('ok'), { text: 'no category' }], [item('ok', { category: 'Bad Category' })], [item('ok', { tags: ['x'.repeat(41)] })], [item('ok', { importance: 2 })], [item('ok', { context: 7 })], Array.from({ length: 201 }, () => item('x'))]) {
    await assert.rejects(scoped.add(bad), (err) => err.status === 400, JSON.stringify(bad).slice(0, 60))
  }
  assert.equal(store.calls.create.length, 0)
  const offline = createPluginMemoryScope('void-plugin-knowledge', { store: fakeStore({ available: false }), log: quiet })
  await assert.rejects(offline.add([item('x')]), (err) => err.status === 503)
})

test('supersede links two of the plugin\'s own memories only', async () => {
  const store = fakeStore()
  const scoped = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  const [older, newer] = await scoped.add([item('old'), item('new')])
  const link = await scoped.supersede(newer.id, older.id, { note: 'revision 1 -> 2' })
  assert.deepEqual(link, { type: 'SUPERSEDES', from: newer.id, to: older.id, by: 'plugin' })
  assert.deepEqual(store.calls.supersede[0], { newerId: newer.id, olderId: older.id, note: 'revision 1 -> 2', by: 'plugin', reason: null })

  store.memories.set('mem_owner', { id: 'mem_owner', scope: 'shared' })
  store.memories.set('mem_other', { id: 'mem_other', scope: 'plugin:other' })
  await assert.rejects(scoped.supersede(newer.id, 'mem_owner'), (err) => err.status === 403)
  await assert.rejects(scoped.supersede('mem_other', older.id), (err) => err.status === 403)
  await assert.rejects(scoped.supersede(newer.id, 'mem_missing'), (err) => err.status === 404)
  await assert.rejects(scoped.supersede(newer.id, ''), (err) => err.status === 400)
  assert.equal(store.calls.supersede.length, 1)
})

test('get returns the plugin\'s own memories and null for any other', async () => {
  const store = fakeStore()
  const scoped = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  const [own] = await scoped.add([item('mine', { context: 'where from' })])
  store.memories.set('mem_owner', { id: 'mem_owner', scope: 'shared', content: { text: 'private' } })
  assert.deepEqual(await scoped.get([own.id, 'mem_owner', 'mem_missing']), [
    { id: own.id, text: 'mine', context: 'where from', timestamp: own.timestamp },
    null,
    null
  ])
  await assert.rejects(scoped.get('mem_1'), (err) => err.status === 400)
  await assert.rejects(scoped.get([42]), (err) => err.status === 400)
})

test('search runs over the plugin\'s scope alone and never returns another scope\'s memory', async () => {
  const store = fakeStore()
  const scoped = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  const found = await scoped.search('graph database', { limit: 3 })
  assert.deepEqual(store.calls.search[0].options, { limit: 3, scopes: ['plugin:knowledge'], only: true, withdrawn: false })
  assert.deepEqual(found, [{
    id: 'mem_a',
    text: 'Neo4j is a graph database.',
    context: 'Wikipedia: Neo4j',
    timestamp: '2026-12-13T00:00:00Z',
    tags: ['knowledge'],
    score: { fused: 0.03, vector: 0.8, text: null }
  }])
  await assert.rejects(scoped.search(''), (err) => err.status === 400)
  await assert.rejects(scoped.search('x', { limit: 26 }), (err) => err.status === 400)
})

test('remove deletes the plugin\'s own memories, skips missing ones and refuses any other', async () => {
  const store = fakeStore()
  const memoryScope = createPluginMemoryScope('void-plugin-knowledge', { store, log: quiet })
  const [a, b] = await memoryScope.add([item('one'), item('two')])
  store.memories.set('mem_shared', { id: 'mem_shared', scope: 'shared' })
  await assert.rejects(memoryScope.remove([a.id, 'mem_shared']), { status: 403 })
  assert.ok(store.memories.has(a.id), 'nothing is removed when one id is outside the scope')
  assert.deepEqual(await memoryScope.remove([a.id, b.id, 'mem_gone', a.id]), { removed: 2 })
  assert.ok(!store.memories.has(a.id) && !store.memories.has(b.id))
  await assert.rejects(memoryScope.remove([]), { status: 400 })
})
