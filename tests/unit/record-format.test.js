// Published record format: canonical bytes, CID, signature and verification.
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const {
  MAX_RECORD_BYTES, canonicalBytes, cidOf, signingMessage, buildRecord, verifyRecord, snapshotOf, snapshotHash, snapshotProblem
} = require('../../server/services/federation/records/record-format')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const author = bs58.encode(publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))

const sample = () => ({
  kind: 'publish',
  author,
  createdAt: '2026-12-11T00:00:00.000Z',
  prev: null,
  root: null,
  target: null,
  memory: { text: 'The loom holds.', context: '', category: 'emergence', tags: ['a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' },
  note: null
})

test('canonical bytes sort keys at every depth and carry no whitespace', () => {
  assert.equal(canonicalBytes({ b: 1, a: { d: null, c: 'x' } }).toString(), '{"a":{"c":"x","d":null},"b":1}')
})

test('canonical bytes refuse undefined, non-finite numbers and non-plain values', () => {
  assert.throws(() => canonicalBytes({ a: undefined }))
  assert.throws(() => canonicalBytes({ a: NaN }))
  assert.throws(() => canonicalBytes({ a: new Date() }))
})

test('cidOf is CIDv1 raw sha2-256 in base32', () => {
  // the well-known CID of the 12 bytes "hello world\n" added with --cid-version=1 --raw-leaves
  assert.equal(cidOf(Buffer.from('hello world\n')), 'bafkreifjjcie6lypi6ny7amxnfftagclbuxndqonfipmb64f2km2devei4')
})

test('a built record verifies and its cid is stable', () => {
  const a = buildRecord(sample(), sign)
  const b = buildRecord(sample(), sign)
  assert.equal(a.cid, b.cid)
  assert.match(a.cid, /^bafkrei[a-z2-7]{52}$/)
  assert.deepEqual(verifyRecord(a.bytes, a.cid), { ok: true, record: a.record, cid: a.cid })
})

test('tags are stored sorted', () => {
  assert.deepEqual(buildRecord({ ...sample(), memory: { ...sample().memory, tags: ['b', 'a'] } }, sign).record.memory.tags, ['a', 'b'])
})

test('verification fails for each kind of damage', () => {
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const bad = (change) => verifyRecord(canonicalBytes({ ...record, ...change }))
  assert.match(verifyRecord(bytes, cidOf(Buffer.from('x'))).error, /CID/)
  assert.match(bad({ memory: { ...record.memory, text: 'changed' } }).error, /signature/i)
  assert.match(bad({ extra: 1 }).error, /field/i)
  assert.match(bad({ kind: 'delete' }).error, /kind/i)
  assert.match(verifyRecord(Buffer.from(JSON.stringify(record, null, 2))).error, /canonical/i)
  assert.match(verifyRecord(Buffer.alloc(MAX_RECORD_BYTES + 1, 0x20)).error, /64 KiB/)
  assert.match(verifyRecord(Buffer.from('not json')).error, /JSON/)
  assert.equal(verifyRecord(bytes, cid).ok, true)
})

test('each kind requires its own fields', () => {
  const build = (over) => () => buildRecord({ ...sample(), ...over }, sign)
  assert.throws(build({ root: 'bafkreix' }), /publish/)
  assert.throws(build({ kind: 'patch' }), /patch/)
  assert.throws(build({ kind: 'annotate', memory: null }), /annotate/)
  assert.throws(build({ kind: 'invalidate', memory: null }), /invalidate/)
})

test('snapshot bounds come from the inbox and name the field', () => {
  const s = sample().memory
  assert.equal(snapshotProblem(s), null)
  assert.match(snapshotProblem({ ...s, text: '' }), /text/)
  assert.match(snapshotProblem({ ...s, text: 'x'.repeat(4001) }), /text/)
  assert.match(snapshotProblem({ ...s, context: 'x'.repeat(1001) }), /context/)
  assert.match(snapshotProblem({ ...s, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }), /tags/)
  assert.match(snapshotProblem({ ...s, importance: 2 }), /importance/)
  assert.match(snapshotProblem({ ...s, stage: 9 }), /stage/)
  assert.match(snapshotProblem({ ...s, category: 'Bad Category' }), /category/)
})

test('snapshotOf reads the memory-service shape and snapshotHash ignores tag order', () => {
  const memory = { id: 'm1', content: { text: 'T', context: 'C', impact: 'i' }, category: 'emergence', tags: ['b', 'a'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z', embedding: [1] }
  assert.deepEqual(snapshotOf(memory), { text: 'T', context: 'C', category: 'emergence', tags: ['a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
  assert.equal(snapshotHash(snapshotOf(memory)), snapshotHash(snapshotOf({ ...memory, tags: ['a', 'b'] })))
})

// These literals are format v1 (Ed25519 signing is deterministic under the fixed seed). A change that makes
// this test fail is a format break, not a test to update.
test('format v1 fixture: canonical bytes, signing message and CID are pinned', () => {
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const { sig, ...unsigned } = record
  assert.equal(
    bytes.toString(),
    '{"author":"GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB","createdAt":"2026-12-11T00:00:00.000Z","kind":"publish","memory":{"category":"emergence","context":"","importance":0.5,"stage":1,"tags":["a","b"],"text":"The loom holds.","timestamp":"2026-12-10T00:00:00.000Z"},"note":null,"prev":null,"root":null,"sig":"5Dbv2xZ54rrcnJwwQUBLqeAwkgySdMaQD8w2xvkDbL7fmr95tDzstWk6RZw6KqXywwRvq35rv711tnzoHjVA3SfD","target":null,"type":"void-record","v":1}'
  )
  assert.equal(signingMessage(unsigned), 'void-record:v1:d03a9ce9ad0cc452be464a2fe866eda54f95268725293f912c4b02786f2d8463')
  assert.equal(cid, 'bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e')
})

test('snapshotOf normalises the Neo4j driver timestamp forms and leaves an unparseable one for snapshotProblem', () => {
  const memory = { content: { text: 'T' }, category: 'emergence', tags: [], importance: 0.5, stage: null }
  assert.equal(snapshotOf({ ...memory, timestamp: '2026-12-10T00:00:00.123000000Z' }).timestamp, '2026-12-10T00:00:00.123Z')
  assert.equal(snapshotOf({ ...memory, timestamp: '2026-12-10T00:00:00Z' }).timestamp, '2026-12-10T00:00:00.000Z')
  assert.equal(snapshotProblem(snapshotOf({ ...memory, timestamp: '2026-12-10T00:00:00Z' })), null)
  assert.match(snapshotProblem(snapshotOf({ ...memory, timestamp: 'yesterday' })), /timestamp/)
})

test('snapshotOf sorts and de-duplicates tags; snapshotProblem rejects unsorted or duplicate tags', () => {
  const memory = { content: { text: 'T' }, category: 'emergence', tags: ['b', 'a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' }
  assert.deepEqual(snapshotOf(memory).tags, ['a', 'b'])
  const s = sample().memory
  assert.match(snapshotProblem({ ...s, tags: ['b', 'a'] }), /tags/)
  assert.match(snapshotProblem({ ...s, tags: ['a', 'a'] }), /tags/)
})

test('verification rejects a record whose canonical bytes carry unsorted or duplicate tags', () => {
  const { record } = buildRecord(sample(), sign)
  for (const tags of [['b', 'a'], ['a', 'a']]) {
    const result = verifyRecord(canonicalBytes({ ...record, memory: { ...record.memory, tags } }))
    assert.equal(result.ok, false)
    assert.match(result.error, /tags/)
  }
})

test('a signature with S + L (malleable encoding) is rejected', () => {
  const { record } = buildRecord(sample(), sign)
  const L = (1n << 252n) + 27742317777372353535851937790883648493n
  const sigBytes = Buffer.from(bs58.decode(record.sig))
  const s = BigInt(`0x${Buffer.from(sigBytes.subarray(32)).reverse().toString('hex')}`) + L
  const sPlusL = Buffer.from(s.toString(16).padStart(64, '0'), 'hex').reverse()
  const forged = bs58.encode(Buffer.concat([sigBytes.subarray(0, 32), sPlusL]))
  const result = verifyRecord(canonicalBytes({ ...record, sig: forged }))
  assert.equal(result.ok, false)
  assert.match(result.error, /signature/i)
  assert.equal(verifyRecord(canonicalBytes({ ...record, sig: bs58.encode(sigBytes.subarray(0, 63)) })).ok, false)
})

test('verifyRecord accepts a Uint8Array', () => {
  const { bytes, cid } = buildRecord(sample(), sign)
  assert.equal(verifyRecord(new Uint8Array(bytes), cid).ok, true)
})

test('patch, annotate and invalidate records build and verify', () => {
  const root = buildRecord(sample(), sign)
  const base = { ...sample(), prev: root.cid, root: root.cid, target: root.cid }
  const patch = buildRecord({ ...base, kind: 'patch', memory: { ...sample().memory, text: 'Edited.' }, note: 'typo' }, sign)
  const annotate = buildRecord({ ...base, kind: 'annotate', memory: null, note: 'I agree.' }, sign)
  const invalidate = buildRecord({ ...base, kind: 'invalidate', memory: null, note: null }, sign)
  for (const built of [patch, annotate, invalidate]) {
    assert.deepEqual(verifyRecord(built.bytes, built.cid), { ok: true, record: built.record, cid: built.cid })
  }
})

test('KINDS is frozen', () => {
  assert.equal(Object.isFrozen(require('../../server/services/federation/records/record-format').KINDS), true)
})
