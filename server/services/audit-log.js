// Append-only operator audit log: one JSON line per owner action in <dataDir>/audit/YYYY-MM.jsonl (UTC month).
// Lines are only ever appended (fs.appendFile), never rewritten. Each entry records when, who (owner key,
// admin token, password-session device, plugin or system), what and on which target, plus a small detail
// object that is scrubbed of secrets first. Call sites stay one line: audit.record(req, action, target, detail).
const fs = require('fs')
const path = require('path')
const { dataPath } = require('../utils/data-dir')
const { withLock } = require('../lib/atomic-json')
const { scrub, scrubDeep } = require('../lib/scrub')
const { extractToken, ownerSession } = require('../middleware/require-owner')
const { verifyKey, safeEqual } = require('./owner-key-service')

const fsp = fs.promises
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
const MONTH_FILE = /^(\d{4}-(0[1-9]|1[0-2]))\.jsonl$/
const MAX_TEXT = 300
const MAX_ITEMS = 20
const MAX_DEPTH = 3
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

// Who made the request. req.auditActor lets non-HTTP callers (plugins, sign-in) name themselves.
const actorOf = (req) => {
  if (!req) return { type: 'system', label: 'System' }
  if (req.auditActor) return req.auditActor
  const token = extractToken(req)
  if (verifyKey(token)) return { type: 'owner-key', label: 'Owner key' }
  const adminToken = process.env.ADMIN_TOKEN
  if (adminToken && safeEqual(token, adminToken)) return { type: 'admin-token', label: 'Admin token' }
  const session = ownerSession(req)
  if (session) return { type: 'session', id: session.id, label: session.label }
  if (req.federationAuth?.role === 'admin') return { type: 'federation-admin', label: 'Federation admin token' }
  if (req.federationAuth?.isLocal) return { type: 'local', label: 'Local caller' }
  return { type: 'unknown', label: 'Unknown' }
}

// Middleware for routes that change credentials (key rotation, sign-out): remembers who asked before the
// credential stops being valid, so the entry recorded afterwards still names the right actor.
const captureActor = (req, res, next) => {
  req.auditActor = actorOf(req)
  next()
}

const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text)

// Keeps details small: short strings, short lists, shallow objects.
const shrink = (value, depth = 0) => {
  if (typeof value === 'string') return clip(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[…]'
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map(v => shrink(v, depth + 1))
  return Object.fromEntries(Object.entries(value).slice(0, MAX_ITEMS).map(([k, v]) => [k, shrink(v, depth + 1)]))
}

const monthOf = (date) => date.toISOString().slice(0, 7)

// A torn last line (crash mid-append) or a hand-edited line is skipped, not fatal.
const parseLine = (line) => {
  try {
    const entry = JSON.parse(line)
    return entry && typeof entry === 'object' && typeof entry.action === 'string' ? entry : null
  } catch {
    return null
  }
}

const createAuditLog = ({ dir = dataPath('audit'), now = () => new Date() } = {}) => {
  const fileFor = (month) => path.join(dir, `${month}.jsonl`)

  // Queued per file (taken synchronously, in call order) so concurrent records land in the order they were made.
  const append = (entry, month) => {
    const file = fileFor(month)
    return withLock(`audit:${file}`, async () => {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
      await fsp.appendFile(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      return entry
    })
  }

  const pending = new Set()

  // Never rejects: a failed audit write is logged, the action it describes has already happened.
  const record = (req, action, target = null, detail = {}) => {
    const at = now()
    const entry = {
      ts: at.toISOString(),
      actor: actorOf(req),
      action: clip(String(action)),
      target: target === null || target === undefined ? null : clip(scrub(String(target))),
      detail: shrink(scrubDeep(detail ?? {}))
    }
    const written = append(entry, monthOf(at)).catch(err => {
      console.log(`⚠️ Audit write failed (${entry.action}): ${err.message}`)
      return null
    })
    pending.add(written)
    written.then(() => pending.delete(written))
    return written
  }

  // Resolves once every record() made so far has been written (call sites do not await record()).
  const flush = () => Promise.all(pending).then(() => {})

  const months = async () => {
    const names = await fsp.readdir(dir).catch(err => { if (err.code === 'ENOENT') return []; throw err })
    return names.map(n => MONTH_FILE.exec(n)?.[1]).filter(Boolean).sort().reverse()
  }

  // Newest first. seq is the line number in the month file; pass the last seq back as `before` for the next page.
  const list = async ({ month = monthOf(now()), limit = DEFAULT_LIMIT, before, action = '' } = {}) => {
    if (!MONTH.test(month)) throw Object.assign(new Error('month must be YYYY-MM'), { status: 400 })
    const text = await fsp.readFile(fileFor(month), 'utf8').catch(err => { if (err.code === 'ENOENT') return ''; throw err })
    const lines = text.split('\n')
    const events = []
    let nextBefore = null
    for (let seq = Math.min(before ?? lines.length, lines.length) - 1; seq >= 0; seq--) {
      const entry = parseLine(lines[seq])
      if (!entry || !entry.action.startsWith(action)) continue
      if (events.length === limit) {
        nextBefore = events[events.length - 1].seq
        break
      }
      events.push({ seq, ...entry })
    }
    return { month, events, nextBefore }
  }

  return { record, list, months, flush }
}

const defaultLog = createAuditLog()

module.exports = {
  createAuditLog,
  actorOf,
  captureActor,
  record: defaultLog.record,
  list: defaultLog.list,
  months: defaultLog.months,
  flush: defaultLog.flush,
  DEFAULT_LIMIT,
  MAX_LIMIT
}
