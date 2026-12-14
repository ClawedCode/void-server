// Canon document format v1: a canon is a signed, content-addressed curation list of published records, kept by
// stewards (ADR 0028). Pure functions: no files, no network, no wallet; the signer is passed in.
//
// A canon document is one JSON object with exactly the fields below, every one always present (unused ones null),
// signed by one author like a published record (ADR 0014): the same RFC 8785 canonical bytes, the same Ed25519
// signature over a domain-separated SHA-256 message (`void-canon:v1:` here), the same CIDv1 raw sha2-256 base32 id,
// at most 64 KiB. Kinds:
// - version: the canon at one point: its name, description, stewards, threshold and ordered list of record CIDs.
//   The first version (seq 1, canon and prev null) is the genesis; its CID names the canon for good. Every later
//   version names the canon and the version it follows (prev), seq one more.
// - approve: a steward's signature on a version (target), counted towards the threshold
// - propose: anyone's signed request to add records to, or remove them from, the version it was written against
//   (target), which stewards accept by listing it in a later version's `accepts`
const crypto = require('crypto')
const {
  canonicalBytes, cidOf, isRecordCid, isPlainObject, isIsoUtc, isWellFormed, publicKeyProblem, signedBy
} = require('../records/record-format')

const MAX_DOC_BYTES = 65536
const MAX_NAME = 80
const MAX_TEXT = 2000
const MAX_STEWARDS = 32
const MAX_RECORDS = 500
const MAX_LIST = 100
const MAX_SEQ = 1000000000
const KINDS = Object.freeze(['version', 'approve', 'propose'])
const FIELDS = ['type', 'v', 'kind', 'canon', 'author', 'createdAt', 'seq', 'prev', 'name', 'description', 'stewards', 'threshold', 'records', 'accepts', 'target', 'add', 'remove', 'note', 'sig']
const SIGNING_PREFIX = 'void-canon:v1:'
// Control characters other than tab and newline have no place in a name or a note
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/

const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const sameKeys = (obj, keys) => {
  const have = Object.keys(obj)
  return have.length === keys.length && keys.every((k) => Object.hasOwn(obj, k))
}

const textProblem = (field, value, max, { optional }) => {
  if (value === null && optional) return null
  if (typeof value !== 'string' || value.length < 1 || value.length > max || !value.trim()) return `${field} must be ${optional ? 'null or ' : ''}1-${max} characters`
  return CONTROL.test(value) ? `${field} must not hold control characters` : null
}

// A list of distinct record CIDs, at most `max`; `sorted` also requires them in ascending order
const cidListProblem = (field, list, max, { sorted = false, check = isRecordCid } = {}) => {
  if (!Array.isArray(list) || list.length > max) return `${field} must be a list of at most ${max} CIDs`
  if (!list.every(check)) return `${field} must hold only CIDv1 raw sha2-256 base32 CIDs`
  if (new Set(list).size !== list.length) return `${field} must not repeat a CID`
  if (sorted && list.some((c, i) => i > 0 && !(list[i - 1] < c))) return `${field} must be sorted`
  return null
}

const versionProblem = (d) => {
  if (!Number.isInteger(d.seq) || d.seq < 1 || d.seq > MAX_SEQ) return `seq must be an integer from 1 to ${MAX_SEQ}`
  const genesis = d.seq === 1
  if (genesis && (d.canon !== null || d.prev !== null)) return 'the first version (seq 1) must have canon and prev null'
  if (!genesis && (d.canon === null || d.prev === null)) return 'a later version must name its canon and prev'
  const text = textProblem('name', d.name, MAX_NAME, { optional: false }) || textProblem('description', d.description, MAX_TEXT, { optional: true })
  if (text) return text
  if (!Array.isArray(d.stewards) || d.stewards.length < 1 || d.stewards.length > MAX_STEWARDS) return `stewards must be a list of 1-${MAX_STEWARDS} public keys`
  for (const key of d.stewards) {
    const problem = publicKeyProblem(key)
    if (problem) return `each steward ${problem}`
  }
  if (d.stewards.some((k, i) => i > 0 && !(d.stewards[i - 1] < k))) return 'stewards must be sorted and have no duplicates'
  if (!Number.isInteger(d.threshold) || d.threshold < 1 || d.threshold > d.stewards.length) return 'threshold must be an integer from 1 to the number of stewards'
  return cidListProblem('records', d.records, MAX_RECORDS) || cidListProblem('accepts', d.accepts, MAX_LIST, { sorted: true })
}

const proposeProblem = (d) => {
  const list = cidListProblem('add', d.add, MAX_LIST) || cidListProblem('remove', d.remove, MAX_LIST)
  if (list) return list
  if (!d.add.length && !d.remove.length) return 'a proposal must add or remove at least one record'
  return d.add.some((c) => d.remove.includes(c)) ? 'a proposal cannot add and remove the same record' : null
}

// The fields each kind sets; every other field (besides the common ones and note) must be null
const KIND_FIELDS = {
  version: ['seq', 'prev', 'name', 'description', 'stewards', 'threshold', 'records', 'accepts'],
  approve: ['target'],
  propose: ['target', 'add', 'remove']
}
const OWN_FIELDS = ['seq', 'prev', 'name', 'description', 'stewards', 'threshold', 'records', 'accepts', 'target', 'add', 'remove']

// The first problem with a canon document's fields (everything but whether the signature is valid), or null
function shapeProblem(d) {
  if (!isPlainObject(d) || !sameKeys(d, FIELDS)) return `a canon document must have exactly the fields ${FIELDS.join(', ')}`
  const illFormed = FIELDS.find((f) => (Array.isArray(d[f]) ? !d[f].every(isWellFormed) : !isWellFormed(d[f])))
  if (illFormed) return `${illFormed} must be well-formed Unicode (no lone surrogates)`
  if (d.type !== 'void-canon') return 'type must be "void-canon"'
  if (d.v !== 1) return 'v must be 1'
  if (!KINDS.includes(d.kind)) return `unknown kind, expected one of ${KINDS.join(', ')}`
  const author = publicKeyProblem(d.author)
  if (author) return `author ${author}`
  if (!isIsoUtc(d.createdAt)) return 'createdAt must be an ISO 8601 UTC string of the form YYYY-MM-DDTHH:mm:ss.sssZ'
  const unused = OWN_FIELDS.find((f) => !KIND_FIELDS[d.kind].includes(f) && d[f] !== null)
  if (unused) return `${d.kind} document must have ${unused} null`
  for (const f of ['canon', 'prev', 'target']) {
    if (d[f] !== null && !isRecordCid(d[f])) return `${f} must be null or a CIDv1 raw sha2-256 base32 CID`
  }
  if (d.kind !== 'version' && (d.canon === null || d.target === null)) return `${d.kind} document needs canon and target`
  const note = textProblem('note', d.note, MAX_TEXT, { optional: true })
  if (note) return note
  if (typeof d.sig !== 'string' || !d.sig) return 'sig must be a base58 signature'
  if (d.kind === 'version') return versionProblem(d)
  return d.kind === 'propose' ? proposeProblem(d) : null
}

const withoutSig = (doc) => {
  const { sig, ...unsigned } = doc
  return unsigned
}

const signingMessage = (unsigned) => `${SIGNING_PREFIX}${sha256Hex(canonicalBytes(unsigned))}`

const fail = (error) => ({ ok: false, error })

// The checks every canon document passes wherever it came from, in order; returns the first failure
function verifyCanonDoc(input, expectedCid) {
  const bytes = Buffer.from(input)
  if (bytes.length > MAX_DOC_BYTES) return fail('Canon document is larger than 64 KiB')
  let doc
  try {
    doc = JSON.parse(bytes.toString('utf-8'))
  } catch {
    return fail('Canon document is not valid JSON')
  }
  const shape = shapeProblem(doc)
  if (shape) return fail(`Invalid canon document: ${shape}`)
  if (!canonicalBytes(doc).equals(bytes)) return fail('Canon document is not in canonical form')
  if (!signedBy(doc.author, signingMessage(withoutSig(doc)), doc.sig)) return fail('Invalid canon document signature')
  const cid = cidOf(bytes)
  if (expectedCid !== undefined && cid !== expectedCid) return fail('Canon document CID does not match the requested CID')
  return { ok: true, doc, cid }
}

// Every field a kind leaves out is null
const EMPTY = Object.freeze(Object.fromEntries(OWN_FIELDS.map((f) => [f, null])))

// Build, sign and self-check a canon document. `sign` takes the signing message and returns a base58 signature.
// Stewards are sorted and accepted proposals sorted, so the same choice always gives the same bytes.
function buildCanonDoc(fields, sign) {
  const { kind, canon = null, author, createdAt, note = null } = fields
  const own = {}
  for (const f of KIND_FIELDS[kind] ?? []) own[f] = fields[f] ?? null
  if (kind === 'version') {
    own.stewards = Array.isArray(own.stewards) ? [...own.stewards].sort() : own.stewards
    own.accepts = Array.isArray(own.accepts) ? [...own.accepts].sort() : []
  }
  const unsigned = { type: 'void-canon', v: 1, kind, canon, author, createdAt, ...EMPTY, ...own, note }
  const problem = shapeProblem({ ...unsigned, sig: 'unsigned' })
  if (problem) throw new Error(problem)
  const bytes = canonicalBytes({ ...unsigned, sig: sign(signingMessage(unsigned)) })
  const verified = verifyCanonDoc(bytes)
  if (!verified.ok) throw new Error(verified.error)
  return { doc: verified.doc, bytes, cid: verified.cid }
}

// The canon a document belongs to: the genesis CID (a genesis version names none, so it is its own)
const canonOf = (doc, cid) => doc.canon ?? cid

// The memory scope a subscribed canon's records are recalled under
const canonScope = (canon) => `canon:${canon}`

module.exports = {
  MAX_DOC_BYTES,
  MAX_NAME,
  MAX_TEXT,
  MAX_STEWARDS,
  MAX_RECORDS,
  MAX_LIST,
  KINDS,
  signingMessage,
  buildCanonDoc,
  verifyCanonDoc,
  canonOf,
  canonScope
}
