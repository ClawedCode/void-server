// Temporal reasoning: topic and entity timelines in the order memories were recorded, and recall that marks and
// ranks down a superseded memory instead of hiding it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMemoryTimeline } = require('../../server/services/memory-timeline')
const { retrieveRelevantMemories, formatMemoriesForPrompt } = require('../../server/services/memory-query-service')
const { createMemoryTools } = require('../../server/services/mcp/memory-tools')

const node = (id, timestamp, extra = {}) => ({ properties: { id, content: `memory ${id}`, category: 'void', importance: 0.5, timestamp, ...extra } })
const hit = (n, sources, fusedScore) => ({ memory: n, provenance: { sources, fusedScore } })

const links = (state = {}) => ({ stateOf: async (ids) => new Map(ids.filter(id => state[id]).map(id => [id, state[id]])) })

test('a topic timeline keeps what an index found, above the floor, oldest first', async () => {
  const search = {
    search: async (q, opts) => {
      assert.equal(opts.withdrawn, true, 'the owner\'s view shows withdrawn imports')
      return {
        mode: 'hybrid',
        results: [
          hit(node('new', '2026-05-01T00:00:00.000Z'), ['vector', 'fulltext'], 0.03),
          hit(node('old', '2024-02-01T00:00:00.000Z'), ['vector'], 0.016),
          hit(node('linked', '2023-01-01T00:00:00.000Z'), ['graph'], 0.02),
          hit(node('weak', '2022-01-01T00:00:00.000Z'), ['fulltext'], 0.005)
        ]
      }
    }
  }
  const timeline = createMemoryTimeline({ search, links: links({ old: { supersededBy: [{ id: 'new', timestamp: '2026-05-01T00:00:00Z' }], supersedes: [], contradicts: [] } }) })
  const out = await timeline.topic('when did I switch to coffee?')
  assert.deepEqual(out.memories.map(m => m.id), ['old', 'new'], 'graph-only and weak matches are left out')
  assert.deepEqual(out.first, { id: 'old', timestamp: '2024-02-01T00:00:00.000Z' })
  assert.deepEqual(out.latest, { id: 'new', timestamp: '2026-05-01T00:00:00.000Z' })
  assert.deepEqual(out.current, ['new'])
  assert.equal(out.memories[0].supersededBy[0].id, 'new')
  assert.equal(out.memories[0].embedding, undefined)
})

test('an entity timeline lists linked memories oldest first and revoked links apart', async () => {
  const entities = {
    timeline: async () => ({
      entity: { id: 'ent_0123456789ab', name: 'Ada' },
      rows: [
        { m: node('b', '2026-01-01T00:00:00.000Z').properties, by: 'match', linkedAt: 'x' },
        { m: node('a', '2025-01-01T00:00:00.000Z').properties, by: 'model', linkedAt: 'y' },
        { m: node('c', '2024-01-01T00:00:00.000Z').properties, by: 'match', linkedAt: 'z', revokedAt: '2026-02-01T00:00:00Z' }
      ]
    })
  }
  const out = await createMemoryTimeline({ search: null, links: links(), entities }).entity('ent_0123456789ab')
  assert.deepEqual(out.memories.map(m => [m.id, m.link.by]), [['a', 'model'], ['b', 'match']])
  assert.deepEqual(out.revoked.map(m => m.id), ['c'])
  assert.equal(out.count, 2)
})

// ---------- recall ----------

const recallDb = (supersededBy, reads = []) => ({
  isAvailable: async () => true,
  read: async (cypher, params) => {
    if (!cypher.includes(':SUPERSEDES]')) return []
    reads.push({ cypher, params })
    return supersededBy
  }
})

test('recall keeps a superseded memory, ranked lower and marked in the prompt', async () => {
  const search = {
    search: async () => ({
      results: [
        { memory: node('old', '2025-01-01T00:00:00.000Z', { importance: 1 }), provenance: { sources: ['vector'], fusedScore: 2 / 61 } },
        { memory: node('new', '2026-01-01T00:00:00.000Z', { importance: 1 }), provenance: { sources: ['vector'], fusedScore: 1 / 62 } }
      ],
      mode: 'hybrid', notes: [], k: 60
    })
  }
  const reads = []
  const db = recallDb([{ id: 'old', by: [{ id: 'new', timestamp: '2026-01-01T00:00:00Z' }] }], reads)
  const { memories } = await retrieveRelevantMemories({ message: 'coffee or tea?', limit: 5, scopes: ['space:work'] }, { db, search, now: Date.parse('2026-02-01') })
  // Only newer memories the caller could recall count: in the active scopes, not withdrawn imports
  assert.deepEqual(reads[0].params.scopes, ['shared', 'space:work'])
  assert.match(reads[0].cypher, /coalesce\(n\.scope, 'shared'\) IN \$scopes/)
  assert.match(reads[0].cypher, /n\.recordWithdrawnAt IS NOT NULL/)
  assert.deepEqual(memories.map(m => m.id), ['new', 'old'], 'the superseded memory drops below the newer one')
  assert.equal(memories[1].scoring.superseded, 0.5)
  const prompt = formatMemoriesForPrompt(memories)
  assert.match(prompt, /memory old \[2025-01-01\] \(superseded on 2026-01-01 by newer understanding\)/)
  assert.doesNotMatch(prompt, /memory new [^\n]*superseded/)
})

test('recall goes on unmarked when the supersession lookup fails', async (t) => {
  t.mock.method(console, 'log', () => {})
  const search = { search: async () => ({ results: [{ memory: node('a', '2025-01-01T00:00:00.000Z'), provenance: { sources: ['vector'], fusedScore: 0.03 } }], mode: 'hybrid', notes: [], k: 60 }) }
  const db = { isAvailable: async () => true, read: async (cypher) => { if (cypher.includes(':SUPERSEDES]')) throw new Error('boom'); return [] } }
  const { memories } = await retrieveRelevantMemories({ message: 'x', limit: 5 }, { db, search })
  assert.deepEqual(memories.map(m => m.id), ['a'])
})

// ---------- MCP ----------

test('memory_timeline answers when something was learned, within the active scopes', async () => {
  const calls = []
  const memory = {
    timeline: async (query, limit, scopes) => {
      calls.push([query, limit, scopes])
      return {
        first: { id: 'old', timestamp: '2025-01-01T00:00:00Z' },
        latest: { id: 'hidden', timestamp: '2026-06-01T00:00:00Z' },
        current: ['new', 'hidden'],
        memories: [
          { id: 'old', content: { text: 'tea' }, timestamp: '2025-01-01T00:00:00Z', source: 'manual', supersededBy: [{ id: 'new' }] },
          { id: 'new', content: { text: 'coffee' }, timestamp: '2026-01-01T00:00:00Z', source: 'manual', supersededBy: [] },
          { id: 'hidden', content: { text: 'x' }, timestamp: '2026-06-01T00:00:00Z', scope: 'space:home', supersededBy: [] }
        ]
      }
    }
  }
  const tool = createMemoryTools({ memory }).find(t => t.name === 'memory_timeline')
  const out = await tool.handler({ query: 'coffee' })
  assert.deepEqual(calls, [['coffee', 10, ['shared']]])
  assert.deepEqual(out.memories.map(m => m.id), ['old', 'new'], 'a memory outside the scopes never comes back')
  assert.deepEqual(out.memories[0].supersededBy, ['new'])
  assert.deepEqual(out.first, { id: 'old', timestamp: '2025-01-01T00:00:00Z' })
  assert.equal(out.latest, null, 'a point outside the scopes is not named')
  assert.deepEqual(out.current, ['new'])
  await assert.rejects(tool.handler({ query: '' }), /query/)
})
