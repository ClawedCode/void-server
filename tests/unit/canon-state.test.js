// Canon state (ADR 0028): threshold signatures, steward hand-over, following a pinned version, forks that are never
// resolved silently, pending and stale versions, proposals.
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
// The state as a server that subscribed at the genesis (or at `pin`) sees it
const follow = (g, docs, pin = g.cid) => resolveCanon(g.cid, docs, { pin })

test('early stewardship: one steward, threshold 1, each version counts at once', () => {
  const g = genesis(a, [a], 1)
  const v2 = version(a, g, g, { records: [rec(1), rec(2)] })
  const state = follow(g, [v2, g])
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
  const first = follow(g, docs)
  assert.deepEqual(follow(g, [...docs].reverse()), first)
  assert.equal(first.head.cid, v2.cid)
})

test('a version short of the threshold is pending with its signatures counted', () => {
  const g = genesis(a, [a, b, c], 2)
  const gb = approve(b, g, g)
  const v2 = version(a, g, g, { records: [rec(9)] })
  let state = follow(g, [g, gb, v2])
  assert.equal(state.head.cid, g.cid)
  const pending = state.versions.find((v) => v.cid === v2.cid)
  assert.equal(pending.status, 'pending')
  assert.deepEqual(pending.signers, [a.key])
  assert.equal(pending.needed, 2)
  state = follow(g, [g, gb, v2, approve(c, g, v2)])
  assert.equal(state.head.cid, v2.cid)
})

test('a genesis without its threshold has no version to follow yet', () => {
  const g = genesis(a, [a, b], 2)
  const state = resolveCanon(g.cid, [g])
  assert.equal(state.head, null)
  assert.equal(state.proposedHead, null)
  assert.equal(state.versions[0].status, 'pending')
  assert.equal(resolveCanon(g.cid, [g, approve(b, g, g)]).proposedHead.cid, g.cid)
})

test('the pin and the versions before it count without their approvals; versions after it need signatures', () => {
  const g = genesis(a, [a, b], 2)
  const v2 = version(a, g, g, { records: [rec(2)] })
  const v3 = version(a, g, v2, { records: [rec(3)] })
  // Approvals of g and v2 pruned after the owner accepted v2
  const state = follow(g, [g, v2, v3], v2.cid)
  assert.equal(state.head.cid, v2.cid)
  assert.equal(state.versions.find((v) => v.cid === v3.cid).status, 'pending')
  assert.equal(follow(g, [g, v2, v3, approve(b, g, v3)], v2.cid).head.cid, v3.cid)
})

test('approvals and versions by keys that are not stewards count for nothing', () => {
  const g = genesis(a, [a, b], 2)
  const gb = approve(b, g, g)
  const v2 = version(outsider, g, g, { records: [] })
  const state = follow(g, [g, gb, v2, approve(outsider, g, v2), approve(a, g, v2)])
  assert.equal(state.head.cid, g.cid)
  assert.deepEqual(state.versions.find((v) => v.cid === v2.cid).signers, [a.key])
})

test('community control: stewards hand over by the same threshold, and then the new stewards decide', () => {
  const g = genesis(a, [a], 1)
  // The founding steward widens the stewardship to three keys, two of which must sign from now on
  const v2 = version(a, g, g, { stewards: [a.key, b.key, c.key].sort(), threshold: 2 })
  // The founder alone can no longer move the canon
  const v3 = version(a, g, v2, { records: [] })
  let state = follow(g, [g, v2, v3])
  assert.equal(state.head.cid, v2.cid)
  assert.equal(state.versions.find((v) => v.cid === v3.cid).status, 'pending')
  state = follow(g, [g, v2, v3, approve(c, g, v3)])
  assert.equal(state.head.cid, v3.cid)
  assert.deepEqual(state.head.records, [])
})

test('a version that skips a seq or follows an unknown version is orphaned', () => {
  const g = genesis(a, [a], 1)
  const skip = doc(a, { kind: 'version', canon: g.cid, seq: 3, prev: g.cid, name: 'Loom', stewards: [a.key], threshold: 1, records: [], accepts: [] })
  const state = follow(g, [g, skip])
  assert.equal(state.head.cid, g.cid)
  assert.equal(state.versions.find((v) => v.cid === skip.cid).status, 'orphaned')
})

test('without a pin there is no head, only a proposed one the owner confirms, up to the first fork', () => {
  const g = genesis(a, [a, b], 1)
  const v2 = version(a, g, g, { records: [rec(4)] })
  assert.equal(resolveCanon(g.cid, [g, v2]).proposedHead.cid, v2.cid, 'the end of the line')
  const x = version(a, g, v2, { records: [rec(5)] })
  const y = version(b, g, v2, { records: [rec(6)] })
  const state = resolveCanon(g.cid, [g, v2, x, y, approve(b, g, x)])
  assert.equal(state.head, null)
  assert.equal(state.pin, null)
  assert.equal(state.proposedHead.cid, v2.cid, 'the version before the fork, whatever the signatures on either branch')
  assert.equal(state.forked, true)
  assert.deepEqual(state.forks[0].branches.map((br) => br.cid).sort(), [x.cid, y.cid].sort())
  assert.deepEqual(state.versions.map((v) => v.status), ['counted', 'counted', 'counted', 'counted'])
  // The owner chooses a branch, and the line goes on along it
  const x4 = version(a, g, x, { records: [rec(7)] })
  assert.equal(resolveCanon(g.cid, [g, v2, x, y, x4], { pin: x.cid }).head.cid, x4.cid)
})

test('a fork is never resolved: the head stays at the pin and both branches are shown', () => {
  const g = genesis(a, [a, b, c], 1)
  const x = version(a, g, g, { records: [rec(5)] })
  const y = version(b, g, g, { records: [rec(6)] })
  const state = follow(g, [g, x, y, approve(c, g, x)])
  assert.equal(state.head.cid, g.cid)
  assert.equal(state.forked, true)
  assert.equal(state.forks.length, 1)
  assert.equal(state.forks[0].at, g.cid)
  assert.deepEqual(state.forks[0].branches.map((br) => [br.cid, br.signers.length, br.tip.cid]).sort(), [[x.cid, 2, x.cid], [y.cid, 1, y.cid]].sort())
  assert.deepEqual([x, y].map((v) => state.versions.find((s) => s.cid === v.cid).status), ['held', 'held'])
})

test('a retired steward cannot roll the canon back, nor freeze it: a branch before the pin is history', () => {
  const [d, e] = [keyOf(15), keyOf(16)]
  const g = genesis(a, [a], 1, [rec(1), rec(2)])
  // The founder hands the canon to three stewards, two of whom sign each change, and is no longer one of them
  const handover = version(a, g, g, { stewards: [b.key, c.key, d.key].sort(), threshold: 2 })
  const line = [g, handover]
  let prev = handover
  for (let i = 0; i < 20; i++) {
    const v = version(b, g, prev, { records: [rec(1), rec(2), rec(100 + i)] })
    line.push(v, approve(c, g, v))
    prev = v
  }
  const followed = follow(g, line, handover.cid)
  assert.equal(followed.head.cid, prev.cid)
  assert.equal(followed.head.seq, 22)
  assert.equal(followed.forked, false)

  // The founder's key signs another seq 2, dated as late as the format allows, making itself sole steward of nothing
  const rollback = doc(a, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: [a.key, e.key].sort(), threshold: 1, records: [], accepts: [], createdAt: '9999-12-31T23:59:59.999Z' })
  const attacked = follow(g, [...line, rollback], prev.cid)
  assert.equal(attacked.head.cid, prev.cid, 'the head stays at the last accepted version')
  assert.deepEqual(attacked.head.records, [rec(1), rec(2), rec(119)])
  assert.equal(attacked.forked, false, 'a fork before the pin does not stop the canon')
  assert.deepEqual(attacked.forks, [])
  assert.equal(attacked.versions.find((v) => v.cid === rollback.cid).status, 'branch')
  // A longer branch signed by the old key alone changes nothing either
  const longer = [rollback]
  for (let i = 0; i < 25; i++) longer.push(version(a, g, longer[longer.length - 1], { records: [] }))
  assert.equal(follow(g, [...line, ...longer], prev.cid).head.cid, prev.cid)

  // The stewards go on: their next version is followed at once, with the old branch still held
  const v23 = version(b, g, prev, { records: [rec(1), rec(200)] })
  const next = follow(g, [...line, ...longer, v23, approve(d, g, v23)], prev.cid)
  assert.equal(next.head.cid, v23.cid)
  assert.equal(next.forked, false)
  // So is a server still pinned at the hand-over: the fork is at the genesis, before its pin
  assert.equal(follow(g, [...line, ...longer, v23, approve(d, g, v23)], handover.cid).head.cid, v23.cid)
})

test('createdAt never orders anything: a far-future date does not pick a branch', () => {
  const g = genesis(a, [a, b], 1)
  const early = version(a, g, g, { records: [rec(5)] })
  const late = doc(b, { kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'Loom', stewards: g.doc.stewards, threshold: 1, records: [rec(6)], accepts: [], createdAt: '9999-12-31T23:59:59.999Z' })
  const state = resolveCanon(g.cid, [g, early, late])
  assert.equal(state.proposedHead.cid, g.cid, 'the owner chooses between them')
  assert.equal(state.forked, true)
})

test('current stewards signing two successors fork the canon at the head', () => {
  const g = genesis(a, [a, b, c], 2)
  const gb = approve(b, g, g)
  const v2 = version(a, g, g, { records: [rec(2)] })
  const base = [g, gb, v2, approve(b, g, v2)]
  assert.equal(follow(g, base).head.cid, v2.cid)
  const x = version(a, g, v2, { records: [rec(3)] })
  const y = version(b, g, v2, { records: [rec(4)] })
  const state = follow(g, [...base, x, approve(c, g, x), y, approve(c, g, y)], v2.cid)
  assert.equal(state.head.cid, v2.cid)
  assert.equal(state.forked, true)
  assert.equal(state.forks[0].at, v2.cid)
  assert.equal(state.forks[0].branches.length, 2)
})

test('the owner follows a branch by pinning it, and the head advances along it again', () => {
  const g = genesis(a, [a, b], 1)
  const x = version(a, g, g, { records: [rec(5)] })
  const y = version(b, g, g, { records: [rec(6)] })
  const x3 = version(a, g, x, { records: [rec(7)] })
  const docs = [g, x, y, x3]
  assert.equal(follow(g, docs).head.cid, g.cid, 'pinned at the genesis, the fork is ahead: held')
  assert.equal(follow(g, docs).forked, true)
  const repinned = follow(g, docs, x.cid)
  assert.equal(repinned.forked, false, 'the fork is now behind the pin')
  assert.equal(repinned.head.cid, x3.cid, 'and later versions on the branch are followed without asking again')
  assert.equal(repinned.versions.find((v) => v.cid === y.cid).status, 'branch')
  const x4 = version(a, g, x3, { records: [rec(8)] })
  assert.equal(follow(g, [...docs, x4], x.cid).head.cid, x4.cid)
})

test('a pending version that follows an earlier version on the followed line is stale', () => {
  const g = genesis(a, [a, b], 2)
  const gb = approve(b, g, g)
  const x = version(a, g, g, { records: [rec(7)] })
  const y = version(b, g, g, { records: [rec(8)] })
  const state = follow(g, [g, gb, x, y, approve(b, g, x)])
  assert.equal(state.head.cid, x.cid)
  assert.equal(state.versions.find((v) => v.cid === y.cid).status, 'stale')
})

test('proposals are open until a version on the followed line accepts them', () => {
  const g = genesis(a, [a], 1)
  const p = propose(outsider, g, g, [rec(4)])
  const q = propose(outsider, g, g, [], [rec(1)])
  const v2 = version(a, g, g, { records: [rec(1), rec(4)], accepts: [p.cid] })
  const state = follow(g, [g, p, q, v2])
  assert.deepEqual(state.proposals.map((x) => [x.cid, x.status, x.acceptedIn]).sort(), [[p.cid, 'accepted', v2.cid], [q.cid, 'open', null]].sort())
})

test('documents of another canon are left out; a pin not held is reported', () => {
  const g = genesis(a, [a], 1)
  const other = genesis(b, [b], 1)
  const foreign = version(b, other, other, { records: [] })
  const state = follow(g, [g, foreign, other])
  assert.equal(state.versions.length, 1)
  assert.equal(state.pinMissing, false)
  const missing = follow(g, [g], rec(99))
  assert.equal(missing.head, null)
  assert.equal(missing.pinMissing, true)
  assert.throws(() => resolveCanon(rec(1), [g]), /genesis not found/)
})

test('a late counted sibling of a pin this server moved to on its own is a fork, never settled by arrival order', () => {
  const g = genesis(a, [a, b], 1)
  const x = version(a, g, g, { records: [rec(5)] })
  const y = version(b, g, g, { records: [rec(6)] })
  // The server followed from the genesis and moved to x on its own; y arrived later
  const late = resolveCanon(g.cid, [g, x, y], { pin: x.cid, checkpoint: g.cid })
  assert.equal(late.head.cid, x.cid, 'it keeps serving the current head')
  assert.equal(late.forked, true)
  assert.equal(late.forks[0].at, g.cid)
  assert.deepEqual(late.forks[0].branches.map((br) => [br.cid, br.followed]).sort(), [[x.cid, true], [y.cid, false]].sort())
  // Nor does it advance past x while the fork stands
  const x3 = version(a, g, x, { records: [rec(7)] })
  assert.equal(resolveCanon(g.cid, [g, x, y, x3], { pin: x.cid, checkpoint: g.cid }).head.cid, x.cid)
  // Once the owner chooses x (the checkpoint), the sibling is history and x's line is followed again
  const kept = resolveCanon(g.cid, [g, x, y, x3], { pin: x.cid, checkpoint: x.cid })
  assert.equal(kept.forked, false)
  assert.equal(kept.head.cid, x3.cid)
})

test('a counted sibling of any version from the checkpoint to the head forks the canon; one before the checkpoint does not', () => {
  const g = genesis(a, [a, b], 1)
  const h = version(a, g, g, { records: [rec(5)] })
  const x = version(a, g, h, { records: [rec(6)] })
  const x2 = version(a, g, x, { records: [rec(7)] })
  const y = version(b, g, h, { records: [rec(8)] })
  const deep = resolveCanon(g.cid, [g, h, x, x2, y], { pin: x2.cid, checkpoint: h.cid })
  assert.equal(deep.head.cid, x2.cid)
  assert.equal(deep.forked, true)
  assert.equal(deep.forks[0].at, h.cid)
  assert.equal(deep.versions.find((v) => v.cid === y.cid).status, 'branch')
  const kept = resolveCanon(g.cid, [g, h, x, x2, y], { pin: x2.cid, checkpoint: x.cid })
  assert.equal(kept.forked, false)
  assert.equal(kept.head.cid, x2.cid)
})
