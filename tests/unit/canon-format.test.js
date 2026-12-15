// Canon document format v1 (ADR 0028): shape, canonical bytes, signature, CID and the pinned test vector.
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildCanonDoc, verifyCanonDoc, signingMessage, canonOf, canonScope } = require('../../server/services/federation/canons/canon-format')
const { canonicalBytes, cidOf } = require('../../server/services/federation/records/record-format')

const keyOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { key: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const seven = keyOf(7)
const RECORD = 'bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e'

// Format v1 fixture: the bytes, signing message and CID of a genesis signed by the all-0x07 seed. These literals are
// the format: a change that makes them fail is a format break, not a test to update.
const FIXTURE_BYTES = '{"accepts":[],"add":null,"author":"GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB","canon":null,"createdAt":"2026-12-13T00:00:00.000Z","description":null,"kind":"version","name":"The Loom","note":null,"prev":null,"records":["bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e"],"remove":null,"seq":1,"sig":"4ByoyHu4T2cModCyEbMSXt6uruFnUq8E6D5cKYqqnjmKfHwLnfWySn8GVGM3bb9oA33Ex8F23UCxULY3ukMh8BbS","stewards":["GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB"],"target":null,"threshold":1,"type":"void-canon","v":1}'
const FIXTURE_MESSAGE = 'void-canon:v1:dfeb04783323263b23f46dc9180681f114803a5d2eb4f207a65236ca151fd4b8'
const FIXTURE_CID = 'bafkreiffpnjpyhcrcmjkszxyjnbd63lvm4hictvujyzfkwx6lkikyrktdy'

const genesis = (fields = {}, signer = seven) => buildCanonDoc({
  kind: 'version', author: signer.key, createdAt: '2026-12-13T00:00:00.000Z', seq: 1, prev: null, name: 'The Loom',
  description: null, stewards: [signer.key], threshold: 1, records: [RECORD], accepts: [], note: null, ...fields
}, signer.sign)

test('the format v1 fixture reproduces byte for byte and verifies', () => {
  const built = genesis()
  assert.equal(built.bytes.toString('utf-8'), FIXTURE_BYTES)
  assert.equal(built.cid, FIXTURE_CID)
  const { sig, ...unsigned } = built.doc
  assert.equal(signingMessage(unsigned), FIXTURE_MESSAGE)
  assert.deepEqual(verifyCanonDoc(Buffer.from(FIXTURE_BYTES), FIXTURE_CID), { ok: true, doc: JSON.parse(FIXTURE_BYTES), cid: FIXTURE_CID })
})

test('the signing message is domain-separated from published records', () => {
  assert.match(FIXTURE_MESSAGE, /^void-canon:v1:[0-9a-f]{64}$/)
})

test('a genesis names its own canon; later documents name it', () => {
  const g = genesis()
  assert.equal(canonOf(g.doc, g.cid), g.cid)
  const approve = buildCanonDoc({ kind: 'approve', author: seven.key, createdAt: '2026-12-13T00:00:01.000Z', canon: g.cid, target: g.cid }, seven.sign)
  assert.equal(canonOf(approve.doc, approve.cid), g.cid)
  assert.equal(canonScope(g.cid), `canon:${g.cid}`)
})

test('stewards are sorted and accepts default to an empty list', () => {
  const other = keyOf(9)
  const built = genesis({ stewards: [seven.key, other.key].reverse(), threshold: 2 })
  assert.deepEqual(built.doc.stewards, [seven.key, other.key].sort())
  assert.deepEqual(built.doc.accepts, [])
})

test('verification catches tampering, a wrong CID, non-canonical bytes and a bad signature', () => {
  const g = genesis()
  assert.equal(verifyCanonDoc(g.bytes, cidOf(Buffer.from('x'))).error, 'Canon document CID does not match the requested CID')
  const spaced = Buffer.from(JSON.stringify(g.doc, null, 1))
  assert.equal(verifyCanonDoc(spaced).error, 'Canon document is not in canonical form')
  const tampered = canonicalBytes({ ...g.doc, name: 'Another' })
  assert.equal(verifyCanonDoc(tampered).error, 'Invalid canon document signature')
  assert.equal(verifyCanonDoc(Buffer.from('{')).error, 'Canon document is not valid JSON')
  assert.equal(verifyCanonDoc(Buffer.alloc(65537, 32)).error, 'Canon document is larger than 64 KiB')
})

test('shape rules: genesis, later versions, approvals and proposals', () => {
  const g = genesis()
  const at = '2026-12-13T00:00:02.000Z'
  const build = (fields) => () => buildCanonDoc({ author: seven.key, createdAt: at, ...fields }, seven.sign)
  assert.throws(genesis.bind(null, { canon: g.cid }), /first version/)
  assert.throws(genesis.bind(null, { threshold: 2 }), /threshold/)
  assert.throws(genesis.bind(null, { stewards: [] }), /stewards/)
  assert.throws(genesis.bind(null, { records: [RECORD, RECORD] }), /repeat/)
  assert.throws(genesis.bind(null, { records: ['QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'] }), /CIDv1/)
  assert.throws(genesis.bind(null, { name: '' }), /name/)
  assert.throws(genesis.bind(null, { name: 'a\u0001b' }), /control/)
  assert.throws(build({ kind: 'version', canon: g.cid, seq: 2, prev: null, name: 'x', stewards: [seven.key], threshold: 1, records: [] }), /later version/)
  assert.throws(build({ kind: 'approve', canon: g.cid, target: null }), /needs canon and target/)
  const approve = build({ kind: 'approve', canon: g.cid, target: g.cid })()
  assert.equal(verifyCanonDoc(canonicalBytes({ ...approve.doc, records: [] })).error, 'Invalid canon document: approve document must have records null')
  assert.throws(build({ kind: 'propose', canon: g.cid, target: g.cid, add: [], remove: [] }), /at least one/)
  assert.throws(build({ kind: 'propose', canon: g.cid, target: g.cid, add: [RECORD], remove: [RECORD] }), /same record/)
  assert.doesNotThrow(build({ kind: 'propose', canon: g.cid, target: g.cid, add: [RECORD], remove: [], note: 'worth keeping' }))
  assert.doesNotThrow(build({ kind: 'version', canon: g.cid, seq: 2, prev: g.cid, name: 'x', stewards: [seven.key], threshold: 1, records: [] }))
})

test('a small-order steward key is refused', () => {
  const smallOrder = bs58.encode(Buffer.alloc(32))
  assert.throws(genesis.bind(null, { stewards: [seven.key, smallOrder].sort(), threshold: 1 }), /small-order|public key/)
})
