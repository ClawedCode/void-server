/**
 * Plugin statement format v1 (ADR 0023): a plugin listing, a review or a retraction, signed by the owner's
 * wallet. Pure functions: no files, no network, no wallet; the signer is passed in.
 *
 * A statement is a JSON object with exactly the fields type ("void-plugin-statement"), v (1), kind (listing,
 * review or retract), author (base58 Ed25519 public key), createdAt, subject ({ name, repository }), version,
 * listing, rating, text, target and sig. Every field is always present; unused ones are null. Its bytes are the
 * canonical form published records use (RFC 8785), its signature is the author's Ed25519 signature over
 * "void-plugin-statement:v1:" and the SHA-256 hex digest of the canonical bytes without sig, and its id is the
 * CID of its bytes (v1, raw, sha2-256, base32), computed the same way as a record's. The signing prefix differs
 * from the record prefix, so a signature can never be carried from one kind of document to the other.
 */
const crypto = require('crypto');
const {
  canonicalBytes,
  cidOf,
  isPlainObject,
  isWellFormed,
  isIsoUtc,
  publicKeyBytes,
  isSmallOrder,
  signedBy,
  CID_PATTERN
} = require('../../federation/records/record-format');

const TYPE = 'void-plugin-statement';
const SIGNING_PREFIX = 'void-plugin-statement:v1:';
const MAX_STATEMENT_BYTES = 16384;
const MAX_TEXT = 2000;
const MAX_DESCRIPTION = 500;
const MAX_CAPABILITIES = 32;
const MAX_URL = 500;
const KINDS = Object.freeze(['listing', 'review', 'retract']);
const FIELDS = ['type', 'v', 'kind', 'author', 'createdAt', 'subject', 'version', 'listing', 'rating', 'text', 'target', 'sig'];
const SUBJECT_FIELDS = ['name', 'repository'];
const LISTING_FIELDS = ['archive', 'sha256', 'description', 'capabilities', 'category', 'icon'];
const PLUGIN_NAME = /^void-plugin-[a-z0-9-]{1,60}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
// Any name starting with a lower-case letter (capabilities may be camelCase, such as chatContext), so a capability
// a newer release adds still verifies here (it is shown as unknown)
const CAPABILITY = /^[a-z][A-Za-z0-9-]{0,31}$/;
const LABEL = /^[a-z][a-z0-9-]{0,31}$/;
const ICON = /^[a-z0-9][a-z0-9-]{0,39}$/;
// https only, a host, no credentials, no whitespace, no fragment
const HTTPS_URL = /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(\/[^\s#@]*)?$/;

// What each kind requires: 'set', 'null' or 'opt'
const KIND_RULES = {
  listing: { version: 'set', listing: 'set', rating: 'null', text: 'opt', target: 'null' },
  review: { version: 'set', listing: 'null', rating: 'set', text: 'set', target: 'null' },
  retract: { version: 'null', listing: 'null', rating: 'null', text: 'opt', target: 'set' }
};

const sameKeys = (obj, keys) => {
  const have = Object.keys(obj);
  return have.length === keys.length && keys.every(k => Object.hasOwn(obj, k));
};

/**
 * The one spelling of a repository URL a statement carries: https, lower-case host, no trailing slash or ".git".
 * Two statements about the same repository then name the same subject. Null when it is not an https URL.
 */
const normalizeRepository = (url) => {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!HTTPS_URL.test(trimmed) || trimmed.length > MAX_URL) return null;
  const parsed = new URL(trimmed);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const pathname = parsed.pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
  return `https://${parsed.host.toLowerCase()}${pathname}`;
};

/**
 * Whether a listing's archive is a file of the repository it names: on the repository's host (or, for github.com,
 * codeload.github.com) and under its path. A listing can then never put one repository's name on another's code,
 * and it lands on the shipped catalog's card for a plugin only when its archive comes from that repository.
 */
const archiveFitsRepository = (archive, repository) => {
  if (!URL.canParse(archive) || !URL.canParse(repository)) return false;
  const a = new URL(archive);
  const r = new URL(repository);
  if (r.pathname.length < 2) return false;
  const host = a.host.toLowerCase();
  const sameHost = host === r.host || (r.host === 'github.com' && host === 'codeload.github.com');
  return sameHost && a.pathname.startsWith(`${r.pathname}/`);
};

// The key statements about one plugin share: its name and its repository
const subjectKey = (subject) => `${subject.name} ${subject.repository}`;

const isHttpsUrl = (s) => typeof s === 'string' && s.length <= MAX_URL && HTTPS_URL.test(s);

const textProblem = (field, value, max, required) => {
  if (value === null) return required ? `${field} is required` : null;
  if (typeof value !== 'string' || value.length < (required ? 1 : 0) || value.length > max) {
    return `${field} must be ${required ? '1' : '0'}-${max} characters`;
  }
  return isWellFormed(value) ? null : `${field} must be well-formed Unicode (no lone surrogates)`;
};

function subjectProblem(subject) {
  if (!isPlainObject(subject) || !sameKeys(subject, SUBJECT_FIELDS)) return `subject must have exactly the fields ${SUBJECT_FIELDS.join(', ')}`;
  if (typeof subject.name !== 'string' || !PLUGIN_NAME.test(subject.name)) return 'subject.name must be a plugin name (void-plugin-...)';
  if (normalizeRepository(subject.repository) !== subject.repository) return 'subject.repository must be an https URL in normal form (lower-case host, no trailing slash or .git)';
  return null;
}

function listingProblem(listing) {
  if (!isPlainObject(listing) || !sameKeys(listing, LISTING_FIELDS)) return `listing must have exactly the fields ${LISTING_FIELDS.join(', ')}`;
  if (!isHttpsUrl(listing.archive)) return 'listing.archive must be an https URL';
  if (typeof listing.sha256 !== 'string' || !SHA256_HEX.test(listing.sha256)) return 'listing.sha256 must be 64 lower-case hex digits';
  const description = textProblem('listing.description', listing.description, MAX_DESCRIPTION, false);
  if (description) return description;
  const caps = listing.capabilities;
  if (!Array.isArray(caps) || caps.length > MAX_CAPABILITIES) return `listing.capabilities must be a list of at most ${MAX_CAPABILITIES}`;
  if (caps.some(c => typeof c !== 'string' || !CAPABILITY.test(c))) return 'listing.capabilities must be capability names (a letter, then letters, digits or -)';
  if (caps.some((c, i) => i > 0 && !(caps[i - 1] < c))) return 'listing.capabilities must be sorted and have no duplicates';
  if (typeof listing.category !== 'string' || !LABEL.test(listing.category)) return 'listing.category must be a lower-case label';
  if (typeof listing.icon !== 'string' || !ICON.test(listing.icon)) return 'listing.icon must be a lower-case icon name';
  return null;
}

// The first problem with a statement's fields (everything but whether the signature is valid), or null
function shapeProblem(s) {
  if (!isPlainObject(s) || !sameKeys(s, FIELDS)) return `a statement must have exactly the fields ${FIELDS.join(', ')}`;
  if (s.type !== TYPE) return `type must be "${TYPE}"`;
  if (s.v !== 1) return 'v must be 1';
  if (!KINDS.includes(s.kind)) return `unknown kind, expected one of ${KINDS.join(', ')}`;
  const key = publicKeyBytes(s.author);
  if (!key) return 'author must be a base58 Ed25519 public key';
  if (isSmallOrder(key)) return 'author must not be a small-order Ed25519 point';
  if (!isIsoUtc(s.createdAt)) return 'createdAt must be an ISO 8601 UTC string of the form YYYY-MM-DDTHH:mm:ss.sssZ';
  const subject = subjectProblem(s.subject);
  if (subject) return subject;
  const rules = KIND_RULES[s.kind];
  for (const f of ['version', 'listing', 'rating', 'text', 'target']) {
    if (rules[f] === 'set' && s[f] === null) return `${s.kind} statement needs ${f}`;
    if (rules[f] === 'null' && s[f] !== null) return `${s.kind} statement must have ${f} null`;
  }
  if (s.version !== null && (typeof s.version !== 'string' || !VERSION.test(s.version))) return 'version must be a version such as 1.2.0';
  if (s.listing !== null) {
    const listing = listingProblem(s.listing);
    if (listing) return listing;
    if (!archiveFitsRepository(s.listing.archive, s.subject.repository)) return 'listing.archive must be a file of subject.repository (on its host, under its path)';
  }
  if (s.rating !== null && !(Number.isInteger(s.rating) && s.rating >= 1 && s.rating <= 5)) return 'rating must be a whole number from 1 to 5';
  const text = textProblem('text', s.text, MAX_TEXT, s.kind === 'review');
  if (text) return text;
  if (s.text !== null && !s.text.trim()) return 'text must not be blank';
  if (s.target !== null && !(typeof s.target === 'string' && CID_PATTERN.test(s.target))) return 'target must be a CIDv1 raw sha2-256 base32 CID';
  if (typeof s.sig !== 'string' || !s.sig) return 'sig must be a base58 signature';
  return null;
}

const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const withoutSig = (statement) => {
  const { sig, ...unsigned } = statement;
  return unsigned;
};

const signingMessage = (unsigned) => `${SIGNING_PREFIX}${sha256Hex(canonicalBytes(unsigned))}`;

const fail = (error) => ({ ok: false, error });

/**
 * The checks every statement passes wherever it came from, in order: size, JSON, exact shape for its kind,
 * canonical bytes, signature, then (when given) the CID asked for.
 * @returns {{ok: true, statement: Object, cid: string} | {ok: false, error: string}}
 */
function verifyStatement(input, expectedCid) {
  const bytes = Buffer.from(input);
  if (bytes.length > MAX_STATEMENT_BYTES) return fail('Statement is larger than 16 KiB');
  let statement;
  try {
    statement = JSON.parse(bytes.toString('utf-8'));
  } catch {
    return fail('Statement is not valid JSON');
  }
  const shape = shapeProblem(statement);
  if (shape) return fail(`Invalid statement: ${shape}`);
  if (!canonicalBytes(statement).equals(bytes)) return fail('Statement is not in canonical form');
  if (!signedBy(statement.author, signingMessage(withoutSig(statement)), statement.sig)) return fail('Invalid statement signature');
  const cid = cidOf(bytes);
  if (expectedCid !== undefined && cid !== expectedCid) return fail('Statement CID does not match the requested CID');
  return { ok: true, statement, cid };
}

/**
 * Build, sign and self-check a statement. `sign` takes the signing message and returns a base58 signature.
 * Capabilities are sorted and de-duplicated and the repository is normalised before signing.
 */
function buildStatement({ kind, author, createdAt, subject, version = null, listing = null, rating = null, text = null, target = null }, sign) {
  const normalSubject = subject ? { name: subject.name, repository: normalizeRepository(subject.repository) ?? subject.repository } : subject;
  const normalListing = listing ? { ...listing, capabilities: [...new Set(listing.capabilities ?? [])].sort() } : null;
  const unsigned = { type: TYPE, v: 1, kind, author, createdAt, subject: normalSubject, version, listing: normalListing, rating, text, target };
  const problem = shapeProblem({ ...unsigned, sig: 'unsigned' });
  if (problem) throw new Error(problem);
  const bytes = canonicalBytes({ ...unsigned, sig: sign(signingMessage(unsigned)) });
  const verified = verifyStatement(bytes);
  if (!verified.ok) throw new Error(verified.error);
  return { statement: verified.statement, bytes, cid: verified.cid };
}

module.exports = {
  TYPE,
  KINDS,
  MAX_STATEMENT_BYTES,
  MAX_TEXT,
  MAX_DESCRIPTION,
  PLUGIN_NAME,
  VERSION,
  CAPABILITY,
  LABEL,
  ICON,
  normalizeRepository,
  archiveFitsRepository,
  subjectKey,
  signingMessage,
  verifyStatement,
  buildStatement
};
