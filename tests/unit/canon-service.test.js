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
function server(t, { keys, network = null, name = 'server', limits, dir: kept = null }) {
  const dir = kept ?? fs.mkdtempSync(path.join(os.tmpdir(), `canon-${name}-`))
  if (!kept) t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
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
  return { service, dir, blocks, features, peers, imports, memories, outcomes, serverId: name, endpoint: `http://${name}.test` }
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
  setBurnWeightSource(async (cids) => new Map(cids.map((cid) => [cid, cid === rec(1) ? { verified: true, raw: '1000000000', decimals: 6, txs: ['tx1'] } : { verified: false, raw: '0', decimals: 6, txs: [] }])))
  t.after(() => setBurnWeightSource(null))
  const [proposal] = (await steward.service.view(canon)).proposals
  assert.deepEqual(proposal.weights.burn, { value: 1000, detail: { amount: '1000', txs: 1, records: 1 } })
  assert.deepEqual((await steward.service.list()).weighers.map((w) => w.id), ['support', 'burn'])
})

test('burn weights are summed exactly from raw amounts: no float drift, no precision lost above 2^53', async (t) => {
  const steward = server(t, { keys: [a], name: 'steward' })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [] })
  const raws = { [rec(1)]: '100000', [rec(2)]: '200000', [rec(3)]: '9007199254740993000000', [rec(4)]: '100001' } // 0.1, 0.2, 2^53 + 1, 0.100001
  setBurnWeightSource(async (cids) => new Map(cids.map((cid) => [cid, { verified: true, raw: raws[cid], decimals: 6, txs: ['tx'], network: 'devnet' }])))
  t.after(() => setBurnWeightSource(null))
  const small = await steward.service.propose(canon, { add: [rec(1), rec(2)] })
  const large = await steward.service.propose(canon, { add: [rec(3), rec(4)] })
  const { proposals } = await steward.service.view(canon)
  const burnOf = (cid) => proposals.find((p) => p.cid === cid).weights.burn
  assert.notEqual(0.1 + 0.2, 0.3) // what a float sum would have shown
  assert.deepEqual(burnOf(small.cid), { value: 0.3, detail: { amount: '0.3', txs: 2, records: 2, network: 'devnet' } })
  assert.equal(burnOf(large.cid).detail.amount, '9007199254740993.100001')
  assert.notEqual(String(9007199254740993 + 0.100001), '9007199254740993.100001')
})

test('burn weights come from the record burn ledger with no chain read, name their network, and decide nothing', async (t) => {
  const { createRecordBurns } = require('../../server/services/federation/records/record-burns')
  const { AUTHOR, OTHER, MINT, CID, CID2, TX, TX2, fakeStore } = require('./helpers/burn-fixtures')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canon-burns-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'records'))
  // A verified burn of 1,000 for CID, as the burn checks write it, and a 5,000 endorsement by another wallet, which
  // canon weights never count (ADR 0036)
  const verified = { at: '2026-12-13T00:00:00.000Z', event: 'verified', cid: CID, tx: TX, raw: '1000000000', decimals: 6, burner: AUTHOR, slot: 1, blockTime: 1, network: 'mainnet-beta', mint: MINT }
  const endorsement = { ...verified, tx: TX2, raw: '5000000000', burner: OTHER, endorsement: true }
  fs.writeFileSync(path.join(dir, 'records', 'burns.jsonl'), `${JSON.stringify(verified)}\n${JSON.stringify(endorsement)}\n`)
  const chainReads = []
  const read = (name) => async () => {
    chainReads.push(name)
    throw new Error('no chain in this test')
  }
  const burns = createRecordBurns({
    store: fakeStore([{ cid: CID, kind: 'publish', author: AUTHOR }]),
    rpc: { getGenesisHash: read('genesis'), getParsedTransaction: read('transaction'), getSignaturesForAddress: read('signatures') },
    wallet: { holds: () => false, available: () => 'no wallet', burnContext: read('context'), burnWithMemo: read('burn') },
    dir: path.join(dir, 'records'),
    file: path.join(dir, 'record-burns.json'),
    log: () => {}
  })
  const asked = []
  setBurnWeightSource((cids) => {
    asked.push(cids)
    return burns.weights(cids)
  })
  t.after(() => setBurnWeightSource(null))

  const steward = server(t, { keys: [a], name: 'steward' })
  const { cid: canon } = await steward.service.createCanon({ name: 'Loom', records: [rec(1)] })
  const burned = published(steward.blocks, b, { kind: 'propose', canon, target: canon, add: [CID], remove: [], note: null })
  await steward.service.importDoc(burned.cid)
  const plain = await steward.service.propose(canon, { add: [CID2] })
  let view = await steward.service.view(canon)
  const weightOf = (cid) => view.proposals.find((p) => p.cid === cid).weights.burn
  assert.deepEqual(weightOf(burned.cid), { value: 1000, detail: { amount: '1000', txs: 1, records: 1, network: 'mainnet-beta' } })
  assert.deepEqual(weightOf(plain.cid), { value: 0, detail: { amount: '0', txs: 0, records: 0 } })
  assert.deepEqual(chainReads, [], 'weights are read from the ledger alone')
  assert.deepEqual(asked.map((cids) => [...cids].sort()), [[CID, CID2].sort()], 'one ledger read per view, for every added record')

  // Advisory only: the burned proposal is not accepted, nor does it move the canon, until a steward accepts it
  assert.equal(view.head, canon)
  assert.deepEqual(view.proposals.map((p) => p.status), ['open', 'open'])
  await steward.service.draftVersion(canon, { accepts: [plain.cid] })
  view = await steward.service.view(canon)
  assert.deepEqual(view.proposals.map((p) => [p.cid, p.status]).sort(), [[burned.cid, 'open'], [plain.cid, 'accepted']].sort())
  assert.deepEqual((await steward.service.view(canon)).versions.find((v) => v.status === 'current').records, [rec(1), CID2])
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

// ---- what is kept: the followed line, the first version of each branch, versions waiting after the end ----

// A canon handed from `founder` to stewards b and c (1 of 2), followed by a reader pinned at the hand-over
const handedOver = async (t) => {
  const founder = keyOf(41)
  const c = keyOf(42)
  const blocks = new Map()
  const reader = server(t, { keys: [], name: 'reader', network: blocks })
  const g = published(blocks, founder, { kind: 'version', seq: 1, prev: null, name: 'Loom', stewards: [founder.key], threshold: 1, records: [rec(1)], accepts: [] })
  const h = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 1, records: [rec(1)], accepts: [] })
  await reader.service.importDoc(h.cid)
  await reader.service.subscribe(g.cid, { head: h.cid })
  let n = 0
  const next = (key, prev, fields = {}) => published(blocks, key, { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 1, records: [rec(1), rec(500 + n++)], accepts: [], ...fields })
  return { founder, c, blocks, reader, g, h, next }
}
const heldCount = async (service, canon) => (await service.docsFor(canon)).docs.length
// A peer that lists `cids` (a function, read at each sync) and serves any block of `blocks`
const lister = (blocks, cids, served = []) => ({ serverId: 'source', trustLevel: 'trusted', endpoint: 'http://source.test', service: {
  docsFor: async (canon, offset) => (offset ? { docs: [], next: null } : { docs: cids(), next: null }),
  docBytes: async (cid) => {
    served.push(cid)
    return blocks.get(cid) ?? null
  }
} })

test('flood: an old key\'s siblings before the pin are never stored, and the stewards\' next version still lands', async (t) => {
  const { founder, blocks, reader, g, h, next } = await handedOver(t)
  const before = await heldCount(reader.service, g.cid)
  for (let i = 0; i < 30; i++) {
    const sibling = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: `Mine ${i}`, stewards: [founder.key], threshold: 1, records: [], accepts: [] })
    await rejectsWith(reader.service.importDoc(sibling.cid), 400, /does not follow the version this server follows/)
  }
  assert.equal(await heldCount(reader.service, g.cid), before)
  // Nor is an approval by a version's own author, which counts for nothing
  await rejectsWith(reader.service.importDoc(published(blocks, founder, { kind: 'approve', canon: g.cid, target: h.cid }).cid), 400, /own author/)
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

test('self-approved pending spam: one waiting version per key, the newer replacing the older, and self-approvals refused', async (t) => {
  const { c, blocks, reader, g, h, next } = await handedOver(t)
  const raise = next(b, h, { threshold: 2 })
  await reader.service.importDoc(raise.cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, raise.cid)
  // b, a minority steward now, signs eight versions after the head and approves each one itself; a peer lists them
  const spam = []
  const listed = []
  reader.peers.push(lister(blocks, () => listed))
  for (let i = 0; i < 8; i++) {
    spam.push(next(b, raise, { threshold: 2 }))
    listed.push(spam[i].cid, published(blocks, b, { kind: 'approve', canon: g.cid, target: spam[i].cid }).cid)
    await reader.service.syncCanon(g.cid)
  }
  await rejectsWith(reader.service.importDoc(listed[15]), 400, /own author/)
  const docs = (await reader.service.docsFor(g.cid)).docs
  assert.deepEqual(spam.filter((v) => docs.includes(v.cid)).map((v) => v.cid), [spam[7].cid], 'only b\'s newest waits')
  assert.equal(listed.filter((cid, i) => i % 2 && docs.includes(cid)).length, 0, 'no self-approval is kept')
  // c's version waits beside it, and counts once b approves it
  const honest = next(c, raise, { threshold: 2 })
  await reader.service.importDoc(honest.cid)
  await reader.service.importDoc(published(blocks, b, { kind: 'approve', canon: g.cid, target: honest.cid }).cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, honest.cid)
  assert.ok(!(await reader.service.docsFor(g.cid)).docs.includes(spam[7].cid), 'a waiting version behind the head goes')
})

test('an honest canon is never capped: the pin advances and the history before the checkpoint is pruned', async (t) => {
  const { founder, blocks, reader, g, h, next } = await handedOver(t)
  let prev = h
  const line = [h]
  for (let i = 0; i < 8; i++) {
    prev = next(b, prev)
    line.push(prev)
    await reader.service.importDoc(prev.cid)
    assert.equal((await reader.service.syncCanon(g.cid)).head, prev.cid)
  }
  assert.equal((await reader.service.view(g.cid)).seq, 10)
  assert.deepEqual((await reader.service.docsFor(g.cid)).docs.sort(), [g.cid, ...line.map((v) => v.cid)].sort(), 'the line from the checkpoint, and the genesis')
  // Before any pin, a server shown a fork at the genesis chooses the hand-over, and its line is fetched forward then
  const early = server(t, { keys: [], name: 'early', network: blocks })
  early.peers.push(peerOf(reader))
  const side = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Side', stewards: [founder.key], threshold: 1, records: [], accepts: [] })
  await early.service.importDoc(side.cid)
  const proposal = await early.service.subscribe(g.cid)
  assert.equal(proposal.proposed.cid, g.cid, 'no version past the fork is proposed')
  assert.deepEqual(proposal.forks[0].branches.map((br) => br.cid).sort(), [h.cid, side.cid].sort())
  assert.deepEqual((await early.service.docsFor(g.cid)).docs.sort(), [g.cid, h.cid, side.cid].sort(), 'each branch is its first version')
  const { sync } = await early.service.subscribe(g.cid, { head: h.cid })
  assert.equal(sync.head, prev.cid)
  // The fork the owner settled stays in view, each branch as its first version, so the choice can be changed
  const docs = (await early.service.docsFor(g.cid)).docs
  assert.ok(docs.includes(side.cid), 'the other branch stays')
  const view = await early.service.view(g.cid)
  assert.deepEqual(view.earlierForks[0].branches.map((br) => [br.cid, br.followed]).sort(), [[h.cid, true], [side.cid, false]].sort())
  await early.service.follow(g.cid, side.cid)
  assert.equal((await early.service.view(g.cid)).head, side.cid)
  await early.service.follow(g.cid, h.cid)
  assert.equal((await early.service.view(g.cid)).head, prev.cid, 'and back, the hand-over\'s line fetched forward again')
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
    await rejectsWith(reader.service.importDoc(more.cid), 400, /does not count yet/)
  }
  assert.equal(await heldCount(reader.service, g.cid), before)
})

test('16 founder siblings before a pin: the fork is shown, and the honest hand-over is still imported and followed', async (t) => {
  const founder = keyOf(41)
  const c = keyOf(42)
  const blocks = new Map()
  const reader = server(t, { keys: [], name: 'reader', network: blocks })
  const g = published(blocks, founder, { kind: 'version', seq: 1, prev: null, name: 'Loom', stewards: [founder.key], threshold: 1, records: [rec(1)], accepts: [] })
  const siblings = Array.from({ length: 16 }, (_, i) => published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: `S${i}`, stewards: [founder.key], threshold: 1, records: [], accepts: [] }))
  const h = published(blocks, founder, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 1, records: [rec(1)], accepts: [] })
  const v3 = published(blocks, b, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Loom', stewards: [b.key, c.key].sort(), threshold: 1, records: [rec(1), rec(2)], accepts: [] })
  // A peer lists the siblings first, then the hand-over and the version after it
  reader.peers.push({ serverId: 'source', trustLevel: 'trusted', endpoint: 'http://source.test', service: {
    docsFor: async (canon, offset) => (offset ? { docs: [], next: null } : { docs: [g.cid, ...siblings.map((v) => v.cid), h.cid, v3.cid], next: null }),
    docBytes: async (cid) => blocks.get(cid) ?? null
  } })
  const proposal = await reader.service.subscribe(g.cid)
  assert.equal(proposal.proposed.cid, g.cid)
  assert.equal(proposal.forked, true, 'two versions by one key after the genesis are a fork')
  assert.equal(await heldCount(reader.service, g.cid), 3, 'the genesis and two of the founder\'s versions after it')
  // The owner imports the hand-over by its CID: it takes the place of the newer sibling, and is followed
  await reader.service.importDoc(h.cid)
  assert.ok((await reader.service.view(g.cid)).forkPoints[0].branches.some((br) => br.cid === h.cid))
  const { sync } = await reader.service.subscribe(g.cid, { head: h.cid })
  assert.equal(sync.head, v3.cid, 'the walk goes on along the chosen branch')
  const docs = (await reader.service.docsFor(g.cid)).docs
  assert.ok(docs.includes(h.cid) && docs.includes(v3.cid))
  assert.equal(siblings.filter((v) => docs.includes(v.cid)).length, 2, 'the other branches of the fork chosen at: two per key')
  // Following works the same way for a server that never imported it
  const other = server(t, { keys: [], name: 'other', network: blocks })
  other.peers.push(...reader.peers)
  await other.service.subscribe(g.cid)
  await other.service.follow(g.cid, h.cid)
  assert.equal((await other.service.view(g.cid)).head, v3.cid)
})

test('an attacker branch with fresh stewards at every level keeps only its first version', async (t) => {
  const { c, blocks, reader, g, h, next } = await handedOver(t)
  const x = next(b, h)
  await reader.service.importDoc(x.cid)
  await reader.service.syncCanon(g.cid)
  // c, a steward of the hand-over, signs a branch after it handing to a fresh key, which hands to another, and so on
  const fresh = Array.from({ length: 12 }, (_, i) => keyOf(150 + i))
  const branch = [published(blocks, c, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Mine', stewards: [fresh[0].key], threshold: 1, records: [], accepts: [] })]
  for (let i = 1; i < fresh.length; i++) {
    const prev = branch[i - 1]
    branch.push(published(blocks, fresh[i - 1], { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Mine', stewards: [fresh[i].key], threshold: 1, records: [], accepts: [] }))
  }
  reader.peers.push({ serverId: 'source', trustLevel: 'trusted', endpoint: 'http://source.test', service: {
    docsFor: async (canon, offset) => (offset ? { docs: [], next: null } : { docs: branch.map((v) => v.cid), next: null }),
    docBytes: async (cid) => blocks.get(cid) ?? null
  } })
  const held = await reader.service.syncCanon(g.cid)
  assert.equal(held.forked, true)
  const docs = (await reader.service.docsFor(g.cid)).docs
  assert.deepEqual(branch.filter((v) => docs.includes(v.cid)).map((v) => v.cid), [branch[0].cid])
  // The same before any pin: listed deepest first or not, only the first version of the branch stays
  const early = server(t, { keys: [], name: 'early', network: blocks })
  early.peers.push(peerOf(reader), { serverId: 'source', trustLevel: 'trusted', endpoint: 'http://source.test', service: { docsFor: async (canon, offset) => (offset ? { docs: [], next: null } : { docs: [...branch].reverse().map((v) => v.cid), next: null }), docBytes: async (cid) => blocks.get(cid) ?? null } })
  const proposal = await early.service.subscribe(g.cid)
  assert.equal(proposal.proposed.cid, h.cid)
  const earlyDocs = (await early.service.docsFor(g.cid)).docs
  assert.deepEqual(branch.filter((v) => earlyDocs.includes(v.cid)).map((v) => v.cid), [branch[0].cid])
})

test('a key that signs two versions after the same one forks the canon; a third is refused unless the owner asks', async (t) => {
  const { blocks, reader, g, h, next } = await handedOver(t)
  const x = next(b, h)
  const listed = [x.cid]
  reader.peers.push(lister(blocks, () => listed))
  assert.equal((await reader.service.syncCanon(g.cid)).head, x.cid)
  const x2 = next(b, h)
  const x3 = next(b, h)
  listed.push(x2.cid, x3.cid)
  const held = await reader.service.syncCanon(g.cid)
  assert.equal(held.forked, true, 'b alone signed two versions after the hand-over')
  const docs = (await reader.service.docsFor(g.cid)).docs
  assert.ok(docs.includes(x.cid) && docs.includes(x2.cid) && !docs.includes(x3.cid))
  // The owner asks for x3: kept beside them, nothing evicted
  await reader.service.importDoc(x3.cid)
  await reader.service.syncCanon(g.cid)
  const after = (await reader.service.docsFor(g.cid)).docs
  assert.ok(after.includes(x.cid) && after.includes(x2.cid) && after.includes(x3.cid))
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
  // The owner keeps x: the fork is settled by the owner, and x's line is followed again; y stays in view
  await reader.service.follow(g.cid, x.cid)
  const after = await reader.service.view(g.cid)
  assert.equal(after.forked, false)
  assert.equal(after.head, x4.cid)
  assert.deepEqual(after.earlierForks[0].branches.map((br) => [br.cid, br.followed]).sort(), [[x.cid, true], [y.cid, false]].sort())
})

test('the owner\'s choice can always be changed: follow x, then y, then a version deep on y, then back to x', async (t) => {
  const { c, blocks, reader, g, h, next } = await handedOver(t)
  const x = next(b, h)
  const x4 = next(b, x)
  const y = next(c, h)
  const y4 = next(c, y)
  const y5 = next(c, y4)
  const listed = [x.cid, y.cid, x4.cid, y4.cid, y5.cid]
  reader.peers.push(lister(blocks, () => listed))
  assert.equal((await reader.service.syncCanon(g.cid)).forked, true)
  assert.equal((await reader.service.follow(g.cid, x.cid)).sync.head, x4.cid)
  // A wrong (or tricked) choice is not final: y is still held, and following it fetches its line forward
  assert.equal((await reader.service.follow(g.cid, y.cid)).sync.head, y5.cid)
  // So is a version deep on a branch not held here: fetched back to a held version, checked step by step
  assert.equal((await reader.service.follow(g.cid, x4.cid)).sync.head, x4.cid)
  await reader.service.follow(g.cid, y4.cid)
  assert.equal((await reader.service.view(g.cid)).head, y5.cid)
  // And back to x, through the subscribe route too
  await reader.service.subscribe(g.cid, { head: x.cid })
  const view = await reader.service.view(g.cid)
  assert.equal(view.head, x4.cid)
  assert.deepEqual(view.earlierForks.map((f) => f.at), [h.cid])
  assert.deepEqual(view.earlierForks[0].branches.map((br) => [br.cid, br.followed]).sort(), [[x.cid, true], [y.cid, false]].sort())
})

test('a deep late sibling: checkpoint h, then x and x2, and a counted sibling of x forks the canon', async (t) => {
  const { c, reader, g, h, next } = await handedOver(t)
  const x = next(b, h)
  await reader.service.importDoc(x.cid)
  const x2 = next(b, x)
  await reader.service.importDoc(x2.cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, x2.cid)
  const y = next(c, h)
  await reader.service.importDoc(y.cid)
  const held = await reader.service.syncCanon(g.cid)
  assert.equal(held.head, x2.cid, 'the current head is still served')
  assert.equal(held.forked, true)
  const view = await reader.service.view(g.cid)
  assert.equal(view.forkPoints[0].at, h.cid)
  assert.deepEqual(view.forkPoints[0].branches.map((br) => [br.cid, br.followed, br.tip.cid]).sort(), [[x.cid, true, x2.cid], [y.cid, false, y.cid]].sort())
  // Nothing after y is kept
  await rejectsWith(reader.service.importDoc(next(c, y).cid), 400, /does not follow the version this server follows/)
})

test('a late sibling that counts only with approvals listed after it still lands', async (t) => {
  const { c, blocks, reader, g, h, next } = await handedOver(t)
  const d = keyOf(43)
  const raise = next(b, h, { stewards: [b.key, c.key, d.key].sort(), threshold: 3 })
  await reader.service.importDoc(raise.cid)
  const x = next(b, raise, { stewards: [b.key, c.key, d.key].sort(), threshold: 3 })
  for (const k of [c, d]) await reader.service.importDoc(published(blocks, k, { kind: 'approve', canon: g.cid, target: x.cid }).cid)
  assert.equal((await reader.service.syncCanon(g.cid)).head, x.cid)
  // y follows raise (behind the head now), signed by c, approved by b and d: listed before its approvals
  const y = next(c, raise, { stewards: [b.key, c.key, d.key].sort(), threshold: 3 })
  const approvals = [published(blocks, b, { kind: 'approve', canon: g.cid, target: y.cid }), published(blocks, d, { kind: 'approve', canon: g.cid, target: y.cid })]
  reader.peers.push({ serverId: 'source', trustLevel: 'trusted', endpoint: 'http://source.test', service: {
    docsFor: async (canon, offset) => (offset ? { docs: [], next: null } : { docs: [y.cid, ...approvals.map((v) => v.cid)], next: null }),
    docBytes: async (cid) => blocks.get(cid) ?? null
  } })
  const held = await reader.service.syncCanon(g.cid)
  assert.equal(held.forked, true)
  assert.deepEqual((await reader.service.view(g.cid)).versions.find((v) => v.cid === y.cid).signers, [b.key, c.key, d.key].sort())
})

test('a fake chain is checked as it is walked, refused once for all its versions, and the refusal outlives a restart', async (t) => {
  const { c, blocks, reader, g, h, next } = await handedOver(t)
  const x = next(b, h)
  await reader.service.importDoc(x.cid)
  await reader.service.syncCanon(g.cid)
  // c signs a branch after the hand-over, then fresh keys hand it on for 200 versions: kept as its first version only
  const keys = Array.from({ length: 201 }, (_, i) => keyOf(300 + i))
  const fake = [published(blocks, c, { kind: 'version', canon: g.cid, seq: 3, prev: h.cid, name: 'Fake', stewards: [keys[0].key], threshold: 1, records: [], accepts: [] })]
  for (let i = 1; i <= 200; i++) {
    const prev = fake[i - 1]
    fake.push(published(blocks, keys[i - 1], { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Fake', stewards: [keys[i].key], threshold: 1, records: [], accepts: [] }))
  }
  await reader.service.importDoc(fake[0].cid)
  // A peer lists twenty of its deepest versions: the first walk reaches the branch and is refused, and every version
  // it walked through is remembered, so the others cost nothing
  const deep = fake.slice(-20).reverse().map((v) => v.cid)
  const served = []
  reader.features.delete('ipfs')
  reader.peers.push(lister(blocks, () => deep, served))
  await reader.service.syncCanon(g.cid)
  assert.ok(served.length <= 201, `fetched ${served.length} documents`)
  served.length = 0
  await reader.service.syncCanon(g.cid)
  assert.equal(served.length, 0, 'nothing is fetched again while the line ends where it did')
  // After a restart, from canon-refused.json
  const again = server(t, { keys: [], name: 'reader', network: blocks, dir: reader.dir })
  again.features.delete('ipfs')
  again.peers.push(lister(blocks, () => deep, served))
  await again.service.syncCanon(g.cid)
  assert.equal(served.length, 0)

  // A chain with a bad step is refused at that step, without walking past it
  const bad = [fake[0]]
  for (let i = 1; i <= 100; i++) {
    const prev = bad[i - 1]
    const signer = i === 50 ? keyOf(999) : keys[i - 1]
    bad.push(published(blocks, signer, { kind: 'version', canon: g.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: 'Bad', stewards: [keys[i].key], threshold: 1, records: [rec(1)], accepts: [] }))
  }
  served.length = 0
  await rejectsWith(again.service.importDoc(bad[100].cid), 400, /not a steward of the version it follows/)
  assert.ok(served.length <= 52, `walked ${served.length} versions back`)
})
