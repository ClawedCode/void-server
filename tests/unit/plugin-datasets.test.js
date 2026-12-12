// The `datasets` plugin capability (read-only bulk access to the owner's chats and memories) and the
// secret helpers every plugin gets on ctx.lib (scrubSecrets, secretKinds).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const bip39 = require('bip39')
const express = require('express')
const { buildPluginContext } = require('../../server/plugin-loader')
const { createPluginDatasets } = require('../../server/services/plugin-api/plugin-datasets')
const { secretKinds, registerSecret } = require('../../server/lib/scrub')

const alnum = (n) => Array.from({ length: n }, (_, i) => 'aB3dE5gH7jK9mN2pQ4sT6vW8xY'[(i * 7) % 26]).join('')

const fakeChats = () => ({
  list: () => [
    { id: 'c1', title: 'First', templateId: 't', space: 'work', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', messageCount: 3, extra: 'x' }
  ],
  messages: (id) => (id === 'c1'
    ? [
        { id: 'm1', role: 'user', content: 'hi', timestamp: '2026-01-01T00:00:00Z', provider: 'p' },
        { id: 'm2', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:01Z' },
        { id: 'm3', role: 'system', content: 'ignored', timestamp: '2026-01-01T00:00:02Z' },
        { id: 'm4', role: 'assistant', content: { not: 'text' }, timestamp: '2026-01-01T00:00:03Z' }
      ]
    : null)
})

const fakeMemory = () => ({
  all: async () => [
    { id: 'mem_1', content: { text: 'own fact', context: 'chat' }, category: 'social', scope: 'shared', importance: 0.5, tags: ['a'], source: 'manual', timestamp: '2026-01-01T00:00:00Z', embedding: [1, 2, 3] },
    { id: 'mem_2', content: { text: 'peer fact' }, category: 'void', source: 'federation' },
    { id: 'mem_3', content: 'market fact', category: 'void', scope: 'space:work', source: 'marketplace' }
  ]
})

test('listChats returns metadata only', async () => {
  const datasets = createPluginDatasets({ chats: fakeChats(), memory: fakeMemory() })
  assert.deepEqual(await datasets.listChats(), [
    { id: 'c1', title: 'First', templateId: 't', space: 'work', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', messageCount: 3 }
  ])
})

test('chatMessages returns user and assistant text turns of the active branch, null for unknown or unsafe ids', async () => {
  const chats = fakeChats()
  const seen = []
  const datasets = createPluginDatasets({ chats: { ...chats, messages: (id) => { seen.push(id); return chats.messages(id) } }, memory: fakeMemory() })
  assert.deepEqual(await datasets.chatMessages('c1'), [
    { role: 'user', content: 'hi', timestamp: '2026-01-01T00:00:00Z' },
    { role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:01Z' }
  ])
  assert.equal(await datasets.chatMessages('nope'), null)
  assert.equal(await datasets.chatMessages('../secrets'), null)
  assert.equal(await datasets.chatMessages(42), null)
  assert.deepEqual(seen, ['c1', 'nope'], 'unsafe ids never reach the chat store')
})

test('listMemories shapes every memory with scope and an untrusted flag, never embeddings', async () => {
  const datasets = createPluginDatasets({ chats: fakeChats(), memory: fakeMemory() })
  const memories = await datasets.listMemories()
  assert.deepEqual(memories[0], {
    id: 'mem_1', text: 'own fact', context: 'chat', category: 'social', scope: 'shared', importance: 0.5,
    tags: ['a'], source: 'manual', timestamp: '2026-01-01T00:00:00Z', untrusted: false
  })
  assert.equal(memories[1].untrusted, true)
  assert.equal(memories[1].scope, 'shared')
  assert.equal(memories[2].text, 'market fact')
  assert.equal(memories[2].scope, 'space:work')
  assert.equal(memories[2].untrusted, true)
  assert.ok(memories.every(m => !('embedding' in m)))
})

test('the datasets capability is only present when declared', () => {
  const core = { dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-datasets-')), express, datasets: { chats: fakeChats(), memory: fakeMemory() } }
  const without = buildPluginContext({ manifest: {}, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(without.services.datasets, undefined)
  const withIt = buildPluginContext({ manifest: { capabilities: ['datasets'] }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(typeof withIt.services.datasets.listChats, 'function')
  assert.equal(typeof withIt.services.datasets.listMemories, 'function')
})

test('secretKinds names what the scrubber would redact', () => {
  assert.deepEqual(secretKinds('nothing here'), [])
  assert.deepEqual(secretKinds(`key ${['sk', alnum(40)].join('-')}`), ['api-key'])
  assert.deepEqual(secretKinds(`seed ${bip39.wordlists.english.slice(200, 212).join(' ')}`), ['mnemonic'])
  const value = `reg-${alnum(20)}`
  registerSecret(value)
  assert.deepEqual(secretKinds(`the value ${value} leaked`), ['secret'])
  // repeated calls give the same answer (no global regex state leaks between calls)
  const key = ['sk', alnum(40)].join('-')
  assert.deepEqual(secretKinds(key), secretKinds(key))
  assert.deepEqual(secretKinds(''), [])
  assert.deepEqual(secretKinds(null), [])
})

test('ctx.lib carries scrubSecrets and secretKinds for every plugin', () => {
  const core = { dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-datasets-')), express }
  const { lib } = buildPluginContext({ manifest: {}, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  const key = ['sk', alnum(40)].join('-')
  assert.equal(lib.scrubSecrets(`k ${key}`), 'k [redacted:api-key]')
  assert.deepEqual(lib.secretKinds(`k ${key}`), ['api-key'])
})
