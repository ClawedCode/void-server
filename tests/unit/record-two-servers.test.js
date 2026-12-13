// Published records across servers: each server is a real record store, record service, importer, memory inbox and
// mirror over its own temp data root, with its own wallet. An in-memory IPFS network stands in for the nodes (each
// node keeps its blocks; any online node can fetch a block another online node holds), a fake graph per server
// stands in for Neo4j, and a peer request is answered by the other server's record service as its routes would.
// The tests check what an owner on either server would see, not how the importer or mirror get there.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { tmpDir } = require('./helpers/tmp-dir')

const { cidOf, verifyRecord } = require('../../server/services/federation/records/record-format')
const { createRecordStore, PIN_AND_STORE_LOCK } = require('../../server/services/federation/records/record-store')
const { createRecordService } = require('../../server/services/federation/records/record-service')
const { createRecordImporter, pointApproved, checkApprovable } = require('../../server/services/federation/records/record-import')
const { createRecordMirror } = require('../../server/services/federation/records/record-mirror')
const { createMemoryInbox } = require('../../server/services/memory-inbox')
const { withLock } = require('../../server/lib/atomic-json')

const HEAD_PATH = '/api/federation/records/head'
const RECORD_PATH = '/api/federation/records/'

// The IPFS nodes of every server, and the servers' peer routes. One clock for all, a second per reading, so every
// record any server signs is later than the one before.
function createNetwork() {
  const nodes = new Map() // name -> { blocks: Map, pins: Set, online }
  const servers = new Map() // serverId -> record service
  let tick = 0
  const now = () => new Date(Date.UTC(2026, 11, 13, 0, 0, tick++))

  const join = (name) => {
    const node = { blocks: new Map(), pins: new Set(), online: true }
    nodes.set(name, node)
    // A block this node holds, else one any other online node holds (fetched into this node, as bitswap would)
    const get = async (cid) => {
      if (node.blocks.has(cid)) return node.blocks.get(cid)
      const holder = [...nodes.values()].find((n) => n.online && n.blocks.has(cid))
      if (!holder) throw new Error('IPFS timeout')
      node.blocks.set(cid, holder.blocks.get(cid))
      return node.blocks.get(cid)
    }
    return {
      get,
      add: async (bytes, cid) => {
        const added = cidOf(bytes)
        node.blocks.set(added, bytes)
        node.pins.add(added)
        return added
      },
      pin: async (cid) => {
        await get(cid)
        node.pins.add(cid)
      },
      unpin: async (cid) => { node.pins.delete(cid) },
      pinned: async () => [...node.pins],
      listPins: async () => [...node.pins].map((cid) => ({ cid, type: 'record', source: 'void-record', pinnedAt: '2026-12-13T00:00:00.000Z' }))
    }
  }

  // A server goes away: its node is gone, with every block it held, and its routes answer nothing
  const leave = (name) => {
    nodes.delete(name)
    servers.delete(name)
  }

  // A trusted peer's request, answered as the peer routes answer it
  const request = async (serverId, requestPath) => {
    const service = servers.get(serverId)
    if (!service) return { ok: false, status: 0, error: 'connect ECONNREFUSED' }
    if (requestPath === HEAD_PATH) return { ok: true, status: 200, data: { success: true, heads: await service.ownHeads() } }
    const bytes = await service.ownBytes(requestPath.slice(RECORD_PATH.length))
    return bytes ? { ok: true, status: 200, bytes } : { ok: false, status: 404, error: 'HTTP 404 Not Found' }
  }

  return { nodes, servers, now, join, leave, request }
}

// What Neo4j holds of a server's memories, with the reads and writes the record service, importer and inbox use
function createGraph() {
  const memories = new Map()
  let created = 0
  const byRoot = (root) => [...memories.values()].filter((m) => m.record?.root === root)
  const pointersAt = (m) => m.record ?? {}
  return {
    memories,
    isAvailable: async () => true,
    getMemory: async (id) => memories.get(id) ?? null,
    setRecordPointers: async (id, p) => {
      const memory = memories.get(id)
      if (memory) memory.record = { ...memory.record, ...p, imported: memory.source === 'record' }
    },
    markWithdrawn: async (root, at) => {
      for (const m of byRoot(root)) m.record.withdrawnAt = at
    },
    setKept: async (id, at) => { memories.get(id).record.keptAt = at },
    rootInUse: async (root, exceptId) => byRoot(root).some((m) => m.id !== exceptId),
    memoryOfRoot: async (root) => byRoot(root)[0]?.id ?? null,
    memoriesOfRoots: async (roots) => new Map(roots.flatMap((root) => (byRoot(root).length ? [[root, byRoot(root)[0].id]] : []))),
    memoriesByRoot: async (root) => byRoot(root).filter((m) => m.source === 'record').map((m) => ({
      id: m.id,
      head: pointersAt(m).head,
      text: m.content.text,
      context: m.content.context,
      category: m.category,
      tags: m.tags,
      importance: m.importance,
      withdrawnAt: pointersAt(m).withdrawnAt ?? null,
      keptAt: pointersAt(m).keptAt ?? null
    })),
    ownMemoriesByRoot: async (root) => byRoot(root).filter((m) => m.source !== 'record').map((m) => ({ id: m.id, withdrawnAt: m.record.withdrawnAt ?? null })),
    // The owner writes a memory, or the inbox's create and update paths do
    write: (id, fields) => {
      memories.set(id, { id, scope: 'shared', source: 'manual', stage: 1, record: null, ...fields })
      return memories.get(id)
    },
    createMemory: async (data) => {
      const id = `mem_${++created}`
      memories.set(id, { id, record: null, ...data })
      return memories.get(id)
    },
    updateMemory: async (id, data) => {
      const memory = memories.get(id)
      Object.assign(memory, { ...data, content: { ...memory.content, ...data.content } })
      return memory
    },
    deleteMemory: async (id) => { memories.delete(id) }
  }
}

// One server: its own data root, wallet, IPFS node, graph and peers, wired the way the getters wire the real ones
function createServer(t, network, name, seed) {
  const dir = tmpDir(`record-two-servers-${name}-`, t)
  const keys = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  const author = bs58.encode(keys.publicKey)
  const wallet = {
    author: () => author,
    holds: (address) => address === author,
    sign: (signer, message) => bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf-8'), keys.secretKey))
  }
  const node = network.join(name)
  const store = createRecordStore({ dir: path.join(dir, 'records') })
  const graph = createGraph()
  const features = { isEnabled: () => true }
  const notified = []
  const notify = async (notification) => { notified.push(notification) }
  const peers = []

  const records = createRecordService({
    store,
    wallet,
    ipfs: { addRecord: node.add, getBlock: node.get, removeRecord: node.unpin, listPins: node.listPins },
    graph,
    features,
    now: network.now
  })
  const inbox = createMemoryInbox({
    file: path.join(dir, 'inbox.json'),
    createMemory: graph.createMemory,
    updateMemory: graph.updateMemory,
    deleteMemory: graph.deleteMemory,
    memoryExists: async (id) => graph.memories.has(id),
    isAvailable: graph.isAvailable,
    beforeApprove: { record: checkApprovable(records, graph) },
    afterCreate: { record: (item, memory) => withLock(PIN_AND_STORE_LOCK, () => pointApproved(records)(item, memory)) }
  })
  let mirror = null
  const importer = createRecordImporter({
    store,
    ipfs: { getBlock: node.get, pinCid: node.pin, unpin: node.unpin, pinnedCids: node.pinned },
    records,
    inbox,
    graph,
    notify,
    features,
    isBlocked: (address) => mirror.isBlocked(address),
    now: network.now
  })
  mirror = createRecordMirror({
    store,
    ipfs: { getBlock: node.get, pinCid: node.pin, unpin: node.unpin, addRecord: node.add, pinnedCids: node.pinned },
    peers: { list: () => peers, known: () => peers.map((p) => p.serverId) },
    fetchPeer: (peer, requestPath) => network.request(peer.serverId, requestPath),
    applyMirrored: (cid, options) => importer.applyMirrored(cid, options),
    lineageOf: records.lineageOf,
    rootsInUse: async (roots) => new Set((await graph.memoriesOfRoots(roots)).keys()),
    notify,
    features,
    claimOwn: (cid) => records.claimOwnRecords({ cid }),
    file: path.join(dir, 'record-mirror.json'),
    now: network.now
  })
  network.servers.set(name, records)

  const trust = (other) => peers.push({ serverId: other, trustLevel: 'trusted', endpoint: `https://${other}.example`, customName: other })
  const write = (id, text) => graph.write(id, {
    content: { text, context: 'Seen at the loom.', impact: '', significance: 'normal' },
    category: 'emergence',
    tags: ['loom'],
    importance: 0.5,
    timestamp: '2026-12-12T09:00:00.000Z'
  })
  const edit = (id, text) => { graph.memories.get(id).content.text = text }
  const memory = (id) => graph.memories.get(id)
  const imported = () => [...graph.memories.values()].filter((m) => m.source === 'record')
  const pending = async () => (await inbox.list()).items
  return { name, author, dir, node: network.nodes.get(name), store, graph, records, inbox, importer, mirror, notified, trust, write, edit, memory, imported, pending }
}

const sameBytes = async (a, b, cid) => assert.deepEqual((await a.store.get(cid)).bytes, (await b.store.get(cid)).bytes)

test('a record published on one server is mirrored, imported, corrected and withdrawn on another', async (t) => {
  t.mock.method(console, 'log', () => {})
  const network = createNetwork()
  const a = createServer(t, network, 'void-a', 3)
  const b = createServer(t, network, 'void-b', 5)
  b.trust('void-a')

  // A publishes a shared memory, then corrects it
  a.write('mem_loom', 'The loom holds every thread.')
  const published = await a.records.publishMemory('mem_loom')
  const root = published.cid
  assert.equal(verifyRecord((await a.store.get(root)).bytes, root).ok, true)
  assert.ok(a.node.pins.has(root), 'the publisher pins its record')
  a.edit('mem_loom', 'The loom holds every thread it is given.')
  const first = await a.records.patchMemory('mem_loom', { note: 'Clearer wording.' })
  assert.equal(a.memory('mem_loom').record.head, first.cid)

  // B mirrors A: both records, the same bytes, pinned on B's node, and nothing reaches B's graph or inbox
  const run = await b.mirror.runOnce()
  assert.deepEqual(run.peers.map((p) => [p.serverId, p.result, p.stored]), [['void-a', 'ok', 2]])
  for (const cid of [root, first.cid]) {
    await sameBytes(a, b, cid)
    assert.ok(b.node.pins.has(cid), `B pins ${cid}`)
  }
  assert.deepEqual((await b.mirror.authors({ limit: 10 })).map((x) => [x.author, x.count]), [[a.author, 2]])
  assert.equal(b.graph.memories.size, 0)
  assert.deepEqual(await b.pending(), [])

  // Both servers read the same history; only A calls it its own
  const historyA = await a.records.history(root)
  const historyB = await b.records.history(root)
  assert.equal(historyA.own, true)
  assert.equal(historyB.own, false)
  for (const h of [historyA, historyB]) {
    assert.equal(h.author, a.author)
    assert.equal(h.head, first.cid)
    assert.deepEqual(h.versions.map((v) => v.cid), [root, first.cid])
    assert.equal(h.withdrawn, null)
  }

  // B's owner reviews the record: the current version waits in the inbox as an untrusted record item
  const review = await b.importer.importByCid(root)
  assert.equal(review.outcome, 'held')
  const [proposal] = await b.pending()
  assert.equal(proposal.kind, 'record')
  assert.equal(proposal.proposed.text, 'The loom holds every thread it is given.')
  assert.equal(proposal.source.author, a.author)
  await b.inbox.approve(proposal.id)
  const [copy] = b.imported()
  assert.equal(copy.content.text, 'The loom holds every thread it is given.')
  assert.equal(copy.record.root, root)
  assert.equal(copy.record.head, first.cid)
  assert.equal(copy.record.author, a.author)

  // B cannot publish or patch what it imported as its own
  await assert.rejects(b.records.publishMemory(copy.id), (e) => e.status === 409)
  await assert.rejects(b.records.patchMemory(copy.id), (e) => e.status === 409)

  // A corrects again: B's next mirror run holds the correction for review, and approving it changes B's memory
  a.edit('mem_loom', 'The loom holds every thread it is given, and lets none go.')
  const second = await a.records.patchMemory('mem_loom')
  const corrected = await b.mirror.runOnce()
  assert.deepEqual(corrected.peers.map((p) => [p.stored, p.acted]), [[1, 1]])
  const [correction] = await b.pending()
  assert.equal(correction.source.memoryId, copy.id)
  assert.equal(correction.previous.text, 'The loom holds every thread it is given.')
  assert.equal(correction.proposed.text, 'The loom holds every thread it is given, and lets none go.')
  assert.equal(b.memory(copy.id).content.text, 'The loom holds every thread it is given.', 'nothing changes before the owner approves')
  await b.inbox.approve(correction.id)
  assert.equal(b.memory(copy.id).content.text, 'The loom holds every thread it is given, and lets none go.')
  assert.equal(b.memory(copy.id).record.head, second.cid)
  assert.equal(b.imported().length, 1, 'a correction changes the imported memory, it does not add one')

  // A withdraws: B's next run marks the imported memory withdrawn and tells the owner once; nothing is deleted
  const withdrawal = await a.records.withdraw(root, { note: 'Superseded.' })
  assert.equal(a.memory('mem_loom').record.withdrawnAt, withdrawal.record.createdAt)
  await b.mirror.runOnce()
  assert.equal(b.memory(copy.id).record.withdrawnAt, withdrawal.record.createdAt)
  assert.equal(b.memory(copy.id).content.text, 'The loom holds every thread it is given, and lets none go.')
  assert.deepEqual(b.notified.map((n) => [n.title, n.body]), [['A record you imported was withdrawn', 'Superseded.']])
  await b.mirror.runOnce()
  assert.equal(b.notified.length, 1, 'a later run does not tell the owner again')

  // Withdrawal is final on both servers, and both keep the whole history
  for (const server of [a, b]) {
    const h = await server.records.history(root)
    assert.equal(h.withdrawn.cid, withdrawal.cid)
    assert.equal(h.withdrawn.note, 'Superseded.')
    assert.deepEqual(h.versions.map((v) => v.cid), [root, first.cid, second.cid])
  }
  a.edit('mem_loom', 'One more try.')
  await assert.rejects(a.records.patchMemory('mem_loom'), (e) => e.status === 409 && /withdrawn/.test(e.message))
  await assert.rejects(b.importer.importByCid(root), (e) => e.status === 409 && /withdrawn/.test(e.message))
})

test('a note written on the mirroring server reaches the publisher\'s history with its own author', async (t) => {
  t.mock.method(console, 'log', () => {})
  const network = createNetwork()
  const a = createServer(t, network, 'void-a', 3)
  const b = createServer(t, network, 'void-b', 5)
  a.trust('void-b')
  b.trust('void-a')

  a.write('mem_loom', 'The loom holds every thread.')
  const { cid: root } = await a.records.publishMemory('mem_loom')
  await b.mirror.runOnce()
  const note = await b.records.annotate(root, { note: 'Seen the same at our loom.' })

  const back = await a.mirror.runOnce()
  assert.deepEqual(back.peers.map((p) => [p.serverId, p.stored]), [['void-b', 1]])
  const [annotation] = (await a.records.history(root)).annotations
  assert.equal(annotation.cid, note.cid)
  assert.equal(annotation.author, b.author)
  assert.equal(annotation.note, 'Seen the same at our loom.')
  // Each server still serves only its own records to peers
  assert.deepEqual((await a.records.ownHeads()).map((h) => h.author), [a.author])
  assert.deepEqual((await b.records.ownHeads()).map((h) => h.author), [b.author])
})

test('when the IPFS nodes cannot reach each other the mirror takes the bytes from the peer route', async (t) => {
  t.mock.method(console, 'log', () => {})
  const network = createNetwork()
  const a = createServer(t, network, 'void-a', 3)
  const b = createServer(t, network, 'void-b', 5)
  b.trust('void-a')
  a.write('mem_loom', 'The loom holds every thread.')
  const { cid: root } = await a.records.publishMemory('mem_loom')
  a.node.online = false // the node still holds its blocks; no other node can fetch them

  const run = await b.mirror.runOnce()
  assert.deepEqual(run.peers.map((p) => [p.result, p.stored]), [['ok', 1]])
  await sameBytes(a, b, root)
  assert.ok(b.node.blocks.has(root) && b.node.pins.has(root), 'the route\'s bytes are added to B\'s node and pinned')
})

test('a record outlives the server that published it only where another server kept a copy', async (t) => {
  t.mock.method(console, 'log', () => {})
  const network = createNetwork()
  const a = createServer(t, network, 'void-a', 3)
  const b = createServer(t, network, 'void-b', 5)
  const c = createServer(t, network, 'void-c', 7)
  b.trust('void-a')

  a.write('mem_kept', 'Mirrored before the loss.')
  const { cid: kept } = await a.records.publishMemory('mem_kept')
  await b.mirror.runOnce()
  a.write('mem_lost', 'Published after the last mirror run.')
  const { cid: lost } = await a.records.publishMemory('mem_lost')

  network.leave('void-a')

  // C, which never knew A, imports the mirrored record from B's node and verifies it against A's key
  const review = await c.importer.importByCid(kept)
  assert.equal(review.outcome, 'held')
  const [item] = await c.pending()
  assert.equal(item.source.author, a.author)
  assert.equal(item.proposed.text, 'Mirrored before the loss.')
  // The one no other server held is gone with A: nothing in the app can bring it back
  await assert.rejects(c.importer.importByCid(lost), (e) => e.status === 502)
  // B's mirror finds A unreachable and keeps what it has
  const run = await b.mirror.runOnce()
  assert.equal(run.peers[0].result, 'error')
  assert.equal(await b.store.has(kept), true)
  assert.ok(b.node.pins.has(kept))
})
