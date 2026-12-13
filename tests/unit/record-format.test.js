// Published record format: canonical bytes, CID, signature and verification.
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const {
  MAX_RECORD_BYTES, canonicalBytes, cidOf, signingMessage, buildRecord, verifyRecord, snapshotOf, snapshotHash, snapshotProblem, contentHash, cidDigest
} = require('../../server/services/federation/records/record-format')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const author = bs58.encode(publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))

// Second format v1 fixture (see the test that uses them): literal bytes, signing message and CID
// In the bytes: U+0001 is escaped as \u0001 (lower-case hex), " and \ are escaped, U+2028, U+00E9, U+1F600 and U+FFFF
// are raw UTF-8. These literals are format v1: a change that makes them fail is a format break, not a test to update.
const FIXTURE_2_BYTES = '{"author":"GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB","createdAt":"2026-12-11T00:00:00.000Z","kind":"publish","memory":{"category":"emergence","context":"","importance":0.1,"stage":null,"tags":["\u{1F600}","￿"],"text":"Q\u{1F600} \\u0001 \\" \\\\   é","timestamp":"2026-12-10T00:00:00.000Z"},"note":null,"prev":null,"root":null,"sig":"23TH5UnAiDwWjqVNRv4h5FtF5MrPNFvyRg257F7RfPhvZj52uCzLfJqvZ89AQobkefnWSF6vFhjnNwuBm4AoXzPM","target":null,"type":"void-record","v":1}'
const FIXTURE_2_MESSAGE = 'void-record:v1:bcb16c958505bc64e578398c04e669133159c462efd5266316ee84c03c8652fe'
const FIXTURE_2_CID = 'bafkreicjtzb7aaprenoggz7v26xuqp4k4wto47stx4qyfucopalllwy6zi'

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

// These literals (FIXTURE_2_*) are format v1 too: string escaping, UTF-16 tag order and number form are pinned.
// A change that makes this test fail is a format break, not a test to update.
test('format v1 fixture: escaping, non-BMP text and tag order are pinned', () => {
  const memory = {
    text: 'Q\u{1F600} \u0001 " \\   é',
    context: '',
    category: 'emergence',
    tags: ['￿', '\u{1F600}'],
    importance: 0.1,
    stage: null,
    timestamp: '2026-12-10T00:00:00.000Z'
  }
  const { record, bytes, cid } = buildRecord({ ...sample(), memory }, sign)
  // UTF-16 code-unit order puts the surrogate pair (0xD83D...) before U+FFFF
  assert.deepEqual(record.memory.tags, ['\u{1F600}', '￿'])
  const { sig, ...unsigned } = record
  assert.equal(bytes.toString(), FIXTURE_2_BYTES)
  assert.equal(signingMessage(unsigned), FIXTURE_2_MESSAGE)
  assert.equal(cid, FIXTURE_2_CID)
  assert.deepEqual(verifyRecord(Buffer.from(FIXTURE_2_BYTES), FIXTURE_2_CID), { ok: true, record: { ...unsigned, sig }, cid })
})

test('canonical numbers use the ECMAScript form', () => {
  assert.equal(canonicalBytes({ a: 1e-7, b: 0.1 }).toString(), '{"a":1e-7,"b":0.1}')
  const { bytes, cid, record } = buildRecord({ ...sample(), memory: { ...sample().memory, importance: 1e-7 } }, sign)
  assert.match(bytes.toString(), /"importance":1e-7,/)
  assert.deepEqual(verifyRecord(bytes, cid), { ok: true, record, cid })
})

// Sign a record object as given, bypassing buildRecord's checks, to see what verifyRecord makes of it
const signedBytes = (fields) => {
  const unsigned = { type: 'void-record', v: 1, ...sample(), ...fields }
  return canonicalBytes({ ...unsigned, sig: sign(signingMessage(unsigned)) })
}

test('a string that is not well-formed Unicode (a lone surrogate) is refused, naming the field', () => {
  const memory = sample().memory
  const cases = [
    [{ memory: { ...memory, text: 'a\uD800b' } }, /text/],
    [{ memory: { ...memory, context: 'x\uDC00' } }, /context/],
    [{ memory: { ...memory, tags: ['a', 'b\uD83D'] } }, /tags/],
    [{ kind: 'annotate', memory: null, prev: null, root: buildRecord(sample(), sign).cid, target: buildRecord(sample(), sign).cid, note: 'n\uDFFF' }, /note/]
  ]
  for (const [fields, field] of cases) {
    const result = verifyRecord(signedBytes(fields))
    assert.equal(result.ok, false, `accepted ${field}`)
    assert.match(result.error, field)
    assert.match(result.error, /Unicode/)
    assert.throws(() => buildRecord({ ...sample(), ...fields }, sign), field)
  }
})

test('createdAt and timestamp must be exactly YYYY-MM-DDTHH:mm:ss.sssZ', () => {
  for (const t of ['+012026-12-10T00:00:00.000Z', '-000001-01-01T00:00:00.000Z']) {
    assert.equal(new Date(t).toISOString(), t) // round-trips, so only the pattern refuses it
    const created = verifyRecord(signedBytes({ createdAt: t }))
    assert.equal(created.ok, false)
    assert.match(created.error, /createdAt/)
    const stamped = verifyRecord(signedBytes({ memory: { ...sample().memory, timestamp: t } }))
    assert.equal(stamped.ok, false)
    assert.match(stamped.error, /timestamp/)
  }
})

test('prev, root and target must be CIDv1 raw sha2-256 base32 with zero pad bits', () => {
  const { cid } = buildRecord(sample(), sign)
  const last = 'abcdefghijklmnopqrstuvwxyz234567'.indexOf(cid.at(-1))
  const padBitsSet = `${cid.slice(0, -1)}${'abcdefghijklmnopqrstuvwxyz234567'[last | 1]}`
  const ninthOutOfRange = `bafkreiz${cid.slice(8)}` // the 8th character holds 2 bits of the prefix: only a-h are possible
  for (const bad of [padBitsSet, ninthOutOfRange]) {
    const result = verifyRecord(signedBytes({ prev: bad }))
    assert.equal(result.ok, false, bad)
    assert.match(result.error, /prev/)
  }
  assert.equal(verifyRecord(signedBytes({ prev: cid })).ok, true)
  assert.equal(verifyRecord(signedBytes({ prev: 'bafkreifjjcie6lypi6ny7amxnfftagclbuxndqonfipmb64f2km2devei4' })).ok, true)
})

// The y coordinates of the eight small-order points, sign bit clear (libsodium's ge25519_has_small_order list)
const SMALL_ORDER_Y = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'
]
const withSign = (hex) => `${hex.slice(0, 62)}${(parseInt(hex.slice(62), 16) | 0x80).toString(16)}`
const SMALL_ORDER_KEYS = SMALL_ORDER_Y.flatMap((y) => [y, withSign(y)])

// Independent check of the list: decode each encoding and multiply it by 8 on the curve (affine BigInt arithmetic)
const P = (1n << 255n) - 19n
const mod = (a) => ((a % P) + P) % P
const pow = (b, e) => { let r = 1n; b = mod(b); for (; e > 0n; e >>= 1n) { if (e & 1n) r = mod(r * b); b = mod(b * b) } return r }
const inv = (a) => pow(a, P - 2n)
const D = mod(-121665n * inv(121666n))
const decodePoint = (hex) => {
  const b = Buffer.from(hex, 'hex')
  const sign = b[31] >> 7
  b[31] &= 0x7f
  const y = mod(BigInt(`0x${Buffer.from(b).reverse().toString('hex')}`))
  const x2 = mod((y * y - 1n) * inv(D * y * y + 1n))
  let x = pow(x2, (P + 3n) / 8n)
  if (mod(x * x - x2) !== 0n) x = mod(x * pow(2n, (P - 1n) / 4n))
  if (mod(x * x - x2) !== 0n) return null
  return { x: x !== 0n && Number(x & 1n) !== sign ? mod(-x) : x, y }
}
const addPoints = (a, b) => {
  const t = mod(D * a.x * b.x * a.y * b.y)
  return { x: mod((a.x * b.y + a.y * b.x) * inv(1n + t)), y: mod((a.y * b.y + a.x * b.x) * inv(1n - t)) }
}

test('the small-order list is the 14 encodings of the 8 points of order dividing 8', () => {
  const points = new Set()
  for (const hex of SMALL_ORDER_KEYS) {
    let q = decodePoint(hex)
    points.add(`${q.x}:${q.y}`)
    for (let i = 0; i < 3; i++) q = addPoints(q, q)
    assert.deepEqual(q, { x: 0n, y: 1n }, `${hex} times 8 is not the identity`)
  }
  assert.equal(new Set(SMALL_ORDER_KEYS).size, 14)
  assert.equal(points.size, 8)
  // The fixture author is a real key and is not small order
  let q = decodePoint(Buffer.from(publicKey).toString('hex'))
  for (let i = 0; i < 3; i++) q = addPoints(q, q)
  assert.notDeepEqual(q, { x: 0n, y: 1n })
})

test('an author that is a small-order point is refused', () => {
  // With the identity as key, R = identity and S = 0 "verify" for any message under the plain Ed25519 equation
  const identity = Buffer.concat([Buffer.from([1]), Buffer.alloc(31)])
  const unsigned = { type: 'void-record', v: 1, ...sample(), author: bs58.encode(identity) }
  const forged = bs58.encode(Buffer.concat([identity, Buffer.alloc(32)]))
  const result = verifyRecord(canonicalBytes({ ...unsigned, sig: forged }))
  assert.equal(result.ok, false)
  assert.match(result.error, /author/)
  for (const hex of SMALL_ORDER_KEYS) {
    const author = bs58.encode(Buffer.from(hex, 'hex'))
    assert.match(verifyRecord(signedBytes({ author })).error, /author/, hex)
    assert.throws(() => buildRecord({ ...sample(), author }, sign), /author/)
  }
})

test('cidDigest reads the sha2-256 digest from every accepted CID spelling', () => {
  const { cidDigest } = require('../../server/services/federation/records/record-format')
  const { bytes, cid } = buildRecord(sample(), sign)
  const digest = require('crypto').createHash('sha256').update(bytes).digest()
  const hex = digest.toString('hex')
  const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
  const base32 = (buf) => {
    let bits = ''
    for (const byte of buf) bits += byte.toString(2).padStart(8, '0')
    return bits.padEnd(Math.ceil(bits.length / 5) * 5, '0').match(/.{5}/g).map((b) => B32[parseInt(b, 2)]).join('')
  }
  const multihash = Buffer.concat([Buffer.from([0x12, 0x20]), digest])
  const v1 = (codec) => Buffer.concat([Buffer.from([0x01, ...codec]), multihash])
  const last = B32.indexOf(cid.at(-1))
  const spellings = {
    plain: cid,
    'base32 upper': `B${cid.slice(1).toUpperCase()}`,
    base58btc: `z${bs58.encode(v1([0x55]))}`,
    base16: `f${v1([0x55]).toString('hex')}`,
    'base16 upper': `F${v1([0x55]).toString('hex').toUpperCase()}`,
    base36: `k${BigInt(`0x${v1([0x55]).toString('hex')}`).toString(36)}`,
    'base36 upper': `K${BigInt(`0x${v1([0x55]).toString('hex')}`).toString(36).toUpperCase()}`,
    'dag-pb codec': `b${base32(v1([0x70]))}`,
    'two-byte codec varint (dag-json 0x0129)': `b${base32(v1([0xa9, 0x02]))}`,
    'CIDv0 base58': bs58.encode(multihash),
    'CIDv0 bytes in base32': `b${base32(multihash)}`,
    'trailing pad bits set': `${cid.slice(0, -1)}${B32[last | 3]}`
  }
  assert.equal(spellings['dag-pb codec'].startsWith('bafybei'), true)
  assert.equal(spellings['CIDv0 base58'].startsWith('Qm'), true)
  for (const [name, token] of Object.entries(spellings)) assert.equal(cidDigest(token), hex, name)

  const sha512 = Buffer.concat([Buffer.from([0x01, 0x55, 0x13, 0x40]), Buffer.alloc(64, 1)])
  const garbage = [
    undefined, null, 42, '', 'b', 'hello', `${cid}a`, cid.slice(0, -2), `x${cid.slice(1)}`, `b${cid.slice(1)}!`,
    `b${base32(sha512)}`, `b${base32(Buffer.concat([v1([0x55]), Buffer.from([0])]))}`,
    `b${base32(Buffer.concat([Buffer.from([0x02, 0x55]), multihash]))}`, `f${v1([0x55]).toString('hex')}0`,
    `Qm${'0'.repeat(44)}`, `/ipfs/${cid}`, `${cid}&recursive=true`
  ]
  for (const token of garbage) assert.equal(cidDigest(token), null, String(token))
})

test('timestamps normalise only from a full ISO 8601 date-time with a zone', () => {
  const memory = { content: { text: 'T' }, category: 'emergence', tags: [], importance: 0.5, stage: null }
  const stamp = (timestamp) => snapshotOf({ ...memory, timestamp }).timestamp
  assert.equal(stamp('2026-12-10T01:00:00+01:00'), '2026-12-10T00:00:00.000Z')
  assert.equal(stamp('2026-12-10T00:00:00.123000000Z'), '2026-12-10T00:00:00.123Z')
  assert.equal(stamp('2026-12-10T00:00:00Z'), '2026-12-10T00:00:00.000Z')
  for (const raw of ['2026-12-10T00:00:00', 'Dec 10 2026', 2020, null]) {
    assert.equal(stamp(raw), raw)
    assert.match(snapshotProblem(snapshotOf({ ...memory, timestamp: raw })), /timestamp/)
  }
})

test('contentHash ignores the timestamp and nothing else', () => {
  const s = sample().memory
  assert.equal(contentHash(s), contentHash({ ...s, timestamp: '2020-01-01T00:00:00.000Z' }))
  assert.notEqual(contentHash(s), contentHash({ ...s, text: s.text + '!' }))
  assert.notEqual(contentHash(s), snapshotHash(s))
})

test('cidDigest refuses a token over 128 characters without decoding it', (t) => {
  // record-format decodes base58 through this same module object, so the spy sees every base58 decode
  const decode = t.mock.method(bs58, 'decodeUnsafe')
  const valid = `z${bs58.encode(Buffer.from(`01551220${cidDigest(FIXTURE_2_CID)}`, 'hex'))}`
  assert.equal(cidDigest(valid), cidDigest(FIXTURE_2_CID))
  assert.equal(decode.mock.callCount(), 1)
  decode.mock.resetCalls()
  for (const long of ['z' + '1'.repeat(128), 'z' + '1'.repeat(200000)]) assert.equal(cidDigest(long), null)
  assert.equal(decode.mock.callCount(), 0)
  assert.equal(cidDigest('b' + 'a'.repeat(128)), null)
  assert.equal(cidDigest(FIXTURE_2_CID), cidDigest(FIXTURE_2_CID.toUpperCase()))
  assert.match(cidDigest(FIXTURE_2_CID), /^[0-9a-f]{64}$/)
})

test('a timestamp naming a date that does not exist is not normalised', () => {
  const m = { content: { text: 'T' }, category: 'emergence', tags: [], importance: 0.5, stage: 1 }
  assert.equal(snapshotOf({ ...m, timestamp: '2026-02-30T00:00:00Z' }).timestamp, '2026-02-30T00:00:00Z')
  assert.match(snapshotProblem(snapshotOf({ ...m, timestamp: '2026-02-30T00:00:00Z' })), /timestamp/)
  assert.equal(snapshotOf({ ...m, timestamp: '2024-02-29T00:00:00Z' }).timestamp, '2024-02-29T00:00:00.000Z')
  assert.equal(snapshotOf({ ...m, timestamp: '2026-12-10T23:30:00-02:00' }).timestamp, '2026-12-11T01:30:00.000Z')
})
