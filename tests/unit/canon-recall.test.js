// Canons in recall (ADR 0028): the canon scope, a record the canon no longer lists leaving recall, and the owner's
// local layer winning over a canon's.
const test = require('node:test')
const assert = require('node:assert/strict')

const { isScope, parseScope, activeScopes, isCanonScope } = require('../../server/services/memory-scope')
const { isWithdrawnImport, notWithdrawnImport } = require('../../server/services/memory-record-state')
const { retrieveRelevantMemories, preferLocalLayer } = require('../../server/services/memory-query-service')

const CANON = 'bafkreiffpnjpyhcrcmjkszxyjnbd63lvm4hictvujyzfkwx6lkikyrktdy'
const SCOPE = `canon:${CANON}`

test('a canon scope is a genesis CID; anything else is refused', () => {
  assert.equal(isScope(SCOPE), true)
  assert.equal(isCanonScope(SCOPE), true)
  assert.equal(parseScope(SCOPE), SCOPE)
  assert.deepEqual(activeScopes([SCOPE]), ['shared', SCOPE])
  for (const bad of ['canon:', 'canon:abc', `canon:${CANON}x`, 'canon:QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG']) {
    assert.equal(isScope(bad), false, bad)
  }
  assert.throws(() => parseScope('canon:abc'), /"canon:<cid>"/)
})

test('a canon memory its canon no longer lists is out of recall until it is adopted into another scope', () => {
  const base = { source: 'record', scope: SCOPE }
  assert.equal(isWithdrawnImport(base), false)
  assert.equal(isWithdrawnImport({ ...base, canonRemovedAt: '2026-12-13T00:00:00.000Z' }), true)
  // Moved to shared by the owner: the mark no longer applies
  assert.equal(isWithdrawnImport({ ...base, scope: 'shared', canonRemovedAt: '2026-12-13T00:00:00.000Z' }), false)
  // Only an imported memory carries the mark's meaning
  assert.equal(isWithdrawnImport({ source: 'manual', scope: SCOPE, canonRemovedAt: 'x' }), false)
  const predicate = notWithdrawnImport('m')
  assert.match(predicate, /m\.canonRemovedAt IS NOT NULL AND coalesce\(m\.scope, ''\) STARTS WITH 'canon:'/)
  assert.match(predicate, /m\.recordWithdrawnAt IS NOT NULL AND m\.recordKeptAt IS NULL/)
})

test('the local layer wins: a canon memory saying what a local one says is left out', () => {
  const kept = preferLocalLayer([
    { id: 'c1', content: 'The  Loom holds.', scope: SCOPE },
    { id: 'l1', content: 'the loom holds.', scope: 'shared' },
    { id: 'c2', content: 'Another thread', scope: SCOPE },
    { id: 'c3', content: 'another   thread', scope: 'canon:bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e' }
  ])
  assert.deepEqual(kept.map((m) => m.id), ['l1', 'c2'])
})

test('chat retrieval drops the duplicate canon memory and ranks local first at equal relevance', async () => {
  const mem = (id, content, scope, extra = {}) => ({ properties: { id, content, category: 'void', importance: 0.5, scope, source: scope === 'shared' ? 'manual' : 'record', ...extra } })
  const prov = { sources: ['vector'], vectorRank: 1, vectorScore: 0.9, textRank: null, textScore: null, fusedScore: 1 / 61 }
  const search = {
    search: async () => ({
      results: [
        { memory: mem('canon-dup', 'Same words', SCOPE), provenance: prov },
        { memory: mem('canon-only', 'Commons thought', SCOPE), provenance: prov },
        { memory: mem('local', 'same words', 'shared'), provenance: prov },
        { memory: mem('local-2', 'Local thought', 'shared'), provenance: prov },
        { memory: mem('gone', 'Removed from the canon', SCOPE, { canonRemovedAt: '2026-12-13T00:00:00.000Z' }), provenance: prov }
      ],
      mode: 'hybrid',
      notes: [],
      k: 60
    })
  }
  const db = { isAvailable: async () => true, read: async () => [] }
  const out = await retrieveRelevantMemories({ message: 'x', limit: 10, scopes: [SCOPE] }, { db, search })
  assert.deepEqual(out.memories.map((m) => m.id), ['local', 'local-2', 'canon-only'])
})
