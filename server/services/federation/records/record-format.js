// Published record format v1: canonical bytes, content id, signature and verification. Pure functions:
// no files, no network, no wallet. The signer is passed in. Format rules: docs/superpowers/specs/2026-12-11-published-memory-records-design.md
const crypto = require('crypto')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { LIMITS } = require('../../memory-inbox')

const MAX_RECORD_BYTES = 65536
const MAX_NOTE = 2000
const KINDS = Object.freeze(['publish', 'patch', 'annotate', 'invalidate'])
const FIELDS = ['type', 'v', 'kind', 'author', 'createdAt', 'prev', 'root', 'target', 'memory', 'note', 'sig']
const SNAPSHOT_FIELDS = ['text', 'context', 'category', 'tags', 'importance', 'stage', 'timestamp']
const CID_PATTERN = /^bafkrei[a-z2-7]{52}$/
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

const withoutSig = (record) => {
  const { sig, ...unsigned } = record
  return unsigned
}

const signingMessage = (unsigned) => `${SIGNING_PREFIX}${sha256(canonicalBytes(unsigned)).toString('hex')}`

const sortedTags = (tags) => (Array.isArray(tags) ? [...tags].sort() : tags)

// The memory-service timestamp is the Neo4j driver's string (nine fractional digits, or none); the record
// carries it as toISOString. One that does not parse stays as given so snapshotProblem names it.
const isoTimestamp = (t) => (Number.isNaN(Date.parse(t)) ? t : new Date(t).toISOString())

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

const isIsoUtc = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s

// The first problem with a memory snapshot, naming the field, or null. Bounds are the inbox's.
function snapshotProblem(s) {
  if (!isPlainObject(s) || !sameKeys(s, SNAPSHOT_FIELDS)) return `memory must have exactly the fields ${SNAPSHOT_FIELDS.join(', ')}`
  if (typeof s.text !== 'string' || s.text.length < 1 || s.text.length > LIMITS.MAX_TEXT) return `text must be 1-${LIMITS.MAX_TEXT} characters`
  if (typeof s.context !== 'string' || s.context.length > LIMITS.MAX_CONTEXT) return `context must be at most ${LIMITS.MAX_CONTEXT} characters`
  if (typeof s.category !== 'string' || !LIMITS.CATEGORY.test(s.category)) return 'category must be a lowercase label such as "social"'
  if (!Array.isArray(s.tags) || s.tags.length > LIMITS.MAX_TAGS) return `tags must be a list of at most ${LIMITS.MAX_TAGS}`
  if (s.tags.some(t => typeof t !== 'string' || t.length < 1 || t.length > LIMITS.MAX_TAG)) return `tags must each be 1-${LIMITS.MAX_TAG} characters`
  if (s.tags.some((t, i) => i > 0 && !(s.tags[i - 1] < t))) return 'tags must be sorted and have no duplicates'
  if (typeof s.importance !== 'number' || !(s.importance >= 0 && s.importance <= 1)) return 'importance must be a number from 0 to 1'
  if (s.stage !== null && !(Number.isInteger(s.stage) && s.stage >= 1 && s.stage <= 5)) return 'stage must be 1 to 5 or null'
  if (!isIsoUtc(s.timestamp)) return 'timestamp must be an ISO 8601 UTC string'
  return null
}

// What each kind requires of root, target, memory and note: 'null', 'set', or 'opt' (optional)
const KIND_RULES = {
  publish: { root: 'null', target: 'null', memory: 'set', note: 'null' },
  patch: { root: 'set', target: 'set', memory: 'set', note: 'opt' },
  annotate: { root: 'set', target: 'set', memory: 'null', note: 'set' },
  invalidate: { root: 'set', target: 'set', memory: 'null', note: 'opt' }
}

const isPublicKey = (s) => {
  if (typeof s !== 'string') return false
  try {
    return bs58.decode(s).length === 32
  } catch {
    return false
  }
}

// The first problem with a record's fields (everything but whether the signature is valid), or null
function shapeProblem(r) {
  if (!isPlainObject(r) || !sameKeys(r, FIELDS)) return `a record must have exactly the fields ${FIELDS.join(', ')}`
  if (r.type !== 'void-record') return 'type must be "void-record"'
  if (r.v !== 1) return 'v must be 1'
  if (!KINDS.includes(r.kind)) return `unknown kind, expected one of ${KINDS.join(', ')}`
  if (!isPublicKey(r.author)) return 'author must be a base58 Ed25519 public key'
  if (!isIsoUtc(r.createdAt)) return 'createdAt must be an ISO 8601 UTC string'
  const rules = KIND_RULES[r.kind]
  for (const f of ['root', 'target', 'memory', 'note']) {
    if (rules[f] === 'set' && r[f] === null) return `${r.kind} record needs ${f}`
    if (rules[f] === 'null' && r[f] !== null) return `${r.kind} record must have ${f} null`
  }
  for (const f of ['prev', 'root', 'target']) {
    if (r[f] !== null && !(typeof r[f] === 'string' && CID_PATTERN.test(r[f]))) return `${f} must be null or a CID`
  }
  if (r.note !== null && !(typeof r.note === 'string' && r.note.length >= 1 && r.note.length <= MAX_NOTE)) return `note must be null or 1-${MAX_NOTE} characters`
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
  signingMessage,
  snapshotOf,
  snapshotHash,
  snapshotProblem,
  buildRecord,
  verifyRecord
}
