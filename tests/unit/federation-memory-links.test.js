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
  getPeer: (id) => (id === 'void-peer' ? { serverId: id, publicKey: 'pk-peer', trustLevel: 'trusted' } : null),
  heldKey: (id) => (id === 'void-peer' ? 'pk-peer' : null)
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
    assert.match(cypher, new RegExp(`NOT coalesce\\(${v}\\.source, ''\\) IN \\['federation', 'marketplace', 'record', 'web', 'calendar-import'\\]`), `${v} is this server's own`)
  }
})

test('an export lists the supersessions of the memories it carries in its signed manifest, an empty list when there are none', async () => {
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
  assert.deepEqual((await plain.exportMemories({}, { sign: false })).manifest.supersessions, [], 'saying they supersede nothing any more')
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
  assert.equal('supersessions' in out.manifest, false, 'no list: the export says nothing about supersessions')
})

// ---------- import ----------

const exportFrom = (memories, supersessions) => signedExport('memory', { identity: { serverId: 'void-peer' }, sign: () => 'sig' },
  memories.map(m => ({ ...m, federation: { sourceServerId: 'void-peer', contentHash: generateContentHash(m), version: '1.0' } })),
  { manifest: supersessions === undefined ? {} : { supersessions } })

// `skip`: sender ids the inbox does not hold again (already pending); `here`: sender ids already imported (their
// content hash is known)
const importer = (t, { skip = [], here = [] } = {}) => {
  const restated = []
  const sync = new MemorySyncService({
    federation,
    inbox: {
      propose: async (items) => ({
        held: items.filter(i => !skip.includes(i.source.originalId)),
        skipped: items.flatMap((i, index) => (skip.includes(i.source.originalId) ? [{ index, reason: 'already-pending' }] : []))
      })
    },
    review: { restate: async (statement) => { restated.push(statement); return { held: statement.stated.length } } },
    memories: {}
  })
  sync.getExistingContentHashes = async () => new Set(here.map(id => generateContentHash(memory(id))))
  sync.updateSyncState = async () => {}
  return { sync, restated }
}

test('an import passes on what the peer says about the supersessions of the memories it carried, as local ids', async (t) => {
  const { sync, restated } = importer(t)
  const result = await sync.importMemories(exportFrom([memory('mem_2'), memory('mem_3')], [
    { newer: 'mem_2', older: 'mem_1' },
    { newer: 'mem_3', older: 'mem_2' }
  ]), { requireSignatures: false })
  assert.equal(result.success, true)
  assert.equal(result.held, 2)
  assert.deepEqual(result.supersessions, { held: 2 })
  assert.deepEqual(restated, [{
    peer: 'void-peer',
    key: 'pk-peer',
    stated: [{ newer: 'fed_peer_2', older: 'fed_peer_1' }, { newer: 'fed_peer_3', older: 'fed_peer_2' }],
    covered: ['fed_peer_2', 'fed_peer_3']
  }])
})

test('a newer memory sent again counts: already pending, or already here from that peer', async (t) => {
  // The common case: the peer marks a memory it sent before as superseded by one it also sent before
  const { sync, restated } = importer(t, { skip: ['mem_3'], here: ['mem_2'] })
  const result = await sync.importMemories(exportFrom([memory('mem_2'), memory('mem_3')], [
    { newer: 'mem_2', older: 'mem_1' },
    { newer: 'mem_3', older: 'mem_1' }
  ]), { requireSignatures: false })
  assert.equal(result.held, 0)
  assert.deepEqual(restated[0].stated, [{ newer: 'fed_peer_2', older: 'fed_peer_1' }, { newer: 'fed_peer_3', older: 'fed_peer_1' }])
  assert.deepEqual(restated[0].covered, ['fed_peer_2', 'fed_peer_3'])
})

test('an import takes only well-formed supersessions from a memory the export carries, at most 1000', async (t) => {
  const { sync, restated } = importer(t)
  const bad = [
    null, 'mem_2>mem_1', { newer: 'mem_2' }, { newer: 'mem_2', older: 7 }, { newer: 'mem_2', older: 'mem_2' },
    { newer: 'mem_2', older: 'x'.repeat(201) },
    { newer: 'mem_7', older: 'mem_1' } // not in this export
  ]
  const tampered = { ...memory('mem_8'), federation: { sourceServerId: 'void-peer', contentHash: 'f'.repeat(64), version: '1.0' } }
  const out = exportFrom([memory('mem_2')], [...bad, { newer: 'mem_8', older: 'mem_1' }, { newer: 'mem_2', older: 'mem_1' }])
  out.memories.push(tampered) // not the item the manifest was signed for
  const result = await sync.importMemories(out, { requireSignatures: false })
  assert.equal(result.success, true)
  assert.deepEqual(restated[0].stated, [{ newer: 'fed_peer_2', older: 'fed_peer_1' }])
  assert.deepEqual(restated[0].covered, ['fed_peer_2'])
})

test('a list that is full, missing or not a list says nothing about what it does not list', async (t) => {
  const many = importer(t)
  const flood = Array.from({ length: 1500 }, (_, i) => ({ newer: 'mem_2', older: `mem_old${i}` }))
  await many.sync.importMemories(exportFrom([memory('mem_2')], flood), { requireSignatures: false })
  assert.equal(many.restated[0].stated.length, 1000)
  assert.deepEqual(many.restated[0].covered, [], 'cut short: nothing counts as revoked')

  for (const listed of [undefined, 'all of them']) {
    const none = importer(t)
    const result = await none.sync.importMemories(exportFrom([memory('mem_2')], listed), { requireSignatures: false })
    assert.equal(result.held, 1, 'the memories still come in')
    assert.deepEqual(none.restated, [], String(listed))
  }

  const empty = importer(t)
  await empty.sync.importMemories(exportFrom([memory('mem_2')], []), { requireSignatures: false })
  assert.deepEqual(empty.restated, [{ peer: 'void-peer', key: 'pk-peer', stated: [], covered: ['fed_peer_2'] }], 'an empty list: mem_2 supersedes nothing now')
})

test('a dry run restates nothing', async (t) => {
  const { sync, restated } = importer(t)
  await sync.importMemories(exportFrom([memory('mem_2')], [{ newer: 'mem_2', older: 'mem_1' }]), { requireSignatures: false, dryRun: true })
  assert.deepEqual(restated, [])
})

// ---------- review ----------

const tmpFile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-review-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'graph-review.json')
}

// A memory in the graph imported from `peer` with `key` recorded at approval (key null: an import from before keys
// were recorded), or of another source
const imported = (peer = 'void-peer', key = 'pk-peer') => ({ source: 'federation', federationSource: peer, ...(key && { federationKey: key }) })
const own = (source) => ({ source })

const PEER = { peer: 'void-peer', key: 'pk-peer' }

const reviewWith = (t, graph, extra = {}) => {
  const writes = []
  const accepted = []
  let n = 0
  const review = createGraphReview({
    file: tmpFile(t),
    randomId: () => String(++n).padStart(16, '0'),
    entities: {},
    links: {
      supersede: async (args) => { writes.push(['supersede', args]); return { ok: true } },
      contradict: async (args) => { writes.push(['contradict', args]); return { ok: true } },
      revoke: async (args) => {
        writes.push(['revoke', args])
        if (args.fromId === 'fed_peer_gone') throw Object.assign(new Error('No active SUPERSEDES link'), { status: 404 })
        return { revoked: true }
      }
    },
    describeMemories: async (ids) => new Map(ids.filter(id => graph[id]).map(id => [id, { id, ...graph[id] }])),
    isAvailable: async () => true,
    peerKey: (peer) => ({ 'void-peer': 'pk-peer', '1234abcd': 'pk-impostor', 'void-1234abcd': 'pk-honest' })[peer] ?? null,
    peerLinks: async (peer, ids) => accepted.filter(l => l.peer === peer && ids.includes(l.newer)),
    log: () => {},
    ...extra
  })
  return { review, writes, accepted }
}

test('a held supersession becomes a review item once both memories are in the graph, whichever arrives last', async (t) => {
  const graph = {}
  const { review, writes } = reviewWith(t, graph)
  await review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER }])

  graph.fed_peer_2 = imported()
  assert.equal((await review.settle('fed_peer_2')).proposed, 0, 'the older one is still in the inbox')
  assert.equal((await review.list()).count, 0)

  graph.fed_peer_1 = imported()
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
  const graph = { fed_peer_1: imported(), fed_peer_2: imported(), fed_peer_3: imported(), fed_peer_4: imported() }
  const { review, writes } = reviewWith(t, graph)
  await review.hold([
    { newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER },
    { newer: 'fed_peer_4', older: 'fed_peer_3', ...PEER }
  ])
  await review.settle(['fed_peer_2', 'fed_peer_4'])
  const [flip, both] = (await review.list()).items
  await review.approve(flip.id, { resolution: 'supersede', newerId: 'fed_peer_1' })
  await review.approve(both.id, { resolution: 'both-stand', note: 'both hold' })
  assert.deepEqual(writes.map(([name, args]) => [name, args.by]), [['supersede', 'owner'], ['contradict', 'owner']])
})

test('a peer\'s supersession reaches only memories whose stored provenance is that peer, never by their id', async (t) => {
  const graph = {
    fed_peer_2: imported(), fed_peer_1: own('manual'),
    fed_peer_4: imported(), fed_peer_3: own('record'),
    fed_peer_6: imported(), fed_peer_5: imported('void-other', 'pk-other'),
    fed_peer_8: imported(), fed_peer_7: imported('void-peer', 'pk-old-key')
  }
  const { review } = reviewWith(t, graph)
  await review.hold([1, 3, 5, 7].map(i => ({ newer: `fed_peer_${i + 1}`, older: `fed_peer_${i}`, ...PEER })))
  assert.equal((await review.settle(['fed_peer_2', 'fed_peer_4', 'fed_peer_6', 'fed_peer_8'])).proposed, 0)
  assert.equal((await review.list()).count, 0)
  assert.equal((await review.settle('fed_peer_1')).proposed, 0, 'dropped, not waiting any more')
})

test('collision probe: a peer whose id strips to another peer\'s cannot name that peer\'s import', async (t) => {
  // An imported memory's id is fed_<server ID without void->_<id>: a server calling itself 1234abcd gets the same ids as
  // void-1234abcd. Its supersession naming void-1234abcd's import is dropped: the stored provenance is the other peer
  const graph = { fed_1234abcd_mine: imported('1234abcd', 'pk-impostor'), fed_1234abcd_victim: imported('void-1234abcd', 'pk-honest') }
  const { review } = reviewWith(t, graph)
  await review.hold([{ newer: 'fed_1234abcd_mine', older: 'fed_1234abcd_victim', peer: '1234abcd', key: 'pk-impostor' }])
  assert.equal((await review.settle('fed_1234abcd_mine')).proposed, 0)
  // Nor can it borrow the honest peer's name: it does not hold that key
  await review.hold([{ newer: 'fed_1234abcd_mine', older: 'fed_1234abcd_victim', peer: 'void-1234abcd', key: 'pk-impostor' }])
  assert.equal((await review.settle('fed_1234abcd_mine')).proposed, 0)
  assert.equal((await review.list()).count, 0)
})

test('a peer no longer held with the key that sent the pair (blocked, removed or rekeyed) gets nothing proposed', async (t) => {
  const graph = { fed_peer_2: imported(), fed_peer_1: imported(), fed_peer_4: imported(null, null), fed_peer_3: imported('void-peer', null) }
  const blocked = reviewWith(t, graph, { peerKey: () => null })
  await blocked.review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER }])
  assert.equal((await blocked.review.settle('fed_peer_2')).proposed, 0)

  // An import approved before keys were recorded has only its server ID, which its key gives
  const legacy = reviewWith(t, { fed_peer_2: imported(), fed_peer_1: imported('void-peer', null) })
  await legacy.review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER }])
  assert.equal((await legacy.review.settle('fed_peer_2')).proposed, 1)
})

test('held supersessions are checked, deduplicated and capped; a decided pair is not asked again', async (t) => {
  const graph = { fed_peer_2: imported(), fed_peer_1: imported() }
  const { review } = reviewWith(t, graph, { maxWaiting: 3 })
  const held = await review.hold([
    { newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER },
    { newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER },
    { newer: 'fed_peer_2', older: 'fed_peer_2', ...PEER },
    { newer: 'fed_peer_2', older: 'fed_peer_1', key: 'pk-peer' },
    { newer: 'fed_peer_2', older: 'fed_peer_1', peer: 'void-peer' },
    { newer: '', older: 'fed_peer_1', ...PEER }
  ])
  assert.equal(held.held, 1)
  await review.hold(['a', 'b', 'c'].map(x => ({ newer: `fed_peer_${x}`, older: 'fed_peer_z', ...PEER })))
  assert.equal((await review.settle('fed_peer_2')).proposed, 0, 'the oldest fell out at the cap')

  const fresh = reviewWith(t, graph)
  await fresh.review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER }])
  const { held: [item] } = await fresh.review.propose([{ kind: 'contradiction', origin: 'scan', a: 'fed_peer_1', b: 'fed_peer_2', suggestion: 'contradicts' }])
  await fresh.review.dismiss(item.id)
  assert.equal((await fresh.review.settle('fed_peer_2')).proposed, 0, 'the owner already decided this pair')
  assert.equal((await fresh.review.list()).count, 0)
  assert.equal((await fresh.review.hold([{ newer: 'fed_peer_2', older: 'fed_peer_1', ...PEER }])).held, 0, 'a decided pair is not held again')
})

// ---------- restating ----------

test('a restated pair whose memories are both here already is put to the owner at once', async (t) => {
  const graph = { fed_peer_2: imported(), fed_peer_1: imported() }
  const { review } = reviewWith(t, graph)
  const done = await review.restate({ ...PEER, stated: [{ newer: 'fed_peer_2', older: 'fed_peer_1' }], covered: ['fed_peer_2'] })
  assert.deepEqual(done, { held: 1, dropped: 0, flagged: 0, proposed: 1 })
  const [item] = (await review.list()).items
  assert.deepEqual([item.kind, item.origin, item.newer, item.older], ['contradiction', 'peer', 'fed_peer_2', 'fed_peer_1'])

  // Restated again: already pending, asked once
  assert.equal((await review.restate({ ...PEER, stated: [{ newer: 'fed_peer_2', older: 'fed_peer_1' }], covered: ['fed_peer_2'] })).proposed, 0)
  assert.equal((await review.list()).count, 1)
})

test('a pair the sender no longer states is dropped while waiting or pending; an accepted one is put to the owner', async (t) => {
  const graph = { fed_peer_2: imported(), fed_peer_1: imported(), fed_peer_4: imported(), fed_peer_3: imported() }
  const { review, writes, accepted } = reviewWith(t, graph)
  // Waiting (its newer memory still in the inbox) and pending
  await review.hold([{ newer: 'fed_peer_9', older: 'fed_peer_1', ...PEER }])
  await review.restate({ ...PEER, stated: [{ newer: 'fed_peer_2', older: 'fed_peer_1' }], covered: ['fed_peer_2'] })
  // Accepted earlier, as the peer said
  accepted.push({ peer: 'void-peer', newer: 'fed_peer_4', older: 'fed_peer_3' }, { peer: 'void-peer', newer: 'fed_peer_gone', older: 'fed_peer_3' })
  assert.equal((await review.list()).count, 1)

  // Another peer's statement, and one that does not cover the memories, touch none of it
  await review.restate({ peer: 'void-other', key: 'pk-other', stated: [], covered: ['fed_peer_2', 'fed_peer_9', 'fed_peer_4'] })
  await review.restate({ ...PEER, stated: [], covered: [] })
  assert.equal((await review.list()).count, 1)

  const done = await review.restate({ ...PEER, stated: [], covered: ['fed_peer_2', 'fed_peer_9', 'fed_peer_4', 'fed_peer_gone'] })
  assert.deepEqual(done, { held: 0, dropped: 2, flagged: 2, proposed: 0 })
  const { items } = await review.list()
  assert.deepEqual(items.map(i => [i.kind, i.origin, i.peer, i.newer, i.older]), [
    ['peer-revoked', 'peer', 'void-peer', 'fed_peer_4', 'fed_peer_3'],
    ['peer-revoked', 'peer', 'void-peer', 'fed_peer_gone', 'fed_peer_3']
  ])
  graph.fed_peer_9 = imported()
  assert.equal((await review.settle('fed_peer_9')).proposed, 0, 'no longer waiting')
  assert.deepEqual(writes, [], 'the accepted link stays until the owner says otherwise')

  // Revoke here too; one the owner revoked already is fine; keep (dismiss) leaves the link as it is
  await review.approve(items[0].id)
  await review.approve(items[1].id)
  assert.deepEqual(writes, [
    ['revoke', { type: 'SUPERSEDES', fromId: 'fed_peer_4', toId: 'fed_peer_3' }],
    ['revoke', { type: 'SUPERSEDES', fromId: 'fed_peer_gone', toId: 'fed_peer_3' }]
  ])
  await assert.rejects(review.approve('review_0000000000000099', {}), /not found/)
  // Decided once: the same revocation is not asked again
  assert.equal((await review.restate({ ...PEER, stated: [], covered: ['fed_peer_4'] })).flagged, 0)
})

test('a revocation is approved as it is, and only a peer proposes one', async (t) => {
  const { review } = reviewWith(t, {})
  const { skipped } = await review.propose([
    { kind: 'peer-revoked', origin: 'scan', newer: 'fed_peer_2', older: 'fed_peer_1' },
    { kind: 'peer-revoked', origin: 'peer', newer: 'fed_peer_2', older: 'fed_peer_1' },
    { kind: 'peer-revoked', origin: 'peer', peer: 'void-peer', newer: 'fed_peer_2', older: 'fed_peer_2' },
    { kind: 'entity', origin: 'peer', peer: 'void-peer', entity: { name: 'Void', kind: 'idea' }, memoryIds: ['fed_peer_2'] }
  ])
  assert.deepEqual(skipped.map(s => s.reason), ['invalid-peer', 'invalid-peer', 'invalid-pair', 'invalid-peer'])
  const { held: [item] } = await review.propose([{ kind: 'peer-revoked', origin: 'peer', peer: 'void-peer', newer: 'fed_peer_2', older: 'fed_peer_1' }])
  await assert.rejects(review.approve(item.id, { resolution: 'supersede' }), /approved as proposed/)
})
