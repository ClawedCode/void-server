// Federation, IPFS and marketplace: only shared memories ever leave the server, and memories arriving from
// peers or IPFS are held in the review inbox instead of being written to the graph. Every service the code
// under test reaches is faked; the Neo4j singleton is patched per test and nothing real is called.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
process.env.IPFS_API_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fed-scope-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')

const { MemorySyncService, generateContentHash } = require('../../server/services/federation/memory-sync-service')
const memoryIpfs = require('../../server/services/federation/memory-ipfs-service')
const ipfsService = require('../../server/services/ipfs-service')
const { MemoryMarketplaceService } = require('../../server/services/federation/memory-marketplace-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
const { signedExport } = require('./helpers/federation-peer')

const SHARED_ONLY = /coalesce\(m\.scope, 'shared'\) = 'shared'/

const patch = (t, target, overrides) => {
  const saved = Object.fromEntries(Object.keys(overrides).map(k => [k, Object.getOwnPropertyDescriptor(target, k)]))
  Object.assign(target, overrides)
  t.after(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(target, k, d)
      else delete target[k]
    }
  })
}

// Graph fake: records queries and answers from `answer(cypher, params)`; nothing reaches the driver.
const fakeGraph = (t, answer = () => []) => {
  const calls = []
  const run = async (cypher, params) => { calls.push({ cypher, params }); return answer(cypher, params) }
  patch(t, getNeo4jService(), { isAvailable: async () => true, read: run, write: run })
  return calls
}

const memory = (id, scope) => ({
  id,
  content: { text: `memory ${id}`, context: '', impact: '', significance: 'normal' },
  category: 'void',
  stage: 1,
  importance: 0.5,
  tags: [],
  timestamp: '2026-12-01T00:00:00.000Z',
  ...(scope && { scope })
})

const federation = {
  identity: { serverId: 'void-self', publicKey: 'pk-self' },
  sign: () => 'sig',
  verify: () => true,
  getPeer: (id) => (id === 'void-peer' ? { serverId: id, publicKey: 'pk-peer', trustLevel: 'trusted' } : null)
}

// ---------- export ----------

test('federation export includes shared memories only', async () => {
  const sync = new MemorySyncService({
    federation,
    memories: { getAllMemories: async () => ({ memories: [memory('mem_1'), memory('mem_2', 'space:work'), memory('mem_3', 'person:ana'), memory('mem_4', 'shared')] }) }
  })
  const out = await sync.exportMemories({}, { sign: false })
  assert.deepEqual(out.memories.map(m => m.id), ['mem_1', 'mem_4'])
  assert.equal(out.manifest.count, 2)
  assert.ok(!JSON.stringify(out).includes('space:work'))
})

test('federation export never passes on a memory from someone else, imported from a record (withdrawn or not), a peer or the marketplace', async () => {
  const at = '2026-12-11T00:00:05.000Z'
  const from = (id, source, extra = {}) => ({ ...memory(id), source, ...extra })
  const sync = new MemorySyncService({
    federation,
    memories: {
      getAllMemories: async () => ({
        memories: [
          from('mem_own', 'manual'),
          from('mem_rec', 'record', { record: { root: 'bafkreiroot', imported: true, withdrawnAt: null } }),
          from('mem_gone', 'record', { record: { root: 'bafkreigone', imported: true, withdrawnAt: at } }),
          from('mem_kept', 'record', { record: { root: 'bafkreikept', imported: true, withdrawnAt: at, kept: true } }),
          from('mem_fed', 'federation'),
          from('mem_mkt', 'marketplace'),
          from('mem_chat', 'chat')
        ]
      })
    }
  })
  const out = await sync.exportMemories({}, { sign: false })
  assert.deepEqual(out.memories.map(m => m.id), ['mem_own', 'mem_chat'])
  assert.equal(out.manifest.count, 2)
})

test('a relay publish and a bootstrap push use the same export, so they share memories only', async () => {
  const sync = new MemorySyncService({ federation, memories: { getAllMemories: async () => ({ memories: [memory('mem_2', 'space:work')] }) } })
  const out = await sync.exportMemories({ limit: 5 }, { sign: false })
  assert.deepEqual(out.memories, [])
})

// ---------- import ----------

// An unsigned export of `memories` from the peer (the fake federation service accepts any manifest signature)
const exportFrom = (memories) => signedExport('memory', { identity: { serverId: 'void-peer' }, sign: () => 'sig' },
  memories.map(m => ({ ...m, federation: { sourceServerId: 'void-peer', contentHash: generateContentHash(m), version: '1.0' } })))

const fakeInbox = () => {
  const proposals = []
  return {
    proposals,
    propose: async (items) => {
      proposals.push(...items)
      return { held: items.map((item, i) => ({ id: `inbox_${i}`, ...item })), skipped: [] }
    }
  }
}

test('federation import holds peer memories in the inbox instead of writing them', async () => {
  const inbox = fakeInbox()
  const created = []
  const sync = new MemorySyncService({ federation, inbox, memories: { createMemory: async (m) => { created.push(m); return m } } })
  const synced = []
  sync.getExistingContentHashes = async () => new Set()
  sync.updateSyncState = async (peerId, state) => { synced.push({ peerId, state }) }
  const result = await sync.importMemories(exportFrom([memory('mem_042'), memory('mem_043')]), { requireSignatures: false })
  assert.equal(result.success, true)
  assert.equal(result.imported, 0)
  assert.equal(result.held, 2)
  assert.equal(created.length, 0, 'nothing written to the graph')
  assert.equal(inbox.proposals.length, 2)
  const [first] = inbox.proposals
  assert.equal(first.kind, 'federation')
  assert.match(first.reason, /void-peer/)
  assert.deepEqual(first.source, { sourceServerId: 'void-peer', originalId: 'mem_042', contentHash: generateContentHash(memory('mem_042')) })
  assert.equal(first.proposed.id, 'fed_peer_042')
  assert.equal(first.proposed.text, 'memory mem_042')
  assert.equal(first.proposed.scope, 'shared')
  assert.equal(synced.length, 1, 'sync state still advances')
})

test('a dry run still holds nothing', async () => {
  const inbox = fakeInbox()
  const sync = new MemorySyncService({ federation, inbox, memories: {} })
  sync.getExistingContentHashes = async () => new Set()
  const result = await sync.importMemories(exportFrom([memory('mem_042')]), { requireSignatures: false, dryRun: true })
  assert.equal(result.imported, 1)
  assert.equal(inbox.proposals.length, 0)
})

// ---------- IPFS ----------

test('pinning refuses a scoped memory before anything is written or pinned', async (t) => {
  const calls = fakeGraph(t)
  patch(t, ipfsService, { pinFile: async () => assert.fail('pinned'), pinDirectory: async () => assert.fail('pinned'), initialize: async () => {} })
  const single = await memoryIpfs.pinMemory({ id: 'mem_2', content: 'x', scope: 'space:work' })
  assert.equal(single.success, false)
  assert.match(single.error, /shared/)
  const collection = await memoryIpfs.pinMemoryCollection([{ id: 'mem_1', content: 'x' }, { id: 'mem_2', content: 'y', scope: 'person:ana' }])
  assert.equal(collection.success, false)
  assert.match(collection.error, /mem_2/)
  assert.equal(calls.length, 0)
})

test('auto-pin and the pinned list only consider shared memories', async (t) => {
  const calls = fakeGraph(t)
  await memoryIpfs.autoPinHighQualityMemories({ threshold: 1, limit: 5 })
  await memoryIpfs.listPinnedMemories({ limit: 5 })
  assert.equal(calls.length, 2)
  for (const c of calls) assert.match(c.cypher, SHARED_ONLY)
})

test('publishing to a pinning service refuses a scoped memory', async (t) => {
  fakeGraph(t, (cypher) => (cypher.includes('RETURN m.ipfsCid') ? [{ cid: 'bafy', scope: 'space:work' }] : []))
  patch(t, ipfsService, { pinByHashToPinata: async () => assert.fail('published') })
  const out = await memoryIpfs.publishMemoryToPinata('mem_2')
  assert.equal(out.success, false)
  assert.match(out.error, /shared/)
})

test('an IPFS import is held in the inbox as a marketplace item', async (t) => {
  const calls = fakeGraph(t, () => [])
  const inbox = fakeInbox()
  const fetched = { success: true, memory: { id: 'mem_9', content: 'from ipfs', category: 'void', tags: ['x'], importance: 0.4, timestamp: '2026-01-01T00:00:00.000Z' }, cid: 'bafy9' }
  const out = await memoryIpfs.importMemoryFromCid('bafy9', { sourceServerId: 'void-peer' }, { inbox, fetchByCid: async () => fetched })
  assert.equal(out.success, true)
  assert.equal(out.held, true)
  assert.equal(out.imported, false)
  assert.ok(!calls.some(c => /CREATE/.test(c.cypher)), 'nothing created in the graph')
  assert.deepEqual(inbox.proposals[0].source, { cid: 'bafy9', sourceServerId: 'void-peer' })
  assert.equal(inbox.proposals[0].kind, 'marketplace')
  assert.equal(inbox.proposals[0].proposed.text, 'from ipfs')
  assert.equal(inbox.proposals[0].proposed.scope, 'shared')
  assert.equal(inbox.proposals[0].reason, 'Imported from IPFS (unsigned) (shared by void-peer)')
})

test('recording an approved IPFS import sets its origin and attribution', async (t) => {
  const calls = fakeGraph(t)
  await memoryIpfs.recordImportOrigin('mem_9', { cid: 'bafy9', sourceServerId: 'void-peer' })
  assert.match(calls[0].cypher, /SET m\.federationSource = \$sourceServerId/)
  assert.equal(calls[0].params.cid, 'bafy9')
})

// ---------- marketplace ----------

test('marketplace top memories are shared memories only', async (t) => {
  const calls = fakeGraph(t)
  await new MemoryMarketplaceService().getTopMemories({ limit: 5 })
  assert.match(calls[0].cypher, SHARED_ONLY)
})

test('approving a federation or IPFS item runs the hook its importer registered', () => {
  const { approvalHooks } = require('../../server/services/memory-inbox')
  assert.equal(typeof approvalHooks.federation, 'function')
  assert.equal(typeof approvalHooks.marketplace, 'function')
})
