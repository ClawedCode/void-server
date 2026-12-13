// Lineage resolution: current version, history, notes and withdrawal of one published record.
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildRecord, cidOf } = require('../../server/services/federation/records/record-format')
const { resolveLineage } = require('../../server/services/federation/records/record-lineage')

const keys = (n) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, n))
  return { author: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const alice = keys(7)
const bob = keys(9)

const memory = (text) => ({ text, context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
const at = (n) => `2026-12-11T00:00:${String(n).padStart(2, '0')}.000Z`
const base = { prev: null, root: null, target: null, memory: null, note: null }
const make = (who, fields) => {
  const { record, cid } = buildRecord({ ...base, author: who.author, ...fields }, who.sign)
  return { cid, record }
}
const publish = (text = 'root', who = alice, t = 0) => make(who, { kind: 'publish', createdAt: at(t), memory: memory(text) })
const patch = (root, target, text, t, extra = {}, who = alice) =>
  make(who, { kind: 'patch', root: root.cid, target: target.cid, createdAt: at(t), memory: memory(text), ...extra })
const annotate = (root, target, t, who = alice) =>
  make(who, { kind: 'annotate', root: root.cid, target: target.cid, createdAt: at(t), note: `note ${t}` })
const invalidate = (root, target, t, who = alice) =>
  make(who, { kind: 'invalidate', root: root.cid, target: target.cid, createdAt: at(t), note: `gone ${t}` })

const resolve = (root, items) => {
  const held = new Map(items.map((i) => [i.cid, i.record]))
  return resolveLineage(root.cid, items, (cid) => held.get(cid) ?? null)
}
const summary = (l) => ({
  versions: l.versions.map((v) => [v.cid, v.status]),
  head: l.head,
  withdrawn: l.withdrawn,
  annotations: l.annotations.map((a) => a.cid),
  rejected: l.rejected
})
const permutations = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])))

test('a root alone is its own current version', () => {
  const root = publish()
  const l = resolve(root, [root])
  assert.deepEqual(l, {
    root: root.cid,
    author: alice.author,
    versions: [{ cid: root.cid, record: root.record, status: 'current' }],
    head: root.cid,
    withdrawn: null,
    annotations: [],
    rejected: []
  })
})

test('a chain of patches ends at the last, whatever the order of the items', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const p2 = patch(root, p1, 'two', 2)
  for (const items of permutations([root, p1, p2])) {
    assert.deepEqual(summary(resolve(root, items)), {
      versions: [[root.cid, 'superseded'], [p1.cid, 'superseded'], [p2.cid, 'current']],
      head: p2.cid, withdrawn: null, annotations: [], rejected: []
    })
  }
})

test('of two patches of one target the later one in the author chain wins, even with an earlier createdAt', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 5)
  const p2 = patch(root, root, 'two', 3, { prev: p1.cid })
  const l = resolve(root, [root, p1, p2])
  assert.equal(l.head, p2.cid)
  assert.deepEqual(l.versions.map((v) => [v.cid, v.status]), [[root.cid, 'superseded'], [p2.cid, 'current'], [p1.cid, 'superseded']])
})

test('without a prev link the later createdAt wins, and on equal createdAt the larger CID', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const p2 = patch(root, root, 'two', 2)
  assert.equal(resolve(root, [root, p1, p2]).head, p2.cid)
  const q1 = patch(root, root, 'three', 4)
  const q2 = patch(root, root, 'four', 4)
  const larger = q1.cid > q2.cid ? q1 : q2
  assert.equal(resolve(root, [root, q1, q2]).head, larger.cid)
  assert.equal(resolve(root, [q2, q1, root]).head, larger.cid)
})

test('a patch another sibling reaches through prev drops out before the times are compared, in any order', () => {
  const root = publish()
  const s1 = patch(root, root, 'one', 5)
  const s2 = patch(root, root, 'two', 3, { prev: s1.cid })
  const s3 = patch(root, root, 'three', 4)
  // s2 is later than s1 in the author's chain, so s1 drops out; of s2 and s3 the later createdAt (s3) is current
  for (const items of permutations([root, s1, s2, s3])) {
    const l = resolve(root, items)
    assert.equal(l.head, s3.cid)
    assert.deepEqual(l.versions.map((v) => [v.cid, v.status]), [[root.cid, 'superseded'], [s2.cid, 'superseded'], [s3.cid, 'current'], [s1.cid, 'superseded']])
  }
})

test('a lookup that returns cyclic prev data still resolves', () => {
  const root = publish()
  const x = cidOf(Buffer.from('x'))
  const y = cidOf(Buffer.from('y'))
  // Each sibling's prev leads into a loop: through x and y, and through the other sibling
  const s1 = patch(root, root, 'one', 1, { prev: x })
  const s2 = patch(root, root, 'two', 2, { prev: y })
  const loop = { [x]: { prev: y }, [y]: { prev: x } }
  assert.equal(resolveLineage(root.cid, [root, s1, s2], (cid) => loop[cid] ?? null).head, s2.cid)
  const both = { [x]: { prev: s2.cid }, [y]: { prev: s1.cid }, [s1.cid]: { prev: x }, [s2.cid]: { prev: y } }
  for (const items of permutations([root, s1, s2])) {
    assert.equal(resolveLineage(root.cid, items, (cid) => both[cid] ?? null).head, s2.cid)
  }
})

test('a patch of the losing sibling stays accepted and superseded; the head does not move to it', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const p2 = patch(root, root, 'two', 2)
  const child = patch(root, p1, 'child', 9)
  const l = resolve(root, [root, p1, p2, child])
  assert.equal(l.head, p2.cid)
  assert.deepEqual(l.versions.map((v) => [v.cid, v.status]), [[root.cid, 'superseded'], [p1.cid, 'superseded'], [p2.cid, 'current'], [child.cid, 'superseded']])
  assert.deepEqual(l.rejected, [])
})

test('a patch by another author is rejected', () => {
  const root = publish()
  const bad = patch(root, root, 'mine now', 1, {}, bob)
  assert.deepEqual(summary(resolve(root, [root, bad])), {
    versions: [[root.cid, 'current']], head: root.cid, withdrawn: null, annotations: [],
    rejected: [{ cid: bad.cid, reason: 'not by the author of the root' }]
  })
})

test('a patch targeting a record of another root is rejected', () => {
  const root = publish()
  const other = publish('other root')
  const stray = patch(root, other, 'stray', 1)
  assert.deepEqual(summary(resolve(root, [root, stray])).rejected, [{ cid: stray.cid, reason: 'targets a record outside this lineage' }])
  assert.equal(resolve(root, [root, stray]).head, root.cid)
})

test('an invalidate by the author on the root withdraws it; the first one stays', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const w1 = invalidate(root, root, 2)
  const w2 = invalidate(root, root, 3)
  const l = resolve(root, [w2, root, w1, p1])
  assert.deepEqual(l.withdrawn, { cid: w1.cid, note: 'gone 2', createdAt: at(2) })
  assert.equal(l.head, p1.cid)
  assert.deepEqual(l.versions.map((v) => [v.cid, v.status]), [[root.cid, 'superseded'], [p1.cid, 'current']])
  assert.deepEqual(l.rejected, [])
})

test('an invalidate that targets a patch, or comes from another author, is rejected', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const onPatch = invalidate(root, p1, 2)
  const foreign = invalidate(root, root, 3, bob)
  const l = resolve(root, [root, p1, onPatch, foreign])
  assert.equal(l.withdrawn, null)
  assert.deepEqual(l.rejected, [
    { cid: onPatch.cid, reason: 'must target the root' },
    { cid: foreign.cid, reason: 'not by the author of the root' }
  ].sort((a, b) => (a.cid < b.cid ? -1 : 1)))
})

test('annotations from any author are listed in time order; one on a rejected patch is rejected', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const bad = patch(root, root, 'bad', 2, {}, bob)
  const a1 = annotate(root, p1, 6, bob)
  const a2 = annotate(root, root, 4)
  const a3 = annotate(root, root, 5, bob)
  const onBad = annotate(root, bad, 7)
  const l = resolve(root, [onBad, a1, a3, bad, a2, p1, root])
  assert.deepEqual(l.annotations.map((a) => a.cid), [a2.cid, a3.cid, a1.cid])
  assert.deepEqual(l.rejected, [
    { cid: bad.cid, reason: 'not by the author of the root' },
    { cid: onBad.cid, reason: 'targets a record outside this lineage' }
  ].sort((a, b) => (a.cid < b.cid ? -1 : 1)))
})

test('records of another root and a second publish are not part of the lineage', () => {
  const root = publish()
  const other = publish('other')
  const foreignPatch = patch(other, other, 'x', 1)
  const l = resolve(root, [root, other, foreignPatch])
  assert.deepEqual(l.rejected.map((r) => r.reason), ['not part of this lineage', 'not part of this lineage'])
  assert.equal(l.versions.length, 1)
})

test('a missing root throws', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  assert.throws(() => resolve(root, [p1]), /Root record not found/)
})

test('a patch signed after the withdrawal is rejected, whatever the order of the items', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const w = invalidate(root, root, 2)
  const p2 = patch(root, p1, 'two', 3)
  const p3 = patch(root, p2, 'three', 1)
  const expected = {
    versions: [[root.cid, 'superseded'], [p1.cid, 'current']],
    head: p1.cid,
    withdrawn: { cid: w.cid, note: w.record.note, createdAt: w.record.createdAt },
    annotations: [],
    rejected: [
      { cid: p2.cid, reason: 'signed after the withdrawal' },
      { cid: p3.cid, reason: 'targets a record outside this lineage' }
    ].sort((a, b) => (a.cid < b.cid ? -1 : 1))
  }
  for (const items of permutations([root, p1, w, p2, p3])) assert.deepEqual(summary(resolve(root, items)), expected)
})

test('a patch dated before the withdrawal but reaching it through prev is rejected', () => {
  const root = publish()
  const w = invalidate(root, root, 5)
  const sneaky = patch(root, root, 'sneaky', 3, { prev: w.cid })
  const l = resolve(root, [root, w, sneaky])
  assert.equal(l.head, root.cid)
  assert.deepEqual(l.rejected, [{ cid: sneaky.cid, reason: 'signed after the withdrawal' }])
})

test('a patch dated the same as the withdrawal and not reaching it is not after it', () => {
  const root = publish()
  const w = invalidate(root, root, 2)
  const same = patch(root, root, 'same', 2)
  const l = resolve(root, [root, w, same])
  assert.equal(l.head, same.cid)
  assert.deepEqual(l.rejected, [])
})

test('items listed twice count once, rejected ones included', () => {
  const root = publish()
  const p1 = patch(root, root, 'one', 1)
  const w = invalidate(root, root, 2)
  const p2 = patch(root, p1, 'two', 3)
  const stray = publish('stray', bob, 1)
  const once = resolve(root, [root, p1, w, p2, stray])
  assert.deepEqual(resolve(root, [root, p1, w, p2, stray, root, p1, w, p2, stray]), once)
  assert.equal(once.rejected.length, 2)
})

test('a patch dated before every withdrawal but reaching a later one through prev is rejected', () => {
  const root = publish()
  const w1 = invalidate(root, root, 5)
  const w2 = invalidate(root, root, 9)
  // Signed on a machine whose clock ran behind, after w2 in the author's chain (but not after w1)
  const sneaky = patch(root, root, 'sneaky', 3, { prev: w2.cid })
  for (const items of permutations([root, w1, w2, sneaky])) {
    const l = resolve(root, items)
    assert.equal(l.head, root.cid)
    assert.deepEqual(l.withdrawn, { cid: w1.cid, note: w1.record.note, createdAt: w1.record.createdAt })
    assert.deepEqual(l.rejected, [{ cid: sneaky.cid, reason: 'signed after the withdrawal' }])
  }
})

test('many patches of one version in a long author chain resolve with one walk of the chain, not one per pair', () => {
  const root = publish()
  const fillers = new Map()
  let prev = root.cid
  const siblings = []
  // 60 patches of the root, each 200 records of other roots after the one before it in the author's chain
  for (let i = 0; i < 60; i++) {
    for (let j = 0; j < 200; j++) {
      const cid = cidOf(Buffer.from(`filler ${i} ${j}`))
      fillers.set(cid, { prev })
      prev = cid
    }
    const sibling = patch(root, root, `v${i}`, 59 - i, { prev })
    siblings.push(sibling)
    prev = sibling.cid
  }
  const held = new Map([root, ...siblings].map((r) => [r.cid, r.record]))
  let lookups = 0
  const lookup = (cid) => {
    lookups++
    return held.get(cid) ?? fillers.get(cid) ?? null
  }
  const l = resolveLineage(root.cid, [root, ...siblings], lookup)
  // The last in the chain wins although it has the earliest createdAt
  assert.equal(l.head, siblings[59].cid)
  assert.ok(lookups <= 2 * (fillers.size + siblings.length), `${lookups} lookups`)
})
