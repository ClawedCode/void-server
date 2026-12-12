// Contributor reputation follows votes, citations and attributions: each re-scores the memory and
// updates the reputation (and tier) of every contributor that shared it. Neo4j counts arrive as driver
// Integers, which the scoring must convert. The shared Neo4j service is patched; nothing connects.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
const test = require('node:test')
const assert = require('node:assert/strict')
const neo4jDriver = require('neo4j-driver')

const { getNeo4jService } = require('../../server/services/neo4j-service')
const { MemoryMarketplaceService } = require('../../server/services/federation/memory-marketplace-service')

const int = neo4jDriver.int

// Answers the marketplace's queries from a tiny graph: memory m1, shared by contributors a and b.
const patchNeo4j = (t) => {
  const db = getNeo4jService()
  const saved = { isAvailable: db.isAvailable, read: db.read, write: db.write }
  const writes = []
  const memory = { views: int(10), interactions: int(2), citations: int(1), upvotes: int(3), downvotes: int(1) }
  Object.assign(db, {
    isAvailable: async () => true,
    read: async (cypher, params) => {
      if (cypher.includes('v.value as vote')) return []
      if (cypher.includes('as views')) return [{ ...memory, createdAt: null }]
      if (cypher.includes('RETURN DISTINCT c.serverId')) return params.memoryId === 'm1' ? [{ serverId: 'a' }, { serverId: 'b' }] : []
      if (cypher.includes('as memoryCount')) {
        return [{ memoryCount: int(2), totalQuality: 4.5, totalCitations: int(3), totalUpvotes: int(4), totalDownvotes: int(1) }]
      }
      if (cypher.includes('MATCH (c:Contributor {serverId: $serverId})')) return [{ c: { properties: { serverId: params.serverId } }, sharedCount: int(2), totalCitations: int(3) }]
      throw new Error(`unexpected read: ${cypher}`)
    },
    write: async (cypher, params) => {
      writes.push({ cypher, params })
      return []
    }
  })
  t.after(() => Object.assign(db, saved))
  return writes
}

const reputationWrites = (writes) => writes
  .filter(w => w.cypher.includes('c.reputation = $reputation'))
  .map(w => ({ serverId: w.params.serverId, reputation: w.params.reputation, memoryCount: w.params.memoryCount }))

// 4.5 quality + 3 citations * 5 + 4 upvotes * 2 - 1 downvote * 3 + 2 memories
const EXPECTED = 4.5 + 15 + 8 - 3 + 2

test('updateContributorReputation scores from Neo4j Integers and stores plain numbers', async (t) => {
  const writes = patchNeo4j(t)
  const reputation = await new MemoryMarketplaceService().updateContributorReputation('a')
  assert.equal(reputation, EXPECTED)
  assert.deepEqual(reputationWrites(writes), [{ serverId: 'a', reputation: EXPECTED, memoryCount: 2 }])
})

test('a vote re-scores the memory and updates every contributor that shared it', async (t) => {
  const writes = patchNeo4j(t)
  const result = await new MemoryMarketplaceService().vote('m1', 'peer', 1)
  assert.deepEqual(result, { success: true, previousVote: 0, newVote: 1 })
  const quality = writes.find(w => w.cypher.includes('m.qualityScore = $score'))
  // 10 views * 0.1 + 2 interactions * 0.5 + 1 citation * 2 + 3 upvotes - 1 downvote * 1.5
  assert.equal(quality.params.score, 1 + 1 + 2 + 3 - 1.5)
  assert.deepEqual(reputationWrites(writes).map(w => w.serverId), ['a', 'b'])
})

test('a citation updates the reputation of the cited memory\'s contributors', async (t) => {
  const writes = patchNeo4j(t)
  await new MemoryMarketplaceService().recordCitation('m9', 'm1')
  assert.ok(writes[0].cypher.includes('MERGE (citing)-[c:CITES]->(cited)'))
  assert.deepEqual(reputationWrites(writes).map(w => w.serverId), ['a', 'b'])
})

test('an attribution updates reputation once the SHARED link exists', async (t) => {
  const writes = patchNeo4j(t)
  await new MemoryMarketplaceService().recordAttribution('m1', 'a')
  const shared = writes.findIndex(w => w.cypher.includes('MERGE (c)-[s:SHARED]->(m)'))
  const firstReputation = writes.findIndex(w => w.cypher.includes('c.reputation = $reputation'))
  assert.ok(shared >= 0 && firstReputation > shared, 'reputation after the SHARED link')
  assert.equal(reputationWrites(writes).length, 2)
})

test('a memory nobody shared changes no reputation', async (t) => {
  const writes = patchNeo4j(t)
  assert.deepEqual(await new MemoryMarketplaceService().refreshReputationFor('local-only'), {})
  assert.equal(reputationWrites(writes).length, 0)
})

test('contributor profiles report plain-number counts and the tier', async (t) => {
  patchNeo4j(t)
  const svc = new MemoryMarketplaceService()
  const profile = await svc.getContributor('a')
  assert.equal(profile.sharedCount, 2)
  assert.equal(profile.totalCitations, 3)
  assert.equal(profile.tier, 'NEWCOMER')
  assert.equal(svc.getReputationTier(EXPECTED * 4), 'CONTRIBUTOR')
})
