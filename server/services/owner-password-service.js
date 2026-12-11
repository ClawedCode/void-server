// Optional owner password and the device sessions it signs in.
// The owner key stays the root credential; a password lets phones and other machines on the
// network become the owner without copying the key. Logging in issues a random per-device
// session token that requireOwner accepts as a bearer token, like the key.
//
// At rest (<dataDir>, mode 0600): .owner-password.json holds a scrypt hash + salt (never the
// password), .owner-sessions.json holds sha256(token) per session (never the token itself), so a
// leaked backup of data/ yields neither.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { promisify } = require('util')
const { safeEqual } = require('./owner-key-service')

const scrypt = promisify(crypto.scrypt)

const PASSWORD_FILE = '.owner-password.json'
const SESSIONS_FILE = '.owner-sessions.json'
// OWASP-recommended scrypt cost (2^17, r=8, p=1): ~128 MiB and a few hundred ms per hash.
const DEFAULT_SCRYPT = { N: 131072, r: 8, p: 1 }
const HASH_BYTES = 64
const MIN_LENGTH = 8
const MAX_LENGTH = 256
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MAX_LABEL = 120

let dir = null
let scryptParams = DEFAULT_SCRYPT
let passwordRecord = null
// sha256(token) hex -> { id, label, createdAt, expiresAt }
const sessions = new Map()

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

// Temp file + rename so a crash never leaves a half-written credential file.
const writeSecureJson = (name, value) => {
  const file = path.join(dir, name)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  fs.chmodSync(tmp, 0o600)
  fs.renameSync(tmp, file)
}

const readJson = (name) => {
  const file = path.join(dir, name)
  if (!fs.existsSync(file)) return null
  fs.chmodSync(file, 0o600)
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  return parsed && typeof parsed === 'object' ? parsed : null
}

const isValidRecord = (r) => Boolean(r && typeof r.salt === 'string' && typeof r.hash === 'string' &&
  r.params && Number.isInteger(r.params.N) && Number.isInteger(r.params.r) && Number.isInteger(r.params.p))

const persistSessions = () => {
  const list = [...sessions].map(([tokenHash, s]) => ({ tokenHash, ...s }))
  writeSecureJson(SESSIONS_FILE, { sessions: list })
}

const init = (dataDir, options = {}) => {
  dir = dataDir
  fs.mkdirSync(dir, { recursive: true })
  scryptParams = options.scryptParams || DEFAULT_SCRYPT
  const record = readJson(PASSWORD_FILE)
  passwordRecord = isValidRecord(record) ? record : null
  sessions.clear()
  const now = Date.now()
  for (const s of readJson(SESSIONS_FILE)?.sessions || []) {
    if (typeof s?.tokenHash === 'string' && typeof s.id === 'string' && Number(s.expiresAt) > now) {
      sessions.set(s.tokenHash, { id: s.id, label: String(s.label || ''), createdAt: s.createdAt, expiresAt: s.expiresAt })
    }
  }
}

const derive = (password, salt, params) =>
  scrypt(password, Buffer.from(salt, 'hex'), HASH_BYTES, { ...params, maxmem: 256 * 1024 * 1024 })

const isPasswordSet = () => passwordRecord !== null

const validatePassword = (password) => {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) {
    throw Object.assign(new Error(`Password must be at least ${MIN_LENGTH} characters`), { status: 400 })
  }
  if (password.length > MAX_LENGTH) {
    throw Object.assign(new Error(`Password must be at most ${MAX_LENGTH} characters`), { status: 400 })
  }
}

const setPassword = async (password) => {
  validatePassword(password)
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = (await derive(password, salt, scryptParams)).toString('hex')
  passwordRecord = { version: 1, salt, hash, params: { ...scryptParams }, updatedAt: new Date().toISOString() }
  writeSecureJson(PASSWORD_FILE, passwordRecord)
}

const verifyPassword = async (password) => {
  if (!passwordRecord || typeof password !== 'string' || !password || password.length > MAX_LENGTH) return false
  const { salt, hash, params } = passwordRecord
  const candidate = (await derive(password, salt, params)).toString('hex')
  return safeEqual(candidate, hash)
}

const clearPassword = () => {
  passwordRecord = null
  fs.rmSync(path.join(dir, PASSWORD_FILE), { force: true })
}

const createSession = (label, { ttlMs = SESSION_TTL_MS } = {}) => {
  const token = crypto.randomBytes(32).toString('hex')
  const now = Date.now()
  const session = {
    id: crypto.randomBytes(8).toString('hex'),
    label: String(label || 'Unknown device').slice(0, MAX_LABEL),
    createdAt: now,
    expiresAt: now + ttlMs
  }
  sessions.set(sha256(token), session)
  persistSessions()
  return { token, session }
}

// The session for a bearer token, or null. Expired sessions are dropped on sight.
const verifySession = (token) => {
  if (typeof token !== 'string' || !token) return null
  const tokenHash = sha256(token)
  const session = sessions.get(tokenHash)
  if (!session) return null
  if (session.expiresAt <= Date.now()) {
    sessions.delete(tokenHash)
    persistSessions()
    return null
  }
  return session
}

const listSessions = () => [...sessions.values()]
  .filter(s => s.expiresAt > Date.now())
  .map(s => ({ ...s }))
  .sort((a, b) => b.createdAt - a.createdAt)

const revokeSession = (id) => {
  for (const [tokenHash, s] of sessions) {
    if (s.id === id) {
      sessions.delete(tokenHash)
      persistSessions()
      return true
    }
  }
  return false
}

// Revokes every session except exceptId; returns the revoked ids.
const revokeAllSessions = ({ exceptId } = {}) => {
  const removed = []
  for (const [tokenHash, s] of sessions) {
    if (s.id !== exceptId) {
      sessions.delete(tokenHash)
      removed.push(s.id)
    }
  }
  if (removed.length) persistSessions()
  return removed
}

module.exports = {
  init,
  isPasswordSet,
  setPassword,
  verifyPassword,
  clearPassword,
  createSession,
  verifySession,
  listSessions,
  revokeSession,
  revokeAllSessions,
  MIN_LENGTH,
  MAX_LENGTH
}
