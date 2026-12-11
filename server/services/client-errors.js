// Browser error reports (POST /api/client-errors) in data/logs/client-errors.jsonl, one JSON line each.
// Every field is validated, capped, stripped of URL query strings and fragments and scrubbed of secrets
// (server/lib/scrub.js) before it is stored. Reports are grouped by the incident fingerprint
// (server/lib/incidents.js); a repeat within the dedupe window only bumps a counter, and the next line
// written for that fingerprint carries the count ("repeats"). The file rotates to client-errors.1.jsonl
// when it would pass maxBytes, so the two files together stay under twice the cap.
// Each accepted report also feeds the incident store as source "client:<page pattern>".
const fs = require('fs')
const path = require('path')
const { dataPath } = require('../utils/data-dir')
const { withLock } = require('../lib/atomic-json')
const { HttpError } = require('../lib/http-error')
const { scrub } = require('../lib/scrub')
const { fingerprintError, describeError } = require('../lib/incidents')
const { getIncidents } = require('./incident-service')
const { broadcastToOwner } = require('../utils/broadcast')

const fsp = fs.promises
const DEFAULTS = { maxBytes: 1024 * 1024, dedupeMs: 60_000 }
const CAPS = { message: 1000, stack: 8000, source: 500, url: 500, userAgent: 300 }
const MAX_POSITION = 10_000_000
const MAX_GROUPS = 100
const MAX_PAGES = 5
const MAX_TRACKED = 1000
const MAX_SOURCE = 200

const bad = (message) => new HttpError(400, message)
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Query strings and fragments of every URL in a text; a trailing :line:col of a stack frame is kept.
const URL_QUERY = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#'"<>()]*)[?#][^\s'"<>()]*?(?=(?::\d+){1,2}(?=$|[\s'"<>()])|$|[\s'"<>()])/gim
const stripQueries = (text) => text.replace(URL_QUERY, '$1')

// "https://host/a/b?x#y" or "/a/b?x" -> "/a/b"
const pathOnly = (url) => {
  const bare = url.split(/[?#]/)[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '')
  return bare.startsWith('/') ? bare : `/${bare}`
}

const ID_SEGMENT = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^(?=[0-9a-f]*\d)[0-9a-f]{8,}$/i,
  /^(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}$/
]

// Page path with id-like segments replaced, so /chat/<uuid> pages share one incident source.
const pagePattern = (urlPath) => {
  const segments = String(urlPath || '').split('/').filter(Boolean)
  return `/${segments.map(s => (ID_SEGMENT.some(re => re.test(s)) ? ':id' : s)).join('/')}`
}

const optionalString = (body, key) => {
  const value = body[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw bad(`${key} must be a string`)
  return value
}

const optionalPosition = (body, key) => {
  const value = body[key]
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || value < 0 || value > MAX_POSITION) throw bad(`${key} must be a non-negative integer`)
  return value
}

const clientTime = (value) => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' && typeof value !== 'number') throw bad('time must be a timestamp')
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null
}

// Validated, redacted and capped copy of a report body; throws HttpError(400).
const sanitize = (body) => {
  if (!isPlainObject(body)) throw bad('Body must be a JSON object')
  const message = optionalString(body, 'message')
  if (!message || !message.trim()) throw bad('message is required')
  const clean = (text, cap) => (text === null ? null : clip(scrub(stripQueries(text)), cap))
  const url = optionalString(body, 'url')
  const source = optionalString(body, 'source')
  return {
    message: clean(message, CAPS.message),
    stack: clean(optionalString(body, 'stack'), CAPS.stack) || null,
    source: source === null ? null : clip(scrub(source.split(/[?#]/)[0]), CAPS.source),
    line: optionalPosition(body, 'line'),
    col: optionalPosition(body, 'col'),
    url: url === null ? null : clip(scrub(pathOnly(url)), CAPS.url),
    userAgent: clean(optionalString(body, 'userAgent'), CAPS.userAgent),
    clientTime: clientTime(body.time)
  }
}

// A torn or hand-edited line is skipped.
const parseLine = (line) => {
  try {
    const entry = JSON.parse(line)
    return isPlainObject(entry) && typeof entry.fingerprint === 'string' ? entry : null
  } catch {
    return null
  }
}

function createClientErrorLog (options = {}) {
  const dir = options.dir || dataPath('logs')
  const file = path.join(dir, 'client-errors.jsonl')
  const rotated = path.join(dir, 'client-errors.1.jsonl')
  const now = options.now || Date.now
  const incidents = options.incidents || getIncidents()
  const log = options.log || ((line) => console.log(line))
  // Tells open Logs › Browser views to refresh (at most once per fingerprint per dedupe window)
  const notify = options.notify || broadcastToOwner
  const { maxBytes, dedupeMs } = { ...DEFAULTS, ...options }

  // fingerprint -> { writtenAt, lastSeen, suppressed } for the dedupe window
  const recent = new Map()

  const forgetOld = (t) => {
    if (recent.size <= MAX_TRACKED) return
    for (const [fingerprint, entry] of recent) {
      if (t - entry.writtenAt >= dedupeMs && !entry.suppressed) recent.delete(fingerprint)
    }
  }

  const sizeOf = (target) => fsp.stat(target).then(s => s.size, err => {
    if (err.code === 'ENOENT') return 0
    throw err
  })

  const append = (entry) => withLock(`client-errors:${file}`, async () => {
    const line = `${JSON.stringify(entry)}\n`
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    const size = await sizeOf(file)
    if (size > 0 && size + Buffer.byteLength(line) > maxBytes) await fsp.rename(file, rotated)
    await fsp.appendFile(file, line, { mode: 0o600 })
  })

  const record = async (body) => {
    const report = sanitize(body)
    const described = describeError({ message: report.message })
    const stack = report.stack || (report.source ? `    at ${report.source}` : null)
    const { fingerprint, errorClass } = fingerprintError({ message: report.message, stack })
    const t = now()

    Promise.resolve()
      .then(() => incidents.report(`client:${pagePattern(report.url)}`.slice(0, MAX_SOURCE), {
        name: errorClass, message: described.message, stack
      }))
      .catch(err => log(`⚠️ Client error incident update failed: ${err.message}`))

    const seen = recent.get(fingerprint)
    if (seen && t - seen.writtenAt < dedupeMs) {
      seen.suppressed += 1
      seen.lastSeen = t
      return { fingerprint, stored: false }
    }
    await append({
      time: new Date(t).toISOString(), fingerprint, errorClass, ...report, repeats: seen?.suppressed || 0
    })
    recent.set(fingerprint, { writtenAt: t, lastSeen: t, suppressed: 0 })
    forgetOld(t)
    notify('client-errors:recorded', { fingerprint })
    return { fingerprint, stored: true }
  }

  const readLines = async (target) => {
    const text = await fsp.readFile(target, 'utf8').catch(err => {
      if (err.code === 'ENOENT') return ''
      throw err
    })
    return text.split('\n').map(parseLine).filter(Boolean)
  }

  // Groups by fingerprint, most recently seen first, including repeats not yet written.
  const list = async ({ limit = MAX_GROUPS } = {}) => {
    const entries = [...await readLines(rotated), ...await readLines(file)]
    const groups = new Map()
    for (const entry of entries) {
      const count = 1 + (Number.isInteger(entry.repeats) && entry.repeats > 0 ? entry.repeats : 0)
      const group = groups.get(entry.fingerprint)
      if (!group) {
        groups.set(entry.fingerprint, {
          fingerprint: entry.fingerprint,
          errorClass: entry.errorClass || 'Error',
          message: entry.message,
          count,
          firstSeen: entry.time,
          lastSeen: entry.time,
          sample: { stack: entry.stack, source: entry.source, line: entry.line, col: entry.col, url: entry.url, userAgent: entry.userAgent },
          pages: entry.url ? [entry.url] : []
        })
        continue
      }
      group.count += count
      group.lastSeen = entry.time
      group.message = entry.message
      group.sample = { stack: entry.stack, source: entry.source, line: entry.line, col: entry.col, url: entry.url, userAgent: entry.userAgent }
      if (entry.url && !group.pages.includes(entry.url)) group.pages = [entry.url, ...group.pages].slice(0, MAX_PAGES)
    }
    for (const [fingerprint, seen] of recent) {
      const group = groups.get(fingerprint)
      if (!group || !seen.suppressed) continue
      group.count += seen.suppressed
      const pending = new Date(seen.lastSeen).toISOString()
      if (pending > group.lastSeen) group.lastSeen = pending
    }
    const sorted = [...groups.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
    return { groups: sorted.slice(0, limit) }
  }

  return { record, list }
}

module.exports = { createClientErrorLog, pagePattern, stripQueries, pathOnly, CAPS }
