// Neo4j JSON export/restore: every label and relationship type round-trips, failed reads reject,
// and exports from earlier versions still restore.
const test = require('node:test')
const assert = require('node:assert/strict')
const { exportGraph, restoreGraph, normalizeProperties, countSections, SECTION_KEYS } = require('../../server/services/neo4j-export')
const { fakeNeo4j } = require('./helpers/fake-neo4j')

const GRAPH = {
  nodes: {
    User: [{ handle: 'alice' }, { handle: 'void' }],
    Memory: [{ id: 'm1', content: 'one' }, { id: 'm2', content: 'two' }],
    Conversation: [{ id: 'c1' }],
    FederationPeer: [{ serverId: 'p1', trustLevel: 'trusted' }, { serverId: 'p2' }],
    Contributor: [{ serverId: 'p1', reputation: 3 }],
    Voter: [{ serverId: 'p2' }],
    MemorySyncState: [{ peerId: 'p1', lastSync: '2026-12-01T00:00:00.000Z' }],
    Entity: [{ id: 'ent_0123456789ab', name: 'Ada', kind: 'person', aliases: [], keys: ['ada'] }]
  },
  rels: {
    INTERACTED_WITH: [['alice', 'void', { count: 2 }]],
    'MENTIONS>User': [['m1', 'alice', {}]],
    'MENTIONS>Entity': [['m2', 'ent_0123456789ab', { by: 'match' }]],
    SUPERSEDES: [['m2', 'm1', { by: 'owner', note: 'changed my mind' }]],
    CONTRADICTS: [['m1', 'm2', { by: 'model', revokedAt: '2026-12-02T00:00:00.000Z' }]],
    RELATES_TO: [['m1', 'm2', { strength: 1 }]],
    CITES: [['m2', 'm1', {}]],
    TRUSTS: [['p1', 'p2', {}]],
    SHARED: [['p1', 'm1', { sharedBy: 'p1' }]],
    VOTED: [['p2', 'm1', { value: 1 }]]
  }
}

// An export written by 0.x (metadata version 1.1): only the original six sections.
const LEGACY_EXPORT = {
  metadata: { exportedAt: '2026-01-01T00:00:00.000Z', version: '1.1' },
  users: [{ handle: 'alice' }],
  memories: [{ id: 'm1', content: 'one' }, { id: 'm2', content: 'two' }],
  interactions: [{ from: 'alice', to: 'void', count: 1 }],
  conversations: [{ id: 'c1' }],
  mentions: [{ memoryId: 'm1', userHandle: 'alice' }],
  relations: [{ fromId: 'm1', toId: 'm2', strength: 0.5 }]
}

test('exportGraph exports every node label and relationship type', async () => {
  const data = await exportGraph(fakeNeo4j(GRAPH))
  assert.equal(data.metadata.version, '1.3')
  assert.deepEqual(data.federationPeers, GRAPH.nodes.FederationPeer)
  assert.deepEqual(data.contributors, GRAPH.nodes.Contributor)
  assert.deepEqual(data.voters, GRAPH.nodes.Voter)
  assert.deepEqual(data.memorySyncStates, GRAPH.nodes.MemorySyncState)
  assert.deepEqual(data.trusts, [{ fromServerId: 'p1', toServerId: 'p2' }])
  assert.deepEqual(data.shares, [{ sharedBy: 'p1', serverId: 'p1', memoryId: 'm1' }])
  assert.deepEqual(data.votes, [{ value: 1, voterId: 'p2', memoryId: 'm1' }])
  assert.deepEqual(data.citations, [{ fromId: 'm2', toId: 'm1' }])
  assert.deepEqual(data.entities, GRAPH.nodes.Entity)
  assert.deepEqual(data.entityMentions, [{ by: 'match', memoryId: 'm2', entityId: 'ent_0123456789ab' }])
  assert.deepEqual(data.supersessions, [{ by: 'owner', note: 'changed my mind', fromId: 'm2', toId: 'm1' }])
  // a revoked link is history too: it is exported with its mark
  assert.deepEqual(data.contradictions, [{ by: 'model', revokedAt: '2026-12-02T00:00:00.000Z', fromId: 'm1', toId: 'm2' }])
  // the original sections keep their field names, so older versions can still read new exports
  assert.deepEqual(data.interactions, [{ count: 2, from: 'alice', to: 'void' }])
  assert.deepEqual(data.mentions, [{ memoryId: 'm1', userHandle: 'alice' }])
  assert.deepEqual(data.relations, [{ strength: 1, fromId: 'm1', toId: 'm2' }])
  assert.deepEqual(countSections(data), {
    users: 2, memories: 2, conversations: 1, federationPeers: 2, contributors: 1, voters: 1, memorySyncStates: 1, entities: 1,
    interactions: 1, mentions: 1, relations: 1, citations: 1, trusts: 1, shares: 1, votes: 1,
    entityMentions: 1, supersessions: 1, contradictions: 1
  })
})

test('exportGraph rejects when any query fails instead of exporting an empty section', async () => {
  for (const failRead of ['n:Memory', 'r:TRUSTS', 'n:MemorySyncState']) {
    await assert.rejects(exportGraph(fakeNeo4j({ ...GRAPH, failRead })), /read failed/, failRead)
  }
})

test('an export restores every label and relationship, nodes before relationships', async () => {
  const data = await exportGraph(fakeNeo4j(GRAPH))
  const target = fakeNeo4j()
  const { stats, errors } = await restoreGraph(target, data)
  assert.deepEqual(errors, [])
  assert.deepEqual(stats, countSections(data))

  const firstRel = target.writes.findIndex(w => w.cypher.includes('-[r:'))
  assert.ok(target.writes.slice(0, firstRel).every(w => w.cypher.startsWith('MERGE (n:')))
  const peer = target.writes.find(w => w.cypher.includes('n:FederationPeer {serverId: $id}') && w.params.id === 'p1')
  assert.deepEqual(peer.params.props, { serverId: 'p1', trustLevel: 'trusted' })
  const vote = target.writes.find(w => w.cypher.includes('[r:VOTED]'))
  assert.match(vote.cypher, /MATCH \(a:Voter \{serverId: \$from\}\)/)
  assert.deepEqual(vote.params, { from: 'p2', to: 'm1', props: { value: 1 } })
})

test('an export from an earlier version restores its sections and skips the rest', async () => {
  const target = fakeNeo4j()
  const { stats, errors } = await restoreGraph(target, LEGACY_EXPORT)
  assert.deepEqual(errors, [])
  for (const key of SECTION_KEYS) {
    assert.equal(stats[key], LEGACY_EXPORT[key]?.length || 0, key)
  }
  const interaction = target.writes.find(w => w.cypher.includes('[r:INTERACTED_WITH]'))
  assert.deepEqual(interaction.params, { from: 'alice', to: 'void', props: { count: 1 } })
  const relation = target.writes.find(w => w.cypher.includes('[r:RELATES_TO]'))
  assert.deepEqual(relation.params, { from: 'm1', to: 'm2', props: { strength: 0.5 } })
})

test('a failed row is reported and the restore goes on', async () => {
  const { stats, errors } = await restoreGraph(fakeNeo4j({ failWrite: 'n:User' }), LEGACY_EXPORT)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^User alice: write failed/)
  assert.equal(stats.users, 0)
  assert.equal(stats.memories, 2)
})

test('a relationship whose ends are missing is not counted as restored', async () => {
  const target = fakeNeo4j()
  target.write = async () => []
  const { stats, errors } = await restoreGraph(target, { mentions: [{ memoryId: 'gone', userHandle: 'nobody' }] })
  assert.deepEqual(errors, [])
  assert.equal(stats.mentions, 0)
})

test('normalizeProperties turns Neo4j integers and temporals into JSON values', () => {
  const int = (n) => ({ low: n, high: 0 })
  assert.deepEqual(normalizeProperties({
    count: int(5),
    big: 7n,
    at: { year: int(2026), month: int(12), day: int(1), hour: int(2), minute: int(3), second: int(4), nanosecond: int(0), timeZoneOffsetSeconds: int(0) },
    list: [int(1), 'x'],
    text: 'plain'
  }), { count: 5, big: 7, at: '2026-12-01T02:03:04.000Z', list: [1, 'x'], text: 'plain' })
})

test('a restored embedding comes back with its model, and one from before models were recorded clears the model', async () => {
  const target = fakeNeo4j()
  await restoreGraph(target, {
    memories: [
      { id: 'm1', content: 'one', embedding: [0.1, 0.2], embeddingModel: 'mxbai-embed-large' },
      { id: 'm2', content: 'two', embedding: [0.3, 0.4] },
      { id: 'm3', content: 'three' }
    ]
  })
  const props = (id) => target.writes.find(w => w.cypher.includes('n:Memory') && w.params.id === id).params.props
  assert.equal(props('m1').embeddingModel, 'mxbai-embed-large')
  assert.ok('embeddingModel' in props('m2') && props('m2').embeddingModel === null, 'SET += null removes a newer model name')
  assert.equal('embeddingModel' in props('m3'), false, 'no embedding in the row: the node keeps its own vector and model')
})
