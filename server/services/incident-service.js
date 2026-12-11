// Incidents: recurring failures grouped by fingerprint (server/lib/incidents.js) per source, kept in
// data/incidents/incidents.json. A source is whatever fails and later succeeds: a scheduler job id,
// "plugin:<name>", "client:<page>".
//
// - report(source, error): the first occurrence of a fingerprint opens an incident, notifies the owner
//   (Socket.IO "incident:opened" to the owner room) and logs a line. Repeats only bump count and
//   lastSeen. A different fingerprint from the same source opens its own incident.
// - resolve(source): a success; every open or dismissed incident of that source becomes resolved.
// - dismiss(id): the owner has seen it. It leaves the open list but still absorbs repeats (silently)
//   until its source succeeds, so a known, acknowledged failure does not notify again.
// Resolved and dismissed incidents are pruned after the retention period; the store is capped.
const crypto = require('crypto')
const path = require('path')
const { dataPath } = require('../utils/data-dir')
const { readJson, writeJsonAtomic, withLock } = require('../lib/atomic-json')
const { HttpError } = require('../lib/http-error')
const { scrub } = require('../lib/scrub')
const { fingerprintError, describeError, stripLocations } = require('../lib/incidents')
const { broadcastToOwner } = require('../utils/broadcast')
const { coreNotice } = require('./core-notices')

const STORE_VERSION = 1
const DAY = 24 * 60 * 60 * 1000
const DEFAULTS = { maxIncidents: 200, retentionMs: 7 * DAY }
const MAX_SOURCE = 200
const MAX_MESSAGE = 500
const MAX_STACK = 2000
const STACK_LINES = 8
const ID_PATTERN = /^inc_[0-9a-f]{12}$/
const STATUSES = ['open', 'dismissed', 'resolved']

const iso = (ms) => new Date(ms).toISOString()
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const newId = () => `inc_${crypto.randomBytes(6).toString('hex')}`

const assertSource = (source) => {
  if (typeof source !== 'string' || !source.trim() || source.length > MAX_SOURCE) {
    throw new TypeError(`Incident source must be a non-empty string of at most ${MAX_SOURCE} characters`)
  }
  return source
}

const isIncident = (value) => value !== null && typeof value === 'object' &&
  ID_PATTERN.test(value.id) && typeof value.source === 'string' && typeof value.fingerprint === 'string' &&
  STATUSES.includes(value.status)

// When a closed incident stopped mattering: resolution, or for a dismissed one its last activity.
const closedAt = (incident) => Date.parse(incident.resolvedAt || incident.lastSeen || incident.dismissedAt || 0)
const lastSeenOf = (incident) => Date.parse(incident.lastSeen || 0)

function createIncidentStore (options = {}) {
  const file = options.file || dataPath('incidents', 'incidents.json')
  const now = options.now || Date.now
  const notify = options.notify || broadcastToOwner
  const log = options.log || ((line) => console.log(line))
  const { maxIncidents, retentionMs } = { ...DEFAULTS, ...options }
  const fingerprintOptions = options.fingerprintOptions

  let loading = null
  let writing = null
  let dirty = false

  // Incidents in memory, read once. An unreadable file is logged and replaced on the next write.
  const load = () => {
    loading = loading || readJson(file, { version: STORE_VERSION, incidents: [] }).then(
      (saved) => (Array.isArray(saved?.incidents) ? saved.incidents.filter(isIncident) : []),
      (err) => {
        log(`⚠️ Incidents file unreadable, starting fresh: ${err.message}`)
        return []
      })
    return loading
  }

  // One write in flight at a time; changes made meanwhile are written once it finishes.
  const persist = (incidents) => {
    if (writing) { dirty = true; return }
    writing = writeJsonAtomic(path.resolve(file), { version: STORE_VERSION, incidents }, { mode: 0o600 })
      .catch(err => log(`❌ Incidents write failed: ${err.message}`))
      .finally(() => {
        writing = null
        if (dirty) { dirty = false; persist(incidents) }
      })
  }

  const flush = async () => { while (writing) await writing }

  // Drops closed incidents past retention, then enforces the cap (closed first, oldest first).
  const prune = (incidents) => {
    const t = now()
    const before = incidents.length
    const kept = incidents.filter(i => i.status === 'open' || t - closedAt(i) <= retentionMs)
    if (kept.length > maxIncidents) {
      const order = [...kept].sort((a, b) =>
        (a.status === 'open') - (b.status === 'open') || lastSeenOf(a) - lastSeenOf(b))
      const drop = new Set(order.slice(0, kept.length - maxIncidents))
      kept.splice(0, kept.length, ...kept.filter(i => !drop.has(i)))
    }
    incidents.splice(0, incidents.length, ...kept)
    return incidents.length !== before
  }

  // Serialized read-modify-write: fn(incidents) returns [result, changed]. Pruned before fn (so it never
  // sees expired incidents) and after (for the cap).
  const mutate = (fn) => withLock(`incidents:${path.resolve(file)}`, async () => {
    const incidents = await load()
    const expired = prune(incidents)
    const [result, changed] = fn(incidents)
    if (prune(incidents) || expired || changed) persist(incidents)
    return result
  })

  const storedText = (error) => {
    const { errorClass, message, stack } = describeError(error)
    const clean = (text) => scrub(stripLocations(text, fingerprintOptions))
    return {
      errorClass,
      message: clip(clean(message), MAX_MESSAGE),
      stack: stack ? clip(clean(stack.split('\n').slice(0, STACK_LINES).join('\n')), MAX_STACK) : null
    }
  }

  const report = async (source, error) => {
    assertSource(source)
    const { fingerprint } = fingerprintError(error, fingerprintOptions)
    const text = storedText(error)
    const outcome = await mutate((incidents) => {
      const t = iso(now())
      const existing = incidents.find(i => i.source === source && i.fingerprint === fingerprint && i.status !== 'resolved')
      if (existing) {
        existing.count += 1
        existing.lastSeen = t
        return [{ incident: { ...existing }, opened: false }, true]
      }
      const incident = {
        id: newId(), source, fingerprint, ...text,
        status: 'open', count: 1, firstSeen: t, lastSeen: t, dismissedAt: null, resolvedAt: null
      }
      incidents.push(incident)
      return [{ incident: { ...incident }, opened: true }, true]
    })
    if (outcome.opened) {
      const { incident } = outcome
      log(`🚨 Incident opened [${source}] ${incident.errorClass}: ${incident.message} (${fingerprint})`)
      notify('incident:opened', incident)
      coreNotice('incident-opened', incident)
    }
    return outcome
  }

  const resolve = async (source) => {
    assertSource(source)
    const resolved = await mutate((incidents) => {
      const t = iso(now())
      const matches = incidents.filter(i => i.source === source && i.status !== 'resolved')
      matches.forEach(i => { i.status = 'resolved'; i.resolvedAt = t })
      return [matches.map(i => ({ ...i })), matches.length > 0]
    })
    if (resolved.length) {
      const total = resolved.reduce((sum, i) => sum + i.count, 0)
      log(`✅ Incident resolved [${source}]: ${resolved.length} incident(s), ${total} occurrence(s)`)
      notify('incident:resolved', { source, ids: resolved.map(i => i.id) })
    }
    return resolved
  }

  const dismiss = async (id) => {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new HttpError(400, 'Invalid incident id')
    const incident = await mutate((incidents) => {
      const found = incidents.find(i => i.id === id)
      if (!found) throw new HttpError(404, 'Incident not found')
      if (found.status !== 'open') return [{ ...found }, false]
      found.status = 'dismissed'
      found.dismissedAt = iso(now())
      return [{ ...found }, true]
    })
    log(`🔕 Incident dismissed [${incident.source}] ${id}`)
    return incident
  }

  // Open incidents (most recent activity first) and closed ones still within retention.
  const list = () => mutate((incidents) => {
    const byRecent = (key) => (a, b) => key(b) - key(a)
    const open = incidents.filter(i => i.status === 'open').sort(byRecent(lastSeenOf)).map(i => ({ ...i }))
    const recent = incidents.filter(i => i.status !== 'open').sort(byRecent(closedAt)).map(i => ({ ...i }))
    return [{ open, recent }, false]
  })

  return { report, resolve, dismiss, list, flush }
}

// Shared store for the server process (data/incidents/incidents.json), created on first use.
let instance = null
const getIncidents = () => {
  if (!instance) instance = createIncidentStore()
  return instance
}

module.exports = { createIncidentStore, getIncidents, ID_PATTERN }
