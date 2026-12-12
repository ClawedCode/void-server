// Scoped recall through the MCP memory tools and the plugin `memory` capability: callers name extra scopes
// explicitly, shared is always included, and a memory outside the active scopes is never returned, even
// when the memory facade hands one back.
const test = require('node:test')
const assert = require('node:assert/strict')

const { createMemoryTools } = require('../../server/services/mcp/memory-tools')
const { createPluginMemory } = require('../../server/services/plugin-api/plugin-memory')

const mem = (id, scope) => ({ id, content: { text: `memory ${id}` }, category: 'void', importance: 0.5, tags: [], ...(scope && { scope }) })
const all = [mem('shared-1'), mem('work-1', 'space:work'), mem('ana-1', 'person:ana')]

// A facade that ignores scopes entirely, so the tools' own filter is what is being tested.
const leakyMemory = () => {
  const calls = []
  return {
    calls,
    search: async (...args) => { calls.push(['search', ...args]); return all },
    recall: async (...args) => { calls.push(['recall', ...args]); return all },
    get: async (id, ...rest) => { calls.push(['get', id, ...rest]); return all.find(m => m.id === id) || null },
    related: async (...args) => { calls.push(['related', ...args]); return all },
    add: async (data) => { calls.push(['add', data]); return mem('new', data.scope) },
    categories: () => ['void']
  }
}

const toolsFor = (memory) => Object.fromEntries(createMemoryTools({ memory }).map(t => [t.name, t]))
const ids = (result) => result.memories.map(m => m.id)

test('memory_search and memory_recall pass the active scopes and return shared plus those scopes only', async () => {
  const memory = leakyMemory()
  const tools = toolsFor(memory)
  assert.deepEqual(ids(await tools.memory_search.handler({ query: 'x' })), ['shared-1'])
  assert.deepEqual(memory.calls.at(-1), ['search', 'x', 10, ['shared']])
  assert.deepEqual(ids(await tools.memory_search.handler({ query: 'x', scopes: ['space:work'] })), ['shared-1', 'work-1'])
  assert.deepEqual(memory.calls.at(-1), ['search', 'x', 10, ['shared', 'space:work']])
  assert.deepEqual(ids(await tools.memory_recall.handler({ context: 'x', scopes: ['person:ana'] })), ['shared-1', 'ana-1'])
  assert.deepEqual(memory.calls.at(-1), ['recall', 'x', 10, ['shared', 'person:ana']])
})

test('memory_get and memory_related hide memories outside the active scopes', async () => {
  const tools = toolsFor(leakyMemory())
  await assert.rejects(tools.memory_get.handler({ id: 'work-1' }), /not found/i)
  assert.deepEqual(ids(await tools.memory_get.handler({ id: 'work-1', scopes: ['space:work'] })), ['work-1'])
  await assert.rejects(tools.memory_related.handler({ id: 'ana-1' }), /not found/i, 'a hidden memory reveals no neighbours')
  assert.deepEqual(ids(await tools.memory_related.handler({ id: 'shared-1' })), ['shared-1'])
})

test('the tools reject malformed scopes as a tool error, before calling the facade', async () => {
  const memory = leakyMemory()
  const tools = toolsFor(memory)
  for (const scopes of [['bogus'], 'space:work', [7]]) {
    await assert.rejects(tools.memory_search.handler({ query: 'x', scopes }), /scope/)
  }
  assert.equal(memory.calls.length, 0)
  assert.ok(tools.memory_search.inputSchema.properties.scopes)
  assert.ok(tools.memory_recall.inputSchema.properties.scopes)
})

test('memory_add writes into a named scope, shared by default', async () => {
  const memory = leakyMemory()
  const tools = toolsFor(memory)
  await tools.memory_add.handler({ content: 'fact' })
  assert.equal(memory.calls.at(-1)[1].scope, undefined)
  await tools.memory_add.handler({ content: 'fact', scope: 'space:work' })
  assert.equal(memory.calls.at(-1)[1].scope, 'space:work')
  await assert.rejects(tools.memory_add.handler({ content: 'fact', scope: 'room:1' }), /scope/)
})

test('plugins recall with explicit scopes through the same filter', async () => {
  const memory = leakyMemory()
  const plugin = createPluginMemory({ memory })
  const shared = await plugin.search('x')
  assert.deepEqual(shared.memories.map(m => m.id), ['shared-1'])
  const ana = await plugin.recall('x', { scopes: ['person:ana'], limit: 5 })
  assert.deepEqual(ana.memories.map(m => m.id), ['shared-1', 'ana-1'])
  assert.deepEqual(memory.calls.at(-1), ['recall', 'x', 5, ['shared', 'person:ana']])
  await assert.rejects(plugin.search('x', { scopes: ['nope'] }), /scope/)
  assert.equal(plugin.add, undefined, 'the plugin capability is read-only')
})

test('the plugin loader hands out ctx.services.memory only with the memory capability', () => {
  const express = require('express')
  const fs = require('fs')
  const os = require('os')
  const path = require('path')
  const { buildPluginContext } = require('../../server/plugin-loader')
  const core = { dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-mem-')), express, memory: leakyMemory() }
  const without = buildPluginContext({ manifest: { capabilities: [] }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(without.services.memory, undefined)
  const withCap = buildPluginContext({ manifest: { capabilities: ['memory'] }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(typeof withCap.services.memory.search, 'function')
  assert.equal(typeof withCap.services.memory.recall, 'function')
})
