// client/src/lib/firstSteps.js: the Dashboard's "Getting started" checklist.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/firstSteps.js')

const ok = (data) => ({ data, error: null })
const failed = (message) => ({ data: undefined, error: new Error(message) })
const states = (steps) => Object.fromEntries(steps.map(s => [s.id, s.state]))

const READY = { assignments: { chat: { preset: 'local' } }, presets: { local: { readiness: { ready: true } } } }

test('every step is checking until its route answers', async () => {
  const { buildFirstSteps, firstStepsProgress } = await load()
  const steps = buildFirstSteps({})
  assert.deepEqual(steps.map(s => s.id), ['neo4j', 'chat-model', 'embeddings', 'first-chat', 'first-memory'])
  assert.ok(steps.every(s => s.state === 'checking' && s.link === null))
  assert.deepEqual(firstStepsProgress(steps), { done: 0, total: 5, checking: true })
})

test('a fresh install lists what to do, each step with its link', async () => {
  const { buildFirstSteps, firstStepsProgress } = await load()
  const steps = buildFirstSteps({
    neo4j: ok({ neo4j: { connected: false } }),
    presets: ok({ presets: {}, assignments: {} }),
    embedding: ok({ api: { connected: false } }),
    chats: ok({ chats: [] }),
    memories: failed('Neo4j is not connected: counting memories needs the graph database')
  })
  assert.ok(steps.every(s => s.state === 'todo'))
  const byId = Object.fromEntries(steps.map(s => [s.id, s]))
  assert.match(byId.neo4j.detail, /docker compose up -d/)
  assert.deepEqual(byId['chat-model'].link, { to: '/settings/ai?view=setup', label: 'Open AI settings' })
  assert.equal(byId['chat-model'].detail, 'No AI preset is assigned to chat.')
  assert.match(byId.embeddings.detail, /Ollama is not running/)
  assert.deepEqual(byId['first-chat'].link, { to: '/chat', label: 'Open Chat' })
  assert.equal(byId['first-memory'].link, null, 'points back at the first step instead of a page that cannot load')
  assert.deepEqual(firstStepsProgress(steps), { done: 0, total: 5, checking: false })
})

test('steps are done only on evidence', async () => {
  const { buildFirstSteps, firstStepsProgress } = await load()
  const steps = buildFirstSteps({
    neo4j: ok({ neo4j: { connected: true } }),
    presets: ok(READY),
    embedding: ok({ api: { connected: true, hasEmbeddingModel: true } }),
    chats: ok({ chats: [{ id: 'a', messageCount: 0 }, { id: 'b', messageCount: 2 }] }),
    memories: ok({ total: 1 })
  })
  assert.ok(steps.every(s => s.state === 'done' && s.link === null))
  assert.match(steps[4].detail, /1 memory\b/)
  assert.deepEqual(firstStepsProgress(steps), { done: 5, total: 5, checking: false })

  const partial = buildFirstSteps({
    neo4j: ok({ neo4j: { connected: true } }),
    presets: ok({ assignments: { chat: { preset: 'local' } }, presets: { local: { readiness: { ready: false, reason: 'Ollama is not running', fix: { kind: 'startRuntime', runtime: 'ollama' } } } } }),
    embedding: ok({ api: { connected: true, hasEmbeddingModel: false } }),
    chats: ok({ chats: [{ id: 'a', messageCount: 0 }] }),
    memories: ok({ total: 0 })
  })
  assert.deepEqual(states(partial), { neo4j: 'done', 'chat-model': 'todo', embeddings: 'todo', 'first-chat': 'todo', 'first-memory': 'todo' })
  assert.equal(partial[1].detail, 'Ollama is not running')
  assert.equal(partial[1].link.label, 'Start ollama')
  assert.match(partial[2].detail, /without an embedding model/)
  assert.deepEqual(partial[4].link, { to: '/memories', label: 'Open Memories' })
})

test('a route that fails leaves its step to do, with the reason', async () => {
  const { buildFirstSteps } = await load()
  const steps = buildFirstSteps({ neo4j: failed('boom'), presets: failed('boom'), embedding: failed('boom'), chats: failed('boom'), memories: ok({ total: 3 }) })
  assert.deepEqual(states(steps), { neo4j: 'todo', 'chat-model': 'todo', embeddings: 'todo', 'first-chat': 'todo', 'first-memory': 'done' })
  assert.equal(steps[0].detail, 'Could not check Neo4j: boom')
  assert.equal(steps[1].link.to, '/settings/ai?view=setup')
})

test('chatAiView follows the chat assignment', async () => {
  const { chatAiView } = await load()
  assert.equal(chatAiView(READY).status, 'ready')
  assert.deepEqual(chatAiView({ assignments: {}, presets: {} }), { status: 'blocked', reason: 'No AI preset is assigned to chat.', fix: { kind: 'openSettings' } })
  assert.equal(chatAiView({ assignments: { chat: { preset: 'gone' } }, presets: {} }).reason, 'Preset "gone" is not ready.')
})
