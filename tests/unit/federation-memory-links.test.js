// Supersession between servers (ADR 0021, issue #362): a federation export carries the live supersessions between
// the sender's own shared memories in its signed manifest; the receiver holds them until both memories are in its
// graph and then asks the owner, never writing a link itself and never touching one of its own memories. Entities and
// other links do not travel. Every service is faked.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
process.env.IPFS_API_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fed-links-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')

const { MemorySyncService, generateContentHash } = require('../../server/services/federation/memory-sync-service')
const { STATEMENTS, createMemoryLinks } = require('../../server/services/memory-links')
const { createGraphReview } = require('../../server/services/memory-graph-review')
const { signedExport } = require('./helpers/federation-peer')

const memory = (id) => ({
  id,
  content: { text: `memory ${id}`, context: '', impact: '', significance: 'normal' },
  category: 'void',
  stage: 1,
  importance: 0.5,
  tags: [],
  timestamp: '2026-12-01T00:00:00.000Z'
})

const federation = {
  identity: { serverId: 'void-self', publicKey: 'pk-self' },
  sign: () => 'sig',
  verify: () => true,
  getPeer: (id) => (id === 'void-peer' ? { serverId: id, publicKey: 'pk-peer', trustLevel: 'trusted' } : null)
}

// ---------- export ----------

test('the supersessions an export may carry: live, between shared memories of this server, from the exported ones', async () => {
  const reads = []
  const links = createMemoryLinks({ db: { read: async (cypher, params) => { reads.push({ cypher, params }); return [{ newer: 'mem_2', older: 'mem_1' }] } } })
  assert.deepEqual(await links.exportable([]), [], 'nothing asked, no query')
  assert.equal(reads.length, 0)
  assert.deepEqual(await links.exportable(['mem_2']), [{ newer: 'mem_2', older: 'mem_1' }])
  const [{ cypher, params }] = reads
  assert.equal(cypher, STATEMENTS.exportable)
  assert.deepEqual(params.ids, ['mem_2'])
  assert.match(cypher, /\(n:Memory\)-\[s:SUPERSEDES\]->\(o:Memory\)/)
  assert.match(cypher, /s\.revokedAt IS NULL/)
  for (const v of ['n', 'o']) {
    assert.match(cypher, new RegExp(`coalesce\\(${v}\\.scope, 'shared'\\) = 'shared'`), `${v} is shared`)
    assert.match(cypher, new RegExp(`NOT coalesce\\(${v}\\.source, ''\\) IN \\['federation', 'marketplace', 'record'\\]`), `${v} is this server's own`)
  }
})

test('an export lists the supersessions of the memories it carries in its signed manifest, and none when there are none', async () => {
  const asked = []
  const sync = new MemorySyncService({
    federation,
    memories: { listMemories: async () => ({ memories: [memory('mem_1'), memory('mem_2')] }) },
    links: { exportable: async (ids) => { asked.push(ids); return [{ newer: 'mem_2', older: 'mem_1' }, { newer: 'mem_1', older: 'mem_0' }] } }
  })
  const out = await sync.exportMemories({}, { sign: false })
  assert.deepEqual(asked, [['mem_1', 'mem_2']])
  assert.deepEqual(out.manifest.supersessions, [{ newer: 'mem_2', older: 'mem_1' }, { newer: 'mem_1', older: 'mem_0' }])

  const plain = new MemorySyncService({
    federation,
    memories: { listMemories: async () => ({ memories: [memory('mem_1')] }) },
    links: { exportable: async () => [] }
  })
  assert.equal('supersessions' in (await plain.exportMemories({}, { sign: false })).manifest, false, 'older peers see the manifest they know')
})

test('an export still goes out when the link lookup fails', async () => {
  const sync = new MemorySyncService({
    federation,
    memories: { listMemories: async () => ({ memories: [memory('mem_1')] }) },
    links: { exportable: async () => { throw new Error('graph hiccup') } },
    log: () => {}
  })
  const out = await sync.exportMemories({}, { sign: false })
  assert.equal(out.memories.length, 1)
  assert.equal('supersessions' in out.manifest, false)
})

// ---------- import ----------

const exportFrom = (memories, supersessions) => signedExport('memory', { identity: { serverId: 'void-peer' }, sign: () => 'sig' },
  memories.map(m => ({ ...m, federation: { sourceServerId: 'void-peer', contentHash: generateContentHash(m), version: '1.0' } })),
  { manifest: supersessions === undefined ? {} : { supersessions } })

const importer = (t, { skip = [] } = {}) => {
  const waiting = []
  const sync = new MemorySyncService({
    federation,
    inbox: {
      propose: async (items) => ({
        held: items.filter(i => !skip.includes(i.source.originalId)),
        skipped: items.flatMap((i, index) => (skip.includes(i.source.originalId) ? [{ index, reason: 'already-pending' }] : []))
      })
    },
    review: { hold: async (entries) => { waiting.push(...entries); return { held: entries.length } } },
    memories: {}
  })
  sync.getExistingContentHashes = async () => new Set()
  sync.updateSyncState = async () => {}
  return { sync, waiting }
}

test('an import holds the peer\'s supersessions between its memories, as local ids, until both are in the graph', async (t) => {
  const { sync, waiting } = importer(t)
  const result = await sync.importMemories(exportFrom([memory('mem_2'), memory('mem_3')], [
    { newer: 'mem_2', older: 'mem_1' },
    { newer: 'mem_3', older: 'mem_2' }
  ]), { requireSignatures: false })
  assert.equal(result.success, true)
  assert.equal(result.held, 2)
  assert.equal(result.supersessions, 2)
  assert.deepEqual(waiting, [
    { newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' },
    { newer: 'fed_peer_3', older: 'fed_peer_2', peer: 'void-peer' }
  ])
})

test('an import takes only well-formed supersessions from a memory it holds now, at most 1000', async (t) => {
  const { sync, waiting } = importer(t, { skip: ['mem_9'] })
  const bad = [
    null, 'mem_2>mem_1', { newer: 'mem_2' }, { newer: 'mem_2', older: 7 }, { newer: 'mem_2', older: 'mem_2' },
    { newer: 'mem_2', older: 'x'.repeat(201) },
    { newer: 'mem_7', older: 'mem_1' }, // not in this export
    { newer: 'mem_9', older: 'mem_1' } // in the export, but not held (already pending)
  ]
  const result = await sync.importMemories(exportFrom([memory('mem_2'), memory('mem_9')], [...bad, { newer: 'mem_2', older: 'mem_1' }]), { requireSignatures: false })
  assert.equal(result.success, true)
  assert.deepEqual(waiting, [{ newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' }])

  const many = importer(t)
  const flood = Array.from({ length: 1500 }, (_, i) => ({ newer: 'mem_2', older: `mem_old${i}` }))
  await many.sync.importMemories(exportFrom([memory('mem_2')], flood), { requireSignatures: false })
  assert.equal(many.waiting.length, 1000)

  const none = importer(t)
  await none.sync.importMemories(exportFrom([memory('mem_2')], 'all of them'), { requireSignatures: false })
  assert.deepEqual(none.waiting, [], 'not a list: ignored, the memories still come in')
})

test('a dry run holds no supersession', async (t) => {
  const { sync, waiting } = importer(t)
  await sync.importMemories(exportFrom([memory('mem_2')], [{ newer: 'mem_2', older: 'mem_1' }]), { requireSignatures: false, dryRun: true })
  assert.deepEqual(waiting, [])
})

// ---------- review ----------

const tmpFile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-review-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'graph-review.json')
}

const reviewWith = (t, graph, extra = {}) => {
  const writes = []
  let n = 0
  const review = createGraphReview({
    file: tmpFile(t),
    randomId: () => String(++n).padStart(16, '0'),
    entities: {},
    links: {
      supersede: async (args) => { writes.push(['supersede', args]); return { ok: true } },
      contradict: async (args) => { writes.push(['contradict', args]); return { ok: true } }
    },
    describeMemories: async (ids) => new Map(ids.filter(id => graph[id]).map(id => [id, { id, source: graph[id] }])),
    isAvailable: async () => true,
    log: () => {},
    ...extra
  })
  return { review, writes }
}

test('a held supersession becomes a review item once both memories are in the graph, whichever arrives last', async (t) => {
  const graph = {}
  const { review, writes } = reviewWith(t, graph)
  await review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' }])

  graph.fed_peer_2 = 'federation'
  assert.equal((await review.settle('fed_peer_2')).proposed, 0, 'the older one is still in the inbox')
  assert.equal((await review.list()).count, 0)

  graph.fed_peer_1 = 'federation'
  assert.equal((await review.settle('fed_peer_1')).proposed, 1)
  const { items } = await review.list()
  assert.equal(items.length, 1)
  const [item] = items
  assert.equal(item.kind, 'contradiction')
  assert.equal(item.suggestion, 'supersedes')
  assert.equal(item.origin, 'peer')
  assert.equal(item.peer, 'void-peer')
  assert.equal(item.newer, 'fed_peer_2', 'the peer said which one is newer')
  assert.equal(item.older, 'fed_peer_1')
  assert.deepEqual(writes, [], 'nothing written before the owner decides')
  assert.equal((await review.settle('fed_peer_1')).proposed, 0, 'settled once')

  await review.approve(item.id, { resolution: 'supersede' })
  assert.equal(writes[0][0], 'supersede')
  assert.equal(writes[0][1].by, 'peer', 'the link says it came from a peer')
  assert.equal(writes[0][1].newerId, 'fed_peer_2')
})

test('an owner who resolves a peer\'s supersession otherwise makes the link their own', async (t) => {
  const graph = { fed_peer_1: 'federation', fed_peer_2: 'federation', fed_peer_3: 'federation', fed_peer_4: 'federation' }
  const { review, writes } = reviewWith(t, graph)
  await review.hold([
    { newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' },
    { newer: 'fed_peer_4', older: 'fed_peer_3', peer: 'void-peer' }
  ])
  await review.settle('fed_peer_2')
  await review.settle('fed_peer_4')
  const [flip, both] = (await review.list()).items
  await review.approve(flip.id, { resolution: 'supersede', newerId: 'fed_peer_1' })
  await review.approve(both.id, { resolution: 'both-stand', note: 'both hold' })
  assert.deepEqual(writes.map(([name, args]) => [name, args.by]), [['supersede', 'owner'], ['contradict', 'owner']])
})

test('a peer\'s supersession never reaches a memory that is not that peer\'s import', async (t) => {
  const graph = { fed_peer_2: 'federation', fed_peer_1: 'manual', fed_peer_4: 'federation', fed_peer_3: 'record' }
  const { review } = reviewWith(t, graph)
  await review.hold([
    { newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' },
    { newer: 'fed_peer_4', older: 'fed_peer_3', peer: 'void-peer' }
  ])
  assert.equal((await review.settle('fed_peer_2')).proposed, 0)
  assert.equal((await review.settle('fed_peer_4')).proposed, 0)
  assert.equal((await review.list()).count, 0)
  assert.equal((await review.settle('fed_peer_1')).proposed, 0, 'dropped, not waiting any more')
})

test('held supersessions are checked, deduplicated and capped; a decided pair is not asked again', async (t) => {
  const graph = { fed_peer_2: 'federation', fed_peer_1: 'federation' }
  const { review } = reviewWith(t, graph, { maxWaiting: 3 })
  const held = await review.hold([
    { newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' },
    { newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' },
    { newer: 'fed_peer_2', older: 'fed_peer_2', peer: 'void-peer' },
    { newer: 'fed_peer_2', older: 'fed_peer_1' },
    { newer: '', older: 'fed_peer_1', peer: 'void-peer' }
  ])
  assert.equal(held.held, 1)
  await review.hold(['a', 'b', 'c'].map(x => ({ newer: `fed_peer_${x}`, older: 'fed_peer_z', peer: 'void-peer' })))
  assert.equal((await review.settle('fed_peer_2')).proposed, 0, 'the oldest fell out at the cap')

  const fresh = reviewWith(t, graph)
  await fresh.review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' }])
  const { held: [item] } = await fresh.review.propose([{ kind: 'contradiction', origin: 'scan', a: 'fed_peer_1', b: 'fed_peer_2', suggestion: 'contradicts' }])
  await fresh.review.dismiss(item.id)
  assert.equal((await fresh.review.settle('fed_peer_2')).proposed, 0, 'the owner already decided this pair')
  assert.equal((await fresh.review.list()).count, 0)
})
