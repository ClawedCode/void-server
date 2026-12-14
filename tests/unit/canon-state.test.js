// Canon state (ADR 0028): threshold signatures, steward hand-over, forks, pending and stale versions, proposals.
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildCanonDoc } = require('../../server/services/federation/canons/canon-format')
const { resolveCanon } = require('../../server/services/federation/canons/canon-state')
const { cidOf } = require('../../server/services/federation/records/record-format')

const keyOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { key: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const [a, b, c, outsider] = [keyOf(11), keyOf(12), keyOf(13), keyOf(14)]
const rec = (n) => cidOf(Buffer.from(`record ${n}`))
let tick = 0
const at = () => new Date(Date.UTC(2026, 11, 13, 0, 0, tick++)).toISOString()
const doc = (signer, fields) => {
  const { cid, doc: d } = buildCanonDoc({ author: signer.key, createdAt: at(), ...fields }, signer.sign)
  return { cid, doc: d }
}
const genesis = (signer, stewards, threshold, records = [rec(1)]) => doc(signer, { kind: 'version', seq: 1, prev: null, name: 'Loom', stewards: stewards.map((s) => s.key), threshold, records, accepts: [] })
const version = (signer, canon, prev, fields) => doc(signer, { kind: 'version', canon: canon.cid, seq: prev.doc.seq + 1, prev: prev.cid, name: prev.doc.name, stewards: prev.doc.stewards, threshold: prev.doc.threshold, records: prev.doc.records, accepts: [], ...fields })
const approve = (signer, canon, target) => doc(signer, { kind: 'approve', canon: canon.cid, target: target.cid })
const propose = (signer, canon, target, add, remove = []) => doc(signer, { kind: 'propose', canon: canon.cid, target: target.cid, add, remove })

test('early stewardship: one steward, threshold 1, each version counts at once', () => {
  const g = genesis(a, [a], 1)
  const v2 = version(a, g, g, { records: [rec(1), rec(2)] })
  const state = resolveCanon(g.cid, [v2, g])
  assert.equal(state.head.cid, v2.cid)
  assert.deepEqual(state.head.records, [rec(1), rec(2)])
  assert.deepEqual(state.versions.map((v) => v.status), ['superseded', 'current'])
})

test('the order the documents arrive in never changes the state', () => {
  const g = genesis(a, [a, b], 2)
  const ga = approve(b, g, g)
  const v2 = version(a, g, g, { records: [rec(3)] })
  const v2b = approve(b, g, v2)
  const docs = [g, ga, v2, v2b]
  const first = resolveCanon(g.cid, docs)
  assert.deepEqual(resolveCanon(g.cid, [...docs].reverse()), first)
  assert.equal(first.head.cid, v2.cid)
})

test('a version short of the threshold is pending with its signatures counted', () => {
  const g = genesis(a, [a, b, c], 2)
  const gb = approve(b, g, g)
  const v2 = version(a, g, g, { records: [rec(9)] })
  let state = resolveCanon(g.cid, [g, gb, v2])
  assert.equal(state.head.cid, g.cid)
  const pending = state.versions.find((v) => v.cid === v2.cid)
  assert.equal(pending.status, 'pending')
  assert.deepEqual(pending.signers, [a.key])
  assert.equal(pending.needed, 2)
  state = resolveCanon(g.cid, [g, gb, v2, approve(c, g, v2)])
  assert.equal(state.head.cid, v2.cid)
})

test('a genesis without its threshold has no current version', () => {
  const g = genesis(a, [a, b], 2)
  const state = resolveCanon(g.cid, [g])
  assert.equal(state.head, null)
  assert.equal(state.versions[0].status, 'pending')
  assert.equal(resolveCanon(g.cid, [g, approve(b, g, g)]).head.cid, g.cid)
})

test('approvals and versions by keys that are not stewards count for nothing', () => {
  const g = genesis(a, [a, b], 2)
  const gb = approve(b, g, g)
  const v2 = version(outsider, g, g, { records: [] })
  const state = resolveCanon(g.cid, [g, gb, v2, approve(outsider, g, v2), approve(a, g, v2)])
  assert.equal(state.head.cid, g.cid)
  assert.deepEqual(state.versions.find((v) => v.cid === v2.cid).signers, [a.key])
})

test('community control: stewards hand over by the same threshold, and then the new stewards decide', () => {
  const g = genesis(a, [a], 1)
  // The founding steward widens the stewardship to three keys, two of which must sign from now on
  const v2 = version(a, g, g, { stewards: [a.key, b.key, c.key].sort(), threshold: 2 })
  // The founder alone can no longer move the canon
  const v3 = version(a, g, v2, { records: [] })
  let state = resolveCanon(g.cid, [g, v2, v3])
  assert.equal(state.head.cid, v2.cid)
  assert.equal(state.versions.find((v) => v.cid === v3.cid).status, 'pending')
  state = resolveCanon(g.cid, [g, v2, v3, approve(c, g, v3)])
  assert.equal(state.head.cid, v3.cid)
  assert.deepEqual(state.head.records, [])
})

test('a version that skips a seq or follows an unknown version is orphaned', () => {
  const g = genesis(a, [a], 1)
  const skip = doc(a, { kind: 'version', canon: g.cid, seq: 3, prev: g.cid, name: 'Loom', stewards: [a.key], threshold: 1, records: [], accepts: [] })
  const state = resolveCanon(g.cid, [g, skip])
  assert.equal(state.head.cid, g.cid)
  assert.equal(state.versions.find((v) => v.cid === skip.cid).status, 'orphaned')
})

test('a fork is reported; more signatures win, then the later version', () => {
  const g = genesis(a, [a, b, c], 1)
  const x = version(a, g, g, { records: [rec(5)] })
  const y = version(b, g, g, { records: [rec(6)] })
  let state = resolveCanon(g.cid, [g, x, y])
  assert.equal(state.forks, 1)
  assert.equal(state.head.cid, y.cid) // equal signatures: the later createdAt
  assert.equal(state.versions.find((v) => v.cid === x.cid).status, 'fork-lost')
  state = resolveCanon(g.cid, [g, x, y, approve(c, g, x)])
  assert.equal(state.head.cid, x.cid)
})

test('a pending version that follows an earlier version once another counted is stale', () => {
  const g = genesis(a, [a, b], 2)
  const gb = approve(b, g, g)
  const x = version(a, g, g, { records: [rec(7)] })
  const y = version(b, g, g, { records: [rec(8)] })
  const state = resolveCanon(g.cid, [g, gb, x, y, approve(b, g, x)])
  assert.equal(state.head.cid, x.cid)
  assert.equal(state.versions.find((v) => v.cid === y.cid).status, 'stale')
})

test('proposals are open until a counted version accepts them', () => {
  const g = genesis(a, [a], 1)
  const p = propose(outsider, g, g, [rec(4)])
  const q = propose(outsider, g, g, [], [rec(1)])
  const v2 = version(a, g, g, { records: [rec(1), rec(4)], accepts: [p.cid] })
  const state = resolveCanon(g.cid, [g, p, q, v2])
  assert.deepEqual(state.proposals.map((x) => [x.cid, x.status, x.acceptedIn]), [[p.cid, 'accepted', v2.cid], [q.cid, 'open', null]])
})

test('documents of another canon are left out, and approvals of versions not held are counted as stray', () => {
  const g = genesis(a, [a], 1)
  const other = genesis(b, [b], 1)
  const foreign = version(b, other, other, { records: [] })
  const stray = doc(a, { kind: 'approve', canon: g.cid, target: rec(99) })
  const state = resolveCanon(g.cid, [g, foreign, stray, other])
  assert.equal(state.versions.length, 1)
  assert.equal(state.strayApprovals, 1)
  assert.throws(() => resolveCanon(rec(1), [g]), /genesis not found/)
})
