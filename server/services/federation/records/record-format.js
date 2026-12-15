// Published record format v1: canonical bytes, content id, signature and verification. Pure functions:
// no files, no network, no wallet. The signer is passed in. Format rules: docs/superpowers/specs/2026-12-11-published-memory-records-design.md
const crypto = require('crypto')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { LIMITS } = require('../../memory-inbox')

const MAX_RECORD_BYTES = 65536
const MAX_NOTE = 2000
// No CID this server reads is longer; cidDigest refuses longer tokens before decoding them
const MAX_CID_TOKEN = 128
const KINDS = Object.freeze(['publish', 'patch', 'annotate', 'invalidate'])
const FIELDS = ['type', 'v', 'kind', 'author', 'createdAt', 'prev', 'root', 'target', 'memory', 'note', 'sig']
const SNAPSHOT_FIELDS = ['text', 'context', 'category', 'tags', 'importance', 'stage', 'timestamp']
// CIDv1, raw codec, sha2-256, base32: the 8th character carries the prefix's last 2 bits and the last one 2 zero pad bits
const CID_PATTERN = /^bafkrei[a-h][a-z2-7]{50}[aeimquy4]$/
// Exactly what toISOString gives for years 0000-9999
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
// The date-time forms a memory timestamp is normalised from: a full date and time with Z or an offset
const ISO_ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/
// The y coordinates (sign bit clear) of the eight Ed25519 points of order dividing 8, canonical and not: the list
// libsodium's ge25519_has_small_order checks. With the sign bit either way they are the 14 small-order encodings.
const SMALL_ORDER_Y = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'
]
// Order of the Ed25519 group; a signature whose S is not below it has a second valid encoding
const GROUP_ORDER = (1n << 252n) + 27742317777372353535851937790883648493n
const SIGNING_PREFIX = 'void-record:v1:'

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest()
const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object') return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}
const sameKeys = (obj, keys) => {
  const have = Object.keys(obj)
  return have.length === keys.length && keys.every(k => Object.hasOwn(obj, k))
}

// JSON with keys sorted at every depth and no whitespace, as UTF-8 bytes. Throws on anything JSON cannot
// carry without ambiguity: undefined, non-finite numbers, functions, dates, class instances.
function canonicalize(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonical bytes cannot carry a non-finite number')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`
  }
  throw new Error(`canonical bytes cannot carry a value of type ${value === undefined ? 'undefined' : typeof value}`)
}

const canonicalBytes = (value) => Buffer.from(canonicalize(value), 'utf-8')

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
function base32(bytes) {
  let bits = 0
  let acc = 0
  let out = ''
  for (const byte of bytes) {
    acc = (acc << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(acc >>> (bits - 5)) & 31]
      bits -= 5
    }
    acc &= (1 << bits) - 1
  }
  if (bits > 0) out += BASE32[(acc << (5 - bits)) & 31]
  return out
}

// CID v1, raw codec (0x55), sha2-256 multihash (0x12 0x20), base32 lower case with the "b" multibase prefix
const cidOf = (bytes) => `b${base32(Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), sha256(bytes)]))}`

// RFC 4648 decoding without padding, any case; the value of the trailing pad bits is ignored, a whole spare character is not
function decodeBits(text, alphabet, bitsPerChar) {
  const bytes = []
  let bits = 0
  let acc = 0
  for (const ch of text.toLowerCase()) {
    const value = alphabet.indexOf(ch)
    if (value < 0) return null
    acc = (acc << bitsPerChar) | value
    bits += bitsPerChar
    if (bits >= 8) {
      bits -= 8
      bytes.push((acc >>> bits) & 0xff)
    }
    acc &= (1 << bits) - 1
  }
  return bits < bitsPerChar ? Buffer.from(bytes) : null
}

// Base-x decoding (base36): leading zero characters are zero bytes, the rest is one big number
function decodeBigBase(text, alphabet) {
  const digits = [...text.toLowerCase()].map((ch) => alphabet.indexOf(ch))
  if (digits.some((d) => d < 0)) return null
  const zeros = digits.findIndex((d) => d !== 0)
  if (zeros < 0) return Buffer.alloc(digits.length)
  const value = digits.slice(zeros).reduce((n, d) => n * BigInt(alphabet.length) + BigInt(d), 0n).toString(16)
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(value.padStart(value.length + (value.length % 2), '0'), 'hex')])
}

const MULTIBASE = {
  b: (s) => decodeBits(s, BASE32, 5),
  B: (s) => decodeBits(s, BASE32, 5),
  f: (s) => decodeBits(s, '0123456789abcdef', 4),
  F: (s) => decodeBits(s, '0123456789abcdef', 4),
  k: (s) => decodeBigBase(s, '0123456789abcdefghijklmnopqrstuvwxyz'),
  K: (s) => decodeBigBase(s, '0123456789abcdefghijklmnopqrstuvwxyz'),
  z: (s) => {
    const bytes = bs58.decodeUnsafe(s)
    return bytes ? Buffer.from(bytes) : null
  }
}

// An unsigned varint at `at`: [value, next offset], or null (at most 8 bytes, so the value stays exact)
function readVarint(bytes, at) {
  let value = 0
  for (let i = 0; i < 8 && at + i < bytes.length; i++) {
    value += (bytes[at + i] & 0x7f) * 2 ** (7 * i)
    if (!(bytes[at + i] & 0x80)) return [value, at + i + 1]
  }
  return null
}

// The multihash a CID token names: { code, digest }, or null when the token is not a CID in a form this server reads.
// CIDv0 (base58btc "Qm..."), or a multibase string (b, B, f, F, k, K, z) holding either a bare sha2-256 multihash
// (CIDv0 bytes) or 0x01, a codec varint (any codec) and a multihash, with no trailing bytes.
function cidMultihash(token) {
  if (typeof token !== 'string' || token.length < 2) return null
  const isV0 = token.length === 46 && token.startsWith('Qm')
  const bytes = isV0 ? MULTIBASE.z(token) : MULTIBASE[token[0]]?.(token.slice(1))
  if (!bytes) return null
  let at = 0
  if (!(bytes.length === 34 && bytes[0] === 0x12 && bytes[1] === 0x20)) {
    if (isV0 || bytes[0] !== 0x01) return null
    const codec = readVarint(bytes, 1)
    if (!codec) return null
    at = codec[1]
  }
  const code = readVarint(bytes, at)
  const length = code && readVarint(bytes, code[1])
  if (!length || bytes.length - length[1] !== length[0]) return null
  return { code: code[0], digest: bytes.subarray(length[1]) }
}

const isCid = (token) => cidMultihash(token) !== null

// The canonical record CID form only: CID v1, raw codec, sha2-256, base32
const isRecordCid = (token) => typeof token === 'string' && CID_PATTERN.test(token) && cidDigest(token) !== null

// The lower-case hex SHA-256 digest a CID token refers to, or null when it is not a CID with a sha2-256 multihash.
// Every spelling of the same block (multibase, CID version, codec) gives the same digest.
const cidDigest = (token) => {
  if (typeof token === 'string' && token.length > MAX_CID_TOKEN) return null
  const multihash = cidMultihash(token)
  return multihash?.code === 0x12 && multihash.digest.length === 32 ? multihash.digest.toString('hex') : null
}

const withoutSig = (record) => {
  const { sig, ...unsigned } = record
  return unsigned
}

const signingMessage = (unsigned) => `${SIGNING_PREFIX}${sha256(canonicalBytes(unsigned)).toString('hex')}`

const sortedTags = (tags) => (Array.isArray(tags) ? [...tags].sort() : tags)

// The memory-service timestamp is the Neo4j driver's string (nine fractional digits, or none); the record
// carries it as toISOString. Only a full date-time with a zone is converted, so no machine time zone and no
// lenient parse decides the signed time; anything else stays as given so snapshotProblem names it.
// A date the written year, month and day name must exist (no 2026-02-30, which Date.parse would roll over).
const isRealDate = (t) => {
  const [year, month, day] = t.slice(0, 10).split('-').map(Number)
  const d = new Date(0)
  d.setUTCFullYear(year, month - 1, day)
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

const isoTimestamp = (t) => (typeof t === 'string' && ISO_ZONED.test(t) && isRealDate(t) && Number.isFinite(Date.parse(t)) ? new Date(t).toISOString() : t)

function snapshotOf(memory) {
  return {
    text: memory.content?.text,
    context: memory.content?.context ?? '',
    category: memory.category,
    tags: sortedTags([...new Set(memory.tags ?? [])]),
    importance: memory.importance,
    stage: memory.stage ?? null,
    timestamp: isoTimestamp(memory.timestamp)
  }
}

const snapshotHash = (snapshot) => sha256(canonicalBytes(snapshot)).toString('hex')

// The identity of what a memory says: the snapshot hash without its timestamp, so a re-stamped copy matches
const contentHash = (snapshot) => {
  const { timestamp, ...content } = snapshot
  return snapshotHash(content)
}

const isIsoUtc = (s) => typeof s === 'string' && ISO_UTC.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s

// Lone surrogates have no UTF-8 form, so every implementation would sign different bytes for them
const isWellFormed = (s) => typeof s !== 'string' || s.isWellFormed()

// The first problem with a memory snapshot, naming the field, or null. Bounds are the inbox's.
function snapshotProblem(s) {
  if (!isPlainObject(s) || !sameKeys(s, SNAPSHOT_FIELDS)) return `memory must have exactly the fields ${SNAPSHOT_FIELDS.join(', ')}`
  const illFormed = SNAPSHOT_FIELDS.find((f) => (Array.isArray(s[f]) ? !s[f].every(isWellFormed) : !isWellFormed(s[f])))
  if (illFormed) return `${illFormed} must be well-formed Unicode (no lone surrogates)`
  if (typeof s.text !== 'string' || s.text.length < 1 || s.text.length > LIMITS.MAX_TEXT) return `text must be 1-${LIMITS.MAX_TEXT} characters`
  if (typeof s.context !== 'string' || s.context.length > LIMITS.MAX_CONTEXT) return `context must be at most ${LIMITS.MAX_CONTEXT} characters`
  if (typeof s.category !== 'string' || !LIMITS.CATEGORY.test(s.category)) return 'category must be a lowercase label such as "social"'
  if (!Array.isArray(s.tags) || s.tags.length > LIMITS.MAX_TAGS) return `tags must be a list of at most ${LIMITS.MAX_TAGS}`
  if (s.tags.some(t => typeof t !== 'string' || t.length < 1 || t.length > LIMITS.MAX_TAG)) return `tags must each be 1-${LIMITS.MAX_TAG} characters`
  if (s.tags.some((t, i) => i > 0 && !(s.tags[i - 1] < t))) return 'tags must be sorted and have no duplicates'
  if (typeof s.importance !== 'number' || !(s.importance >= 0 && s.importance <= 1)) return 'importance must be a number from 0 to 1'
  if (s.stage !== null && !(Number.isInteger(s.stage) && s.stage >= 1 && s.stage <= 5)) return 'stage must be 1 to 5 or null'
  if (!isIsoUtc(s.timestamp)) return 'timestamp must be an ISO 8601 UTC string of the form YYYY-MM-DDTHH:mm:ss.sssZ'
  return null
}

// The problem with a record's note, or null; a null note is no note
function noteProblem(note) {
  if (note === null) return null
  if (typeof note !== 'string' || note.length < 1 || note.length > MAX_NOTE) return `note must be null or 1-${MAX_NOTE} characters`
  if (!isWellFormed(note)) return 'note must be well-formed Unicode (no lone surrogates)'
  return null
}

// What each kind requires of root, target, memory and note: 'null', 'set', or 'opt' (optional)
const KIND_RULES = {
  publish: { root: 'null', target: 'null', memory: 'set', note: 'null' },
  patch: { root: 'set', target: 'set', memory: 'set', note: 'opt' },
  annotate: { root: 'set', target: 'set', memory: 'null', note: 'set' },
  invalidate: { root: 'set', target: 'set', memory: 'null', note: 'opt' }
}

const publicKeyBytes = (s) => {
  const bytes = typeof s === 'string' ? bs58.decodeUnsafe(s) : undefined
  return bytes?.length === 32 ? Buffer.from(bytes) : null
}

// A small-order key lets R = identity, S = 0 "sign" any message; compared with the sign bit cleared, as libsodium does
const isSmallOrder = (key) => {
  const y = Buffer.from(key)
  y[31] &= 0x7f
  return SMALL_ORDER_Y.includes(y.toString('hex'))
}

// The problem with a base58 Ed25519 public key used as an author or steward, or null
const publicKeyProblem = (s) => {
  const key = publicKeyBytes(s)
  if (!key) return 'must be a base58 Ed25519 public key'
  return isSmallOrder(key) ? 'must not be a small-order Ed25519 point' : null
}

// The first problem with a record's fields (everything but whether the signature is valid), or null
function shapeProblem(r) {
  if (!isPlainObject(r) || !sameKeys(r, FIELDS)) return `a record must have exactly the fields ${FIELDS.join(', ')}`
  const illFormed = FIELDS.find((f) => !isWellFormed(r[f]))
  if (illFormed) return `${illFormed} must be well-formed Unicode (no lone surrogates)`
  if (r.type !== 'void-record') return 'type must be "void-record"'
  if (r.v !== 1) return 'v must be 1'
  if (!KINDS.includes(r.kind)) return `unknown kind, expected one of ${KINDS.join(', ')}`
  const key = publicKeyBytes(r.author)
  if (!key) return 'author must be a base58 Ed25519 public key'
  if (isSmallOrder(key)) return 'author must not be a small-order Ed25519 point'
  if (!isIsoUtc(r.createdAt)) return 'createdAt must be an ISO 8601 UTC string of the form YYYY-MM-DDTHH:mm:ss.sssZ'
  const rules = KIND_RULES[r.kind]
  for (const f of ['root', 'target', 'memory', 'note']) {
    if (rules[f] === 'set' && r[f] === null) return `${r.kind} record needs ${f}`
    if (rules[f] === 'null' && r[f] !== null) return `${r.kind} record must have ${f} null`
  }
  for (const f of ['prev', 'root', 'target']) {
    if (r[f] !== null && !(typeof r[f] === 'string' && CID_PATTERN.test(r[f]) && cidDigest(r[f]) !== null)) {
      return `${f} must be null or a CIDv1 raw sha2-256 base32 CID`
    }
  }
  const note = noteProblem(r.note)
  if (note) return note
  if (typeof r.sig !== 'string' || !r.sig) return 'sig must be a base58 signature'
  return r.memory === null ? null : snapshotProblem(r.memory)
}

function signedBy(author, message, sig) {
  try {
    const signature = bs58.decode(sig)
    if (signature.length !== 64) return false
    if (BigInt(`0x${Buffer.from(signature.subarray(32)).reverse().toString('hex')}`) >= GROUP_ORDER) return false
    return nacl.sign.detached.verify(Buffer.from(message, 'utf-8'), signature, bs58.decode(author))
  } catch {
    return false
  }
}

const fail = (error) => ({ ok: false, error })

// The checks every record passes wherever it came from, in order; returns the first failure.
function verifyRecord(input, expectedCid) {
  const bytes = Buffer.from(input)
  if (bytes.length > MAX_RECORD_BYTES) return fail('Record is larger than 64 KiB')

  let record
  try {
    record = JSON.parse(bytes.toString('utf-8'))
  } catch {
    return fail('Record is not valid JSON')
  }
  const shape = shapeProblem(record)
  if (shape) return fail(`Invalid record: ${shape}`)

  if (!canonicalBytes(record).equals(bytes)) return fail('Record is not in canonical form')
  if (!signedBy(record.author, signingMessage(withoutSig(record)), record.sig)) return fail('Invalid record signature')

  const cid = cidOf(bytes)
  if (expectedCid !== undefined && cid !== expectedCid) return fail('Record CID does not match the requested CID')
  return { ok: true, record, cid }
}

// Build, sign and self-check a record. `sign` takes the signing message and returns a base58 signature.
function buildRecord({ kind, author, createdAt, prev, root, target, memory, note }, sign) {
  const snapshot = memory ? { ...memory, tags: sortedTags(memory.tags) } : null
  const unsigned = { type: 'void-record', v: 1, kind, author, createdAt, prev, root, target, memory: snapshot, note }
  const problem = shapeProblem({ ...unsigned, sig: 'unsigned' })
  if (problem) throw new Error(problem)

  const bytes = canonicalBytes({ ...unsigned, sig: sign(signingMessage(unsigned)) })
  const verified = verifyRecord(bytes)
  if (!verified.ok) throw new Error(verified.error)
  return { record: verified.record, bytes, cid: verified.cid }
}

module.exports = {
  MAX_RECORD_BYTES,
  MAX_NOTE,
  KINDS,
  canonicalBytes,
  cidOf,
  cidDigest,
  isCid,
  isRecordCid,
  signingMessage,
  snapshotOf,
  snapshotHash,
  contentHash,
  snapshotProblem,
  noteProblem,
  buildRecord,
  verifyRecord,
  // Shared with sibling signed documents (canons, ADR 0028; plugin statements, ADR 0023); not part of the record
  // format itself
  publicKeyProblem,
  isPlainObject,
  isWellFormed,
  isIsoUtc,
  publicKeyBytes,
  isSmallOrder,
  signedBy,
  CID_PATTERN
}
