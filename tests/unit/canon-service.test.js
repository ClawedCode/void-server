// Canon service (ADR 0028) on two servers with stubbed IPFS, peers, importer and graph: stewards sign and hand over,
// proposals travel by CID, subscriptions bring records in under the canon's scope and unsubscribing only leaves recall.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { createCanonService, applyProposals } = require('../../server/services/federation/canons/canon-service')
const { createCanonStore } = require('../../server/services/federation/canons/canon-store')
const { setBurnWeightSource } = require('../../server/services/federation/canons/canon-weights')
const { cidOf } = require('../../server/services/federation/records/record-format')

const keyOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { key: bs58.encode(publicKey), secretKey }
}
const rec = (n) => cidOf(Buffer.from(`record ${n}`))

// One server: its own data dir, wallet keys, IPFS blocks (shared between servers when `network` is given), peers
// (other servers reached through their peer routes), a recording importer and an in-memory graph
function server(t, { keys, network = null, name = 'server', limits }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `canon-${name}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const byKey = new Map(keys.map((k) => [k.key, k]))
  const blocks = network ?? new Map()
  const features = new Set(['wallet', 'federation', 'ipfs'])
  const peers = []
  const imports = []
  const memories = [] // { id, scope, root, removedAt }
  const outcomes = new Map() // record cid -> outcome the importer answers
  let tick = 0
  const service = createCanonService({
    store: createCanonStore({ dir: path.join(dir, 'canons') }),
    file: path.join(dir, 'canon-subscriptions.json'),
    wallet: {
      author: () => keys[0]?.key ?? null,
      holds: (key) => byKey.has(key),
      sign: (author, message) => bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf-8'), byKey.get(author).secretKey))
    },
    ipfs: {
      getBlock: async (cid) => {
        if (!blocks.has(cid)) throw new Error('not found')
        return blocks.get(cid)
      },
      addDoc: async (bytes, cid) => {
        blocks.set(cid, bytes)
        return cid
      }
    },
    peers: { list: () => peers },
    fetchPeer: async (peer, p, options) => {
      const docs = p.match(/^\/api\/federation\/canons\/([^/]+)\/docs\?offset=(\d+)$/)
      if (docs) return { ok: true, status: 200, data: { success: true, ...(await peer.service.docsFor(docs[1], Number(docs[2]))) } }
      const one = p.match(/^\/api\/federation\/canons\/doc\/([^/]+)$/)
      const bytes = one ? await peer.service.docBytes(one[1]) : null
      return bytes && options.raw ? { ok: true, status: 200, bytes } : { ok: false, status: 404 }
    },
    importer: {
      importForCanon: async (cid, options) => {
        imports.push({ cid, ...options })
        const outcome = outcomes.get(cid) ?? 'held'
        if (outcome instanceof Error) throw outcome
        if (outcome === 'accepted') memories.push({ id: `mem_${memories.length}`, scope: `canon:${options.canon}`, root: cid, removedAt: null })
        return { cid, outcome, ...(outcome === 'held' && { inboxId: `inbox_${cid.slice(-16)}` }) }
      }
    },
    graph: {
      isAvailable: async () => true,
      canonMemories: async (scope) => memories.filter((m) => m.scope === scope).map(({ id, root, removedAt }) => ({ id, root, removedAt })),
      setCanonRemoved: async (scope, roots, at) => {
        for (const m of memories) if (m.scope === scope && roots.includes(m.root)) m.removedAt = at
      }
    },
    features: { isEnabled: (id) => features.has(id) },
    now: () => new Date(Date.UTC(2026, 11, 13, 0, 0, tick++)),
    limits
  })
  return { service, blocks, features, peers, imports, memories, outcomes, serverId: name, endpoint: `http://${name}.test` }
}
const peerOf = (s) => ({ serverId: s.serverId, trustLevel: 'trusted', endpoint: s.endpoint, service: s.service })
const rejectsWith = (promise, status, pattern) => assert.rejects(promise, (e) => e.status === status && (!pattern || pattern.test(e.message)))

// Subscribes the way the owner does in the UI: the first answer proposes a version, which the owner confirms
const subscribeConfirmed = async (service, cid, options = {}) => {
  const proposal = await service.subscribe(cid, options)
  assert.equal(proposal.confirm, true, 'a first subscription asks the owner to confirm a version')
  return service.subscribe(cid, { ...options, head: proposal.proposed.cid })
}

const [a, b] = [keyOf(21), keyOf(22)]

test('a steward creates a canon; one steward and threshold 1 makes it current at once', async (t) => {
  const s = server(t, { keys: [a] })
  const { cid } = await s.service.createCanon({ name: 'The Loom', records: [rec(1), rec(2)] })
  const view = await s.service.view(cid)
  assert.equal(view.head, cid)
  assert.equal(view.seq, 1)
  assert.deepEqual(view.stewards, [a.key])
  assert.equal(view.steward, true)
  assert.equal(view.scope, `canon:${cid}`)
  assert.ok(s.blocks.has(cid), 'offered to IPFS')
  const listed = await s.service.list()
  assert.equal(listed.available, true)
  assert.deepEqual(listed.canons.map((x) => x.canon), [cid])
})

test('signing needs the wallet; the creator must be a steward; bad fields are 400', async (t) => {
  const s = server(t, { keys: [a] })
  s.features.delete('wallet')
  await rejectsWith(s.service.createCanon({ name: 'x' }), 409, /wallet feature is off/)
  s.features.add('wallet')
  await rejectsWith(s.service.createCanon({ name: 'x', stewards: [b.key] }), 400, /include your own key/)
  await rejectsWith(s.service.createCanon({ name: '' }), 400, /Invalid canon: name/)
  await rejectsWith(s.service.createCanon({ name: 'x', records: ['nope'] }), 400, /record CIDs/)
  await rejectsWith(s.service.createCanon({ name: 'x', threshold: 2 }), 400, /threshold/)
})

test('only a steward drafts the next version, and only when something changes', async (t) => {
  const s = server(t, { keys: [a] })
  const { cid } = await s.service.createCanon({ name: 'Loom', records: [rec(1)] })
  await rejectsWith(s.service.draftVersion(cid, {}), 400, /Nothing changes/)
  const outsider = server(t, { keys: [b], network: s.blocks })
  await outsider.service.importDoc(cid)
  await rejectsWith(outsider.service.draftVersion(cid, { records: [] }), 409, /Choose the version/)
  await outsider.service.follow(cid, cid)
  await rejectsWith(outsider.service.draftVersion(cid, { records: [] }), 403, /Only a steward/)
  const v2 = await s.service.draftVersion(cid, { records: [rec(1), rec(3)], note: 'adds 3' })
  assert.equal(v2.doc.seq, 2)
  assert.equal((await s.service.view(cid)).head, v2.cid)
})

test('a proposal travels by CID and the steward accepts it in the next version', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const disciple = server(t, { keys: [b], name: 'disciple', network: steward.blocks })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1)] })
  await disciple.service.importDoc(canon)
  await disciple.service.follow(canon, canon)
  await rejectsWith(disciple.service.propose(canon, { add: [rec(1)] }), 400, /Already in the canon/)
  await rejectsWith(disciple.service.propose(canon, { remove: [rec(9)] }), 400, /Not in the canon/)
  const proposal = await disciple.service.propose(canon, { add: [rec(4)], note: 'this one holds' })

  // The steward fetches the proposal by its CID (from IPFS here)
  const imported = await steward.service.importDoc(proposal.cid)
  assert.deepEqual(imported, { cid: proposal.cid, kind: 'propose', canon })
  let view = await steward.service.view(canon)
  assert.equal(view.openProposals, 1)
  assert.equal(view.proposals[0].weights.support.value, 1)

  const v2 = await steward.service.draftVersion(canon, { accepts: [proposal.cid] })
  assert.deepEqual(v2.doc.records, [rec(1), rec(4)])
  assert.deepEqual(v2.doc.accepts, [proposal.cid])
  view = await steward.service.view(canon)
  assert.equal(view.proposals[0].status, 'accepted')
  await rejectsWith(steward.service.draftVersion(canon, { accepts: [proposal.cid] }), 400, /already accepted/)
})

test('m-of-n: a second steward approves through a peer, and stewardship widens by the same rule', async (t) => {
  const first = server(t, { keys: [a], name: 'first' })
  const second = server(t, { keys: [b], name: 'second' })
  first.peers.push(peerOf(second))
  second.peers.push(peerOf(first))

  // Early stewardship: one key
  const { cid: canon } = await first.service.createCanon({ name: 'Loom', records: [rec(1)] })
  // Hand over to two stewards, both needed from now on
  await first.service.draftVersion(canon, { stewards: [a.key, b.key], threshold: 2 })
  const v3 = await first.service.draftVersion(canon, { records: [rec(1), rec(2)] })
  let view = await first.service.view(canon)
  assert.equal(view.seq, 2)
  assert.equal(view.pending, 1)
  await rejectsWith(first.service.approveVersion(canon, v3.cid), 409, /already signed/)
  await rejectsWith(first.service.draftVersion(canon, { records: [] }), 409, /already signed version/)

  // The second steward fetches the canon from the first server's peer route (no IPFS here) and approves
  second.features.delete('ipfs')
  await subscribeConfirmed(second.service, canon)
  const approval = await second.service.approveVersion(canon, v3.cid)
  assert.match(approval.cid, /^bafkrei/)
  assert.equal((await second.service.view(canon)).head, v3.cid)

  // The first server learns of the approval from its peer and agrees
  await first.service.syncCanon(canon)
  view = await first.service.view(canon)
  assert.equal(view.head, v3.cid)
  assert.deepEqual(view.versions.find((v) => v.cid === v3.cid).signers, [a.key, b.key].sort())
})

test('a genesis with a higher threshold waits for its co-stewards', async (t) => {
  const first = server(t, { keys: [a], name: 'first' })
  const second = server(t, { keys: [b], name: 'second', network: first.blocks })
  const { cid: canon } = await first.service.createCanon({ name: 'Council', stewards: [a.key, b.key], threshold: 2, records: [rec(1)] })
  assert.equal((await first.service.view(canon)).head, null)
  await rejectsWith(first.service.propose(canon, { add: [rec(2)] }), 409, /no version that its stewards signed/)
  await second.service.importDoc(canon)
  await second.service.approveVersion(canon, canon)
  assert.equal((await second.service.view(canon)).head, canon)
})

test('subscribing brings records in under the canon scope, settles outcomes and retries failures', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader', network: steward.blocks })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1), rec(2), rec(3)] })
  reader.outcomes.set(rec(1), 'local')
  reader.outcomes.set(rec(2), Object.assign(new Error('Could not fetch'), { status: 502 }))
  const { sync } = await subscribeConfirmed(reader.service, canon)
  assert.deepEqual(reader.imports.map((i) => [i.cid, i.canon, i.name, i.auto]), [[rec(1), canon, 'Loom', false], [rec(2), canon, 'Loom', false], [rec(3), canon, 'Loom', false]])
  assert.deepEqual(sync.imported.map((r) => r.outcome), ['local', 'error', 'held'])
  assert.deepEqual(await reader.service.recallScopes(), [`canon:${canon}`])

  // Next sync: the local one is settled, the failed and the held ones are tried again
  reader.imports.length = 0
  reader.outcomes.set(rec(2), 'accepted')
  await reader.service.syncCanon(canon)
  assert.deepEqual(reader.imports.map((i) => i.cid), [rec(2), rec(3)])
  const view = await reader.service.view(canon)
  assert.equal(view.subscription.active, true)
  assert.equal(view.entries[rec(1)].outcome, 'local')
  assert.equal(view.entries[rec(2)].outcome, 'accepted')

  // A record with a memory in the canon scope is not asked for again
  reader.imports.length = 0
  await reader.service.syncCanon(canon)
  assert.deepEqual(reader.imports.map((i) => i.cid), [rec(3)])
})

test('auto mode is the owner\'s choice per subscription', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader', network: steward.blocks })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1)] })
  await rejectsWith(reader.service.subscribe(canon, { mode: 'trust-everything' }), 400, /mode/)
  await subscribeConfirmed(reader.service, canon, { mode: 'auto' })
  assert.equal(reader.imports[0].auto, true)
  await reader.service.setMode(canon, 'review')
  assert.equal((await reader.service.view(canon)).subscription.mode, 'review')
})

test('a record the canon drops leaves recall, comes back when re-added, and nothing is deleted', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader' })
  reader.peers.push(peerOf(steward))
  reader.features.delete('ipfs')
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1), rec(2)] })
  reader.outcomes.set(rec(1), 'accepted')
  reader.outcomes.set(rec(2), 'accepted')
  await subscribeConfirmed(reader.service, canon)
  assert.equal(reader.memories.length, 2)

  await steward.service.draftVersion(canon, { records: [rec(2)] })
  const removed = await reader.service.syncCanon(canon)
  assert.equal(removed.removed, 1)
  assert.ok(reader.memories.find((m) => m.root === rec(1)).removedAt)
  assert.equal(reader.memories.length, 2)

  await steward.service.draftVersion(canon, { records: [rec(2), rec(1)] })
  const back = await reader.service.syncCanon(canon)
  assert.equal(back.restored, 1)
  assert.equal(reader.memories.find((m) => m.root === rec(1)).removedAt, null)
})

test('unsubscribing only takes the scope out of recall; history and memories stay', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader', network: steward.blocks })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1)] })
  reader.outcomes.set(rec(1), 'accepted')
  await subscribeConfirmed(reader.service, canon)
  await reader.service.unsubscribe(canon)
  assert.deepEqual(await reader.service.recallScopes(), [])
  assert.equal(reader.memories.length, 1)
  const view = await reader.service.view(canon)
  assert.equal(view.subscription.active, false)
  assert.deepEqual(view.history.map((h) => h.action), ['subscribe', 'unsubscribe'])
  await rejectsWith(reader.service.unsubscribe(canon), 404)
  // Unsubscribed: a sync fetches documents but imports nothing
  reader.imports.length = 0
  await reader.service.syncCanon(canon)
  assert.deepEqual(reader.imports, [])
  // Subscribing again keeps the pin: no confirmation asked
  const again = await reader.service.subscribe(canon)
  assert.equal(again.checkpoint, canon)
  assert.deepEqual(await reader.service.recallScopes(), [`canon:${canon}`])
})

test('at most eight canons are subscribed at once', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader', network: steward.blocks })
  const canons = []
  for (let i = 0; i < 9; i++) canons.push((await steward.service.createCanon({ name: `Canon ${i}`, records: [] })).cid)
  for (const canon of canons.slice(0, 8)) await subscribeConfirmed(reader.service, canon)
  await rejectsWith(reader.service.subscribe(canons[8], { head: canons[8] }), 409, /At most 8/)
})

test('a document that does not verify, or cannot be found, is refused', async (t) => {
  const s = server(t, { keys: [a] })
  const junk = Buffer.from('not a canon')
  s.blocks.set(cidOf(junk), junk)
  await rejectsWith(s.service.importDoc(cidOf(junk)), 400, /Not a valid canon document/)
  await rejectsWith(s.service.importDoc(rec(77)), 502, /Could not fetch/)
  await rejectsWith(s.service.importDoc('nope'), 400, /Not a canon document CID/)
  await rejectsWith(s.service.view(rec(77)), 404)
})

test('the peer routes serve held documents only', async (t) => {
  const s = server(t, { keys: [a] })
  const { cid, doc } = await s.service.createCanon({ name: 'Loom', records: [] })
  assert.deepEqual(await s.service.docsFor(cid), { docs: [cid], next: null })
  assert.deepEqual(JSON.parse((await s.service.docBytes(cid)).toString()), doc)
  assert.equal(await s.service.docBytes(rec(5)), null)
  assert.deepEqual(await s.service.docsFor('../etc'), { docs: [], next: null })
})

test('proposal weights are pluggable: a burn source adds verified burns of the records a proposal adds', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [] })
  await steward.service.propose(canon, { add: [rec(1), rec(2)] })
  setBurnWeightSource(async (cid) => (cid === rec(1) ? { verified: true, amount: 1000, txs: ['tx1'] } : { verified: false, amount: 50, txs: ['tx2'] }))
  t.after(() => setBurnWeightSource(null))
  const [proposal] = (await steward.service.view(canon)).proposals
  assert.deepEqual(proposal.weights.burn, { value: 1000, detail: { txs: 1 } })
  assert.deepEqual((await steward.service.list()).weighers.map((w) => w.id), ['support', 'burn'])
})

test('applyProposals removes, then appends in order without repeats', () => {
  assert.deepEqual(applyProposals([rec(1), rec(2)], [{ add: [rec(3), rec(1)], remove: [rec(2)] }, { add: [rec(3)], remove: [] }]), [rec(1), rec(3)])
})

test('sync without federation is refused', async (t) => {
  const s = server(t, { keys: [a] })
  const { cid } = await s.service.createCanon({ name: 'Loom', records: [] })
  s.features.delete('federation')
  await rejectsWith(s.service.syncCanon(cid), 409, /federation feature is off/)
})

// ---- forks, pins and admission ----

const { buildCanonDoc } = require('../../server/services/federation/canons/canon-format')
// A canon document signed outside any server and published to `blocks` (the shared IPFS stub)
const published = (blocks, key, fields, createdAt = '2026-12-13T00:00:00.000Z') => {
  const built = buildCanonDoc({ author: key.key, createdAt, ...fields }, (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), key.secretKey)))
  blocks.set(built.cid, built.bytes)
  return built
}

test('a retired steward can neither roll back nor freeze a subscribed canon; a fork ahead waits for the owner', async (t) => {
  const [founder, c, d] = [keyOf(31), keyOf(32), keyOf(33)]
  const blocks = new Map()
  const reader = server(t, { keys: [], name: 'reader', network: blocks })
  const g = published(blocks, founder, { kind: 'version', seq: 1, prev: null, name: 'Loom', stewards: [founder.key], threshold: 1, records: [rec(1), rec(2)], accepts: [] })
  const handover = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: [b.key, c.key, d.key].sort(), threshold: 2, records: [rec(1), rec(2)], accepts: [] })
  let prev = handover
  const approvals = []
  for (let i = 0; i < 20; i++) {
    prev = published(blocks, b, { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Loom', stewards: handover.doc.stewards, threshold: 2, records: [rec(1), rec(2), rec(100 + i)], accepts: [] })
    approvals.push(published(blocks, c, { kind: 'approve', canon: g.cid, target: prev.cid }))
  }
  for (const approval of approvals) await reader.service.importDoc(approval.cid)
  for (const r of [rec(1), rec(2), rec(119)]) reader.outcomes.set(r, 'accepted')
  const proposal = await reader.service.subscribe(g.cid)
  assert.equal(proposal.proposed.seq, 22, 'the owner is shown the version to confirm')
  assert.equal(proposal.forked, false)
  const { checkpoint } = await reader.service.subscribe(g.cid, { head: proposal.proposed.cid })
  assert.equal(checkpoint, prev.cid)
  assert.equal(reader.memories.length, 3)

  // The founder's key, retired since the hand-over, signs another seq 2: itself sole steward, no records. A
  // subscriber pinned after it does not even keep it, and goes on following the stewards
  const rollback = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: [founder.key], threshold: 1, records: [], accepts: [] }, '2026-12-13T00:01:00.000Z')
  await rejectsWith(reader.service.importDoc(rollback.cid), 400, /does not follow the version this server follows/)
  const v23 = published(blocks, b, { kind: 'version', canon: g.cid, seq: 23, prev: prev.cid, name: 'Loom', stewards: handover.doc.stewards, threshold: 2, records: [rec(1), rec(2), rec(119), rec(120)], accepts: [] })
  await reader.service.importDoc(published(blocks, d, { kind: 'approve', canon: g.cid, target: v23.cid }).cid)
  const sync = await reader.service.syncCanon(g.cid)
  assert.equal(sync.head, v23.cid, 'the next version is followed without asking')
  assert.equal(sync.forked, false)
  assert.ok(reader.memories.every((m) => !m.removedAt), 'no record leaves recall')

  // A date from the future is refused outright
  const future = published(blocks, b, { kind: 'version', canon: g.cid, seq: 24, prev: v23.cid, name: 'Loom', stewards: handover.doc.stewards, threshold: 2, records: [], accepts: [] }, '9999-12-31T23:59:59.999Z')
  await rejectsWith(reader.service.importDoc(future.cid), 400, /dated in the future/)

  // Two stewards sign conflicting successors of v23: a fork ahead of the pin holds the canon until the owner chooses
  const x = published(blocks, b, { kind: 'version', canon: g.cid, seq: 24, prev: v23.cid, name: 'Loom', stewards: handover.doc.stewards, threshold: 2, records: [], accepts: [] })
  const y = published(blocks, c, { kind: 'version', canon: g.cid, seq: 24, prev: v23.cid, name: 'Loom', stewards: handover.doc.stewards, threshold: 2, records: [rec(1)], accepts: [] })
  await reader.service.importDoc(published(blocks, d, { kind: 'approve', canon: g.cid, target: x.cid }).cid)
  await reader.service.importDoc(published(blocks, d, { kind: 'approve', canon: g.cid, target: y.cid }).cid)
  const held = await reader.service.syncCanon(g.cid)
  assert.equal(held.head, v23.cid)
  assert.equal(held.forked, true)
  assert.equal(held.removed, 0)
  let view = await reader.service.view(g.cid)
  assert.match(view.subscription.error, /Forked: following version 23/)
  assert.deepEqual(view.forkPoints[0].branches.map((br) => br.cid).sort(), [x.cid, y.cid].sort())
  assert.deepEqual(view.forkPoints[0].branches.find((br) => br.cid === y.cid).signers, [c.key, d.key].sort())

  // The owner follows one branch: its records apply, and versions after it are followed again on their own
  await reader.service.follow(g.cid, x.cid)
  view = await reader.service.view(g.cid)
  assert.equal(view.head, x.cid)
  assert.equal(view.forked, false)
  assert.ok(reader.memories.every((m) => m.removedAt), 'the followed branch lists no records')
  assert.deepEqual(view.history.map((h) => h.action), ['subscribe', 'follow'])
  const x25 = published(blocks, b, { kind: 'version', canon: g.cid, seq: 25, prev: x.cid, name: 'Loom', stewards: handover.doc.stewards, threshold: 2, records: [rec(1), rec(2)], accepts: [] })
  await reader.service.importDoc(published(blocks, c, { kind: 'approve', canon: g.cid, target: x25.cid }).cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, x25.cid)
  assert.equal(reader.memories.filter((m) => !m.removedAt).length, 2)
  await rejectsWith(reader.service.follow(g.cid, rec(5)), 502)
})

test('documents are kept only for their own canon, signed by stewards of the version before', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader' })
  reader.features.delete('ipfs')
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1)] })
  const { cid: other } = await steward.service.createCanon({ name: 'Other', records: [] })
  // A peer that lists another canon's genesis among this canon's documents
  reader.peers.push({ ...peerOf(steward), service: { ...steward.service, docsFor: async (c, offset) => (offset ? { docs: [], next: null } : { docs: [c, other], next: null }) } })
  await reader.service.importDoc(canon)
  await reader.service.syncCanon(canon)
  await rejectsWith(reader.service.view(other), 404)

  // A version by a key that is not a steward of the version it follows is not kept
  const stranger = published(steward.blocks, b, { kind: 'version', canon, seq: 2, prev: canon, name: 'Loom', stewards: [b.key], threshold: 1, records: [], accepts: [] })
  reader.features.add('ipfs')
  reader.blocks.set(stranger.cid, steward.blocks.get(stranger.cid))
  await rejectsWith(reader.service.importDoc(stranger.cid), 400, /not a steward/)
})

test('peer sync pages through the CID list', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader' })
  reader.features.delete('ipfs')
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1)] })
  const proposal = await steward.service.propose(canon, { add: [rec(2)] })
  const pages = []
  reader.peers.push({ ...peerOf(steward), service: { ...steward.service, docsFor: async (c, offset) => {
    pages.push(offset)
    return offset === 0 ? { docs: [canon], next: 1000 } : { docs: [proposal.cid], next: null }
  } } })
  await reader.service.importDoc(canon)
  await reader.service.syncCanon(canon)
  assert.deepEqual(pages, [0, 1000])
  assert.equal((await reader.service.view(canon)).proposals.length, 1)
})

test('open proposals are capped per author, the oldest dropped first', async (t) => {
  const s = server(t, { keys: [a] })
  const { cid: canon } = await s.service.createCanon({ name: 'Loom', records: [rec(1)] })
  const signed = []
  for (let i = 0; i < 21; i++) signed.push((await s.service.propose(canon, { add: [rec(200 + i)] })).cid)
  const view = await s.service.view(canon)
  assert.equal(view.proposals.length, 20)
  assert.ok(!view.proposals.some((p) => p.cid === signed[0]), 'the oldest went')
  assert.equal(await s.service.docBytes(signed[0]), null)
})

// ---- caps and floods ----

// A canon handed from `founder` to stewards b and c (1 of 2), followed by a reader pinned at the hand-over
const handedOver = async (t, limits) => {
  const founder = keyOf(41)
  const c = keyOf(42)
  const blocks = new Map()
  const reader = server(t, { keys: [], name: 'reader', network: blocks, limits })
  const g = published(blocks, founder, { kind: 'version', seq: 1, prev: null, name: 'Loom', stewards: [founder.key], threshold: 1, records: [rec(1)], accepts: [] })
  const h = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 1, records: [rec(1)], accepts: [] })
  await reader.service.importDoc(h.cid)
  await reader.service.subscribe(g.cid, { head: h.cid })
  let n = 0
  const next = (key, prev, fields = {}) => published(blocks, key, { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 1, records: [rec(1), rec(500 + n++)], accepts: [], ...fields })
  return { founder, c, blocks, reader, g, h, next }
}
const heldCount = async (service, canon) => (await service.docsFor(canon)).docs.length

test('flood: an old key\'s siblings before the pin are never stored, and the stewards\' next version still lands', async (t) => {
  const { founder, blocks, reader, g, h, next } = await handedOver(t)
  const before = await heldCount(reader.service, g.cid)
  for (let i = 0; i < 30; i++) {
    const sibling = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: `Mine ${i}`, stewards: [founder.key], threshold: 1, records: [], accepts: [] })
    await rejectsWith(reader.service.importDoc(sibling.cid), 400, /does not follow the version this server follows/)
  }
  assert.equal(await heldCount(reader.service, g.cid), before)
  // Approvals of versions at or before the pin are not stored either
  await rejectsWith(reader.service.importDoc(published(blocks, founder, { kind: 'approve', canon: g.cid, target: h.cid }).cid), 400, /not a steward|at or before/)
  const v3 = next(b, h)
  await reader.service.importDoc(v3.cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, v3.cid)
})

test('approvals are kept once per version and signer, whatever copies arrive', async (t) => {
  const { c, blocks, reader, g, h } = await handedOver(t)
  const pending = published(blocks, b, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  const v4 = published(blocks, b, { kind: 'version', canon: g.cid, seq: 4, prev: pending.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  await reader.service.importDoc(v4.cid)
  const before = await heldCount(reader.service, g.cid)
  for (let i = 0; i < 10; i++) {
    const copy = published(blocks, c, { kind: 'approve', canon: g.cid, target: v4.cid, note: `copy ${i}` }, `2026-12-13T00:00:0${i}.000Z`)
    await reader.service.importDoc(copy.cid)
  }
  assert.equal(await heldCount(reader.service, g.cid), before + 1, 'one approval by c of v4, however many copies')
})

test('per-signer caps count only documents after the pin: one key cannot crowd out another, and an honest canon goes on', async (t) => {
  const { c, blocks, reader, g, h, next } = await handedOver(t, { perSigner: 3 })
  // b signs three successors of the hand-over that wait (threshold raised to 2 by the first), then a fourth is refused
  const raise = next(b, h, { threshold: 2 })
  await reader.service.importDoc(raise.cid)
  const waiting = [next(b, raise, { threshold: 2 }), next(b, raise, { threshold: 2 })]
  for (const v of waiting) await reader.service.importDoc(v.cid)
  await rejectsWith(reader.service.importDoc(next(b, raise, { threshold: 2 }).cid), 409, /already signed 3 versions/)
  // c is not crowded out by b's flood
  const fromC = next(c, raise, { threshold: 2 })
  await reader.service.importDoc(fromC.cid)
  // Approvals by c: three, then refused
  for (const v of [...waiting, fromC].slice(0, 2)) await reader.service.importDoc(published(blocks, c, { kind: 'approve', canon: g.cid, target: v.cid }).cid)
  await reader.service.importDoc(published(blocks, c, { kind: 'approve', canon: g.cid, target: raise.cid }).cid)
  await rejectsWith(reader.service.importDoc(published(blocks, c, { kind: 'approve', canon: g.cid, target: fromC.cid }).cid), 409, /already signed 3 approvals/)
})

test('an honest canon is never capped: the pin advances and the history behind it is pruned', async (t) => {
  const { founder, blocks, reader, g, h, next } = await handedOver(t, { perSigner: 3 })
  let prev = h
  for (let i = 0; i < 8; i++) {
    prev = next(b, prev)
    await reader.service.importDoc(prev.cid)
    assert.equal((await reader.service.syncCanon(g.cid)).head, prev.cid)
  }
  assert.equal((await reader.service.view(g.cid)).seq, 10)
  // A branch stored before the canon was pinned is pruned once the canon is followed; the accepted line stays
  const early = server(t, { keys: [], name: 'early', network: blocks })
  const side = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Side', stewards: [founder.key], threshold: 1, records: [], accepts: [] })
  await early.service.importDoc(side.cid)
  await early.service.importDoc(prev.cid)
  await early.service.subscribe(g.cid, { head: prev.cid })
  const docs = (await early.service.docsFor(g.cid)).docs
  assert.ok(!docs.includes(side.cid), 'the side branch went')
  assert.ok(docs.includes(h.cid) && docs.includes(g.cid) && docs.includes(prev.cid), 'the accepted line stayed')
})

test('flood: throwaway keys cannot push out proposals of keys with standing', async (t) => {
  const s = server(t, { keys: [a], limits: { openProposals: 3 } })
  const { cid: canon } = await s.service.createCanon({ name: 'Loom', records: [rec(1)] })
  const regular = keyOf(51)
  const target = canon
  // regular has standing: one of its proposals was accepted
  const accepted = published(s.blocks, regular, { kind: 'propose', canon, target, add: [rec(2)], remove: [], note: null })
  await s.service.importDoc(accepted.cid)
  const v2 = await s.service.draftVersion(canon, { accepts: [accepted.cid] })
  const open = published(s.blocks, regular, { kind: 'propose', canon, target: v2.cid, add: [rec(3)], remove: [], note: null })
  await s.service.importDoc(open.cid)
  const own = await s.service.propose(canon, { add: [rec(4)] })
  for (let i = 0; i < 6; i++) {
    const spam = published(s.blocks, keyOf(60 + i), { kind: 'propose', canon, target: v2.cid, add: [rec(700 + i)], remove: [], note: null })
    await s.service.importDoc(spam.cid)
  }
  const left = (await s.service.view(canon)).proposals.filter((p) => p.status === 'open').map((p) => p.cid)
  assert.equal(left.length, 3)
  assert.ok(left.includes(open.cid), 'the regular proposer\'s open proposal stays')
  assert.ok(left.includes(own.cid), 'the steward\'s own proposal stays')
})

// ---- counted parents, pending bounds, refusals per canon, late forks ----

test('only versions after a counted version are stored: an uncounted version names stewards in vain', async (t) => {
  const { c, blocks, reader, g, h } = await handedOver(t)
  // Raise the threshold to two, counted by b alone under the hand-over's threshold of one
  const raise = published(blocks, b, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  await reader.service.importDoc(raise.cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, raise.cid)
  // A minority steward signs a version naming 32 new stewards, with no approval: kept as pending at most
  const crowd = Array.from({ length: 32 }, (_, i) => keyOf(100 + i))
  const grab = published(blocks, b, { kind: 'version', canon: g.cid, seq: 4, prev: raise.cid, name: 'Mine', stewards: crowd.map((k) => k.key).sort(), threshold: 1, records: [], accepts: [] })
  await reader.service.importDoc(grab.cid)
  const before = await heldCount(reader.service, g.cid)
  // None of the new stewards can add anything after it: it does not count
  for (const k of crowd.slice(0, 5)) {
    const more = published(blocks, k, { kind: 'version', canon: g.cid, seq: 5, prev: grab.cid, name: 'More', stewards: [k.key], threshold: 1, records: [], accepts: [] })
    await rejectsWith(reader.service.importDoc(more.cid), 400, /does not follow the version this server follows/)
  }
  assert.equal(await heldCount(reader.service, g.cid), before)
})

test('pending versions are bounded per version followed and in all; the oldest with no approval makes room', async (t) => {
  const { c, blocks, reader, g, h } = await handedOver(t, { pendingPerParent: 2, pendingPerCanon: 3 })
  const raise = published(blocks, b, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  await reader.service.importDoc(raise.cid)
  await reader.service.syncCanon(g.cid)
  const candidate = (key, i) => published(blocks, key, { kind: 'version', canon: g.cid, seq: 4, prev: raise.cid, name: `Candidate ${i}`, stewards: [b.key, c.key].sort(), threshold: 2, records: [rec(800 + i)], accepts: [] }, `2026-12-13T00:00:0${i}.000Z`)
  const first = candidate(b, 0)
  await reader.service.importDoc(first.cid)
  // c approves the first, so it is never the one to go
  await reader.service.importDoc(published(blocks, c, { kind: 'approve', canon: g.cid, target: first.cid }).cid)
  const view = await reader.service.view(g.cid)
  assert.equal(view.forked, false)
  // first counts now (b and c): the head moves on, and pending candidates are counted after it
  assert.equal((await reader.service.syncCanon(g.cid)).head, first.cid)
  const after = (key, i) => published(blocks, key, { kind: 'version', canon: g.cid, seq: 5, prev: first.cid, name: `After ${i}`, stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] }, `2026-12-13T00:00:0${i}.000Z`)
  const pending = [after(b, 1), after(b, 2), after(c, 3)]
  for (const v of pending) await reader.service.importDoc(v.cid)
  const docs = (await reader.service.docsFor(g.cid)).docs
  assert.ok(!docs.includes(pending[0].cid), 'the oldest pending candidate with no approval went')
  assert.ok(docs.includes(pending[1].cid) && docs.includes(pending[2].cid), 'two per version followed')
  // With both remaining pending candidates approved, a new one is refused rather than pushing one out
  await reader.service.importDoc(published(blocks, c, { kind: 'approve', canon: g.cid, target: pending[1].cid }).cid)
  await reader.service.importDoc(published(blocks, b, { kind: 'approve', canon: g.cid, target: pending[2].cid }).cid)
  // (both now count: a fork ahead, held for the owner; pending room is free again)
  assert.equal((await reader.service.syncCanon(g.cid)).forked, true)
})

test('before a pin, a retired steward\'s counted branch is bounded per version and in all', async (t) => {
  const founder = keyOf(41)
  const blocks = new Map()
  const reader = server(t, { keys: [], name: 'reader', network: blocks, limits: { kids: 2, ahead: 4 } })
  const g = published(blocks, founder, { kind: 'version', seq: 1, prev: null, name: 'Loom', stewards: [founder.key], threshold: 1, records: [], accepts: [] })
  await reader.service.importDoc(g.cid)
  const sibling = (i) => published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: `S${i}`, stewards: [founder.key], threshold: 1, records: [], accepts: [] })
  const kept = [sibling(0), sibling(1)]
  for (const v of kept) await reader.service.importDoc(v.cid)
  await rejectsWith(reader.service.importDoc(sibling(2).cid), 409, /as many versions ahead/)
  let prev = kept[0]
  for (let i = 0; i < 2; i++) {
    prev = published(blocks, founder, { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: `D${i}`, stewards: [founder.key], threshold: 1, records: [], accepts: [] })
    await reader.service.importDoc(prev.cid)
  }
  const deeper = published(blocks, founder, { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Too far', stewards: [founder.key], threshold: 1, records: [], accepts: [] })
  await rejectsWith(reader.service.importDoc(deeper.cid), 409, /as many versions ahead/)
})

test('a refusal is remembered per canon, and only when nothing here could change it', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const reader = server(t, { keys: [], name: 'reader' })
  reader.features.delete('ipfs')
  const { cid: canonA } = await steward.service.createCanon({ name: 'A', records: [] })
  const { cid: canonB } = await steward.service.createCanon({ name: 'B', records: [] })
  let v2B = null
  // The peer lists B's new version among A's documents
  reader.peers.push({ ...peerOf(steward), service: { ...steward.service, docsFor: async (c, offset) => {
    if (offset || c !== canonA || !v2B) return steward.service.docsFor(c, offset)
    return { docs: [canonA, v2B.cid], next: null }
  } } })
  await reader.service.importDoc(canonA)
  await reader.service.importDoc(canonB)
  await reader.service.follow(canonA, canonA)
  await reader.service.follow(canonB, canonB)
  v2B = await steward.service.draftVersion(canonB, { records: [rec(1)] })
  await reader.service.syncCanon(canonA)
  assert.ok(!(await reader.service.view(canonA)).versions.some((x) => x.cid === v2B.cid), 'not kept under A')
  // B still gets its version
  await reader.service.syncCanon(canonB)
  assert.equal((await reader.service.view(canonB)).head, v2B.cid)
})

test('a version refused because what it follows does not count yet is fetched again once it counts', async (t) => {
  const { c, blocks, reader, g, h } = await handedOver(t)
  const raise = published(blocks, b, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  await reader.service.importDoc(raise.cid)
  await reader.service.syncCanon(g.cid)
  const p = published(blocks, b, { kind: 'version', canon: g.cid, seq: 4, prev: raise.cid, name: 'P', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  await reader.service.importDoc(p.cid)
  const q = published(blocks, b, { kind: 'version', canon: g.cid, seq: 5, prev: p.cid, name: 'Q', stewards: [b.key, c.key].sort(), threshold: 2, records: [], accepts: [] })
  const approval = published(blocks, c, { kind: 'approve', canon: g.cid, target: p.cid })
  // A peer that lists q before the approval that makes p count
  reader.peers.push({ serverId: 'source', trustLevel: 'trusted', endpoint: 'http://source.test', service: {
    docsFor: async (canon, offset) => (offset ? { docs: [], next: null } : { docs: [q.cid, approval.cid], next: null }),
    docBytes: async (cid) => blocks.get(cid) ?? null
  } })
  await reader.service.syncCanon(g.cid)
  assert.ok(!(await reader.service.docsFor(g.cid)).docs.includes(q.cid), 'q waits: p did not count when q came')
  await reader.service.syncCanon(g.cid)
  assert.ok((await reader.service.docsFor(g.cid)).docs.includes(q.cid), 'q is taken once p counts')
})

test('a late counted sibling of the version followed holds the canon until the owner chooses', async (t) => {
  const { c, reader, g, h, next } = await handedOver(t)
  const x = next(b, h)
  await reader.service.importDoc(x.cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, x.cid, 'moved on its own to x')
  // c, also a steward of the hand-over, signs another third version: counted, so it is kept and the canon forks
  const y = next(c, h)
  await reader.service.importDoc(y.cid)
  const held = await reader.service.syncCanon(g.cid)
  assert.equal(held.head, x.cid, 'the current head is still served')
  assert.equal(held.forked, true)
  const view = await reader.service.view(g.cid)
  assert.deepEqual(view.forkPoints[0].branches.map((br) => [br.cid, br.followed]).sort(), [[x.cid, true], [y.cid, false]].sort())
  // While forked, versions after x wait
  const x4 = next(b, x)
  await reader.service.importDoc(x4.cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, x.cid)
  // The owner keeps x: the fork is settled by the owner, y goes, and x's line is followed again
  await reader.service.follow(g.cid, x.cid)
  const after = await reader.service.view(g.cid)
  assert.equal(after.forked, false)
  assert.equal(after.head, x4.cid)
  assert.ok(!(await reader.service.docsFor(g.cid)).docs.includes(y.cid))
})
