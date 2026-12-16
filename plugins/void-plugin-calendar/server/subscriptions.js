// Remote calendar subscriptions, opt-in: the owner adds a calendar's address (an ICS URL; webcal:// is read as
// https://). Nothing is fetched until they do, and no address is ever taken from anywhere else (a calendar file's own
// links are never followed). Each subscription's events are a read-only layer beside the owner's own events,
// replaced on every refresh.
//
// - Fetching goes through the web capability (SSRF-safe: public http(s) hosts on the default ports, checked after
//   DNS and on every redirect; redirects held to the address's own host; at most 1 MiB within 20 seconds; no cookies
//   or credentials), then the same defensive parser as an imported file (ics.js) and the same cleaning and
//   injection checks (events.eventFromFile). A flagged event is kept from chat and cannot be remembered.
// - The address is a secret (a calendar URL usually holds a token): it is stored only through the secrets
//   capability (encrypted, data/secrets.json, 0600, registered with the log scrubber), fetched with `secretUrl` so
//   the request log names only the host, and never logged, audited or returned. What is kept and shown is its host
//   and a masked tail ("…a1b2"), plus a hash to refuse adding the same address twice.
// - A refresh replaces the layer, keyed by UID: an event's id is derived from the address and the event's UID, so
//   the same event keeps its id, and whether (and which occurrences) it became memories, across refreshes (and its
//   memory id even when the subscription is removed and added again). An event gone from the calendar is gone from
//   the layer; its memories stay.
// - Refreshing on a schedule is off until the owner picks an interval (hourly at the most often). One scheduler job
//   (`void-plugin-calendar:subscriptions`, Settings › Jobs) wakes hourly and refreshes the subscriptions that are
//   due, at most PER_RUN a run, PAUSE_MS apart. A failed scheduled refresh is tried again after twice the interval,
//   then four times, and so on (at most MAX_BACKOFF); a rate-limited fetch ends the run with the rest still due.
//
// Data (0600, written atomically): subscriptions.json { version, subscriptions: [meta] } and layers/<id>.json
// { version, events: [...] }.
const crypto = require('crypto')
const fs = require('fs')
const { setTimeout: sleep } = require('timers/promises')
const { parseIcs, MAX_BYTES } = require('./ics')
const ev = require('./events')

const HOUR = 3_600_000
const DAY = 24 * HOUR
const INTERVALS = { hourly: HOUR, '6h': 6 * HOUR, daily: DAY, weekly: 7 * DAY }
const EVERY = Object.keys(INTERVALS)
const MAX_SUBSCRIPTIONS = 20
const MAX_NAME = 80
const MAX_URL = 2048
const MAX_ERROR = 300
const MAX_BACKOFF = 7 * DAY
const JITTER = 0.1
const PER_RUN = 10
const PAUSE_MS = 2_000
const FETCH = { accept: 'text/calendar, text/plain;q=0.5, */*;q=0.1', maxBytes: MAX_BYTES, timeoutMs: 20_000 }
const FILE_VERSION = 1
const JOB = { id: 'subscriptions', name: 'Calendar: refresh subscriptions', schedule: 'every 1h', maxRuntimeMs: 15 * 60_000 }

const iso = (ms) => new Date(ms).toISOString()
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')
const secretName = (id) => `subscription-${id}`

/**
 * The owner's address, checked: { url, host, tail, hash } or an HttpError (400). webcal:// is https://; only http(s),
 * no user name or password. Whether the host is public is checked by the web capability when it is fetched.
 */
function addressOf (raw, { HttpError }) {
  const bad = (message) => { throw new HttpError(400, message) }
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL) bad(`url must be a calendar address of at most ${MAX_URL} characters`)
  const text = raw.trim().replace(/^webcals?:\/\//i, 'https://')
  if (!URL.canParse(text)) bad('url is not a valid address')
  const url = new URL(text)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') bad('url must be an https://, http:// or webcal:// address')
  if (url.username || url.password) bad('An address with a user name or password is not used')
  // A name without a dot is a local one (a public host has one, an IP literal too): refused before any fetch
  if (!url.hostname.includes('.') && !url.hostname.startsWith('[')) bad('The address must name a public host')
  url.hash = ''
  const href = url.href
  const rest = `${url.pathname}${url.search}`
  return { url: href, host: url.host, tail: rest.length > 1 ? `…${rest.slice(-4)}` : '', hash: sha(href).slice(0, 32) }
}

function createSubscriptions ({ dir, lib, web, secrets, zone, audit = () => {}, now = Date.now, random = Math.random, log = () => {}, pause = (ms, signal) => sleep(ms, undefined, { signal }) }) {
  const { HttpError, readJson, updateJson, resolveInside } = lib
  const metaFile = resolveInside(dir, 'subscriptions.json')
  const layerFile = (id) => resolveInside(dir, 'layers', `${lib.assertSafeId(id)}.json`)
  const text = ev.fileText(lib)
  const emptyMeta = () => ({ version: FILE_VERSION, subscriptions: [] })
  const emptyLayer = () => ({ version: FILE_VERSION, events: [] })
  let metaCache = null
  const layers = new Map()
  const busy = new Set()

  const loadMeta = async () => {
    if (!metaCache) {
      const data = await readJson(metaFile, null)
      metaCache = Array.isArray(data?.subscriptions) ? data : emptyMeta()
    }
    return metaCache
  }
  const updateMeta = async (fn) => {
    let out
    metaCache = await updateJson(metaFile, emptyMeta(), (current) => {
      const data = Array.isArray(current?.subscriptions) ? current : emptyMeta()
      out = fn(data)
      return data
    }, { mode: 0o600 })
    return out
  }
  const loadLayer = async (id) => {
    if (!layers.has(id)) {
      const data = await readJson(layerFile(id), null)
      layers.set(id, Array.isArray(data?.events) ? data.events : [])
    }
    return layers.get(id)
  }
  const writeLayer = async (id, fn) => {
    let out
    const data = await updateJson(layerFile(id), emptyLayer(), (current) => {
      const layer = Array.isArray(current?.events) ? current : emptyLayer()
      out = fn(layer)
      return layer
    }, { mode: 0o600 })
    layers.set(id, data.events)
    return out
  }

  // A subscription's address and layer, gone (its entry is not touched)
  const dropFiles = async (id) => {
    await secrets.delete(secretName(id))
    await fs.promises.rm(layerFile(id), { force: true })
    layers.delete(id)
  }

  const list = async () => (await loadMeta()).subscriptions
  const get = async (id) => (await list()).find(s => s.id === id) || null
  const mustGet = async (id) => {
    const sub = await get(lib.assertSafeId(id))
    if (!sub) throw new HttpError(404, 'No such subscription')
    return sub
  }

  /** Every subscription's events, each with its subscriptionId */
  const events = async () => (await Promise.all((await list()).map(s => loadLayer(s.id)))).flat()

  /** The subscription event with this id, or null */
  const getEvent = async (id) => (await events()).find(e => e.id === id) || null

  /** Change one subscription event (only what the owner may: which of it became memories); fn(event) returns the result */
  const updateEvent = async (id, fn) => {
    const event = await getEvent(id)
    if (!event) throw new HttpError(404, 'No such event')
    return writeLayer(event.subscriptionId, (layer) => {
      const found = layer.events.find(e => e.id === id)
      if (!found) throw new HttpError(404, 'No such event')
      return fn(found)
    })
  }

  const nextAt = (every, fromMs, failures = 0) => {
    const interval = INTERVALS[every]
    return iso(fromMs + Math.min(interval * 2 ** failures, Math.max(MAX_BACKOFF, interval)) + Math.floor(random() * interval * JITTER))
  }

  // Fetch and parse the calendar at `address`: the parsed file, or an HttpError (the web capability's, 502 for an
  // error status, 413/422 from the parser)
  const fetchCalendar = async ({ url, host }, signal) => {
    const page = await web.fetch(url, { ...FETCH, signal, redirectHosts: [host.replace(/:\d+$/, '')], secretUrl: true })
    if (!page.ok) throw Object.assign(new HttpError(502, `The calendar's server answered ${page.status}`), { upstreamStatus: page.status })
    return parseIcs(page.text, { zone: await zone(), HttpError })
  }

  // The layer from a parsed file: ids derived from the address and each event's UID (or, without one, its title and
  // start), so an event keeps its id and its memories across refreshes; the first of two with one key wins
  const layerOf = (sub, parsed, previous) => {
    const before = new Map(previous.map(e => [e.id, e]))
    const at = iso(now())
    const out = new Map()
    for (const raw of parsed.events) {
      const key = raw.uid || `${raw.title}|${raw.start || raw.startDate}`
      const id = `evt_${sha(`${sub.hash}|${key}`).slice(0, 12)}`
      if (out.has(id)) continue
      const event = ev.eventFromFile(raw, { id, source: 'subscription', at, text, extra: { subscriptionId: sub.id } })
      const old = before.get(id)
      if (old) {
        event.createdAt = old.createdAt
        event.memoryId = old.memoryId || null
        event.rememberedAt = old.rememberedAt || null
        if (event.repeat && old.remembered) event.remembered = old.remembered
      }
      out.set(id, event)
    }
    return [...out.values()]
  }

  const summaryOf = (parsed, layer) => ({
    events: layer.length,
    flagged: layer.filter(ev.isFlagged).length,
    repeating: parsed.repeating,
    firstOnly: parsed.firstOnly,
    unsupported: parsed.unsupported,
    skipped: parsed.skipped,
    zonesAssumed: parsed.zonesAssumed,
    truncated: parsed.truncated
  })

  // Errors as they may be shown and stored: an HttpError's own message (they never hold the address), anything else
  // as unexpected
  const errorOf = (err) => ({
    message: err?.status ? String(err.message).slice(0, MAX_ERROR) : 'Unexpected error: see the server log',
    status: err?.upstreamStatus || err?.status || null,
    code: err?.code || null
  })

  /** Add a subscription: fetched once now, kept only when that works. Resolves { subscription, summary } */
  const add = async ({ url, name, every = null }) => {
    const address = addressOf(url, { HttpError })
    if (every !== null && !EVERY.includes(every)) throw new HttpError(400, `every must be ${EVERY.join(', ')} or null`)
    const label = ev.cleanText(name ?? '', MAX_NAME) || address.host
    const current = await list()
    if (current.length >= MAX_SUBSCRIPTIONS) throw new HttpError(400, `At most ${MAX_SUBSCRIPTIONS} subscriptions: remove one first`)
    if (current.some(s => s.hash === address.hash)) throw new HttpError(409, 'You are already subscribed to this calendar')
    const parsed = await fetchCalendar(address)
    const id = `sub_${crypto.randomBytes(6).toString('hex')}`
    const t = now()
    const sub = { id, name: label, host: address.host, tail: address.tail, hash: address.hash, every, nextAt: every ? nextAt(every, t) : null, createdAt: iso(t), refreshedAt: iso(t), failures: 0, lastResult: null }
    const layer = layerOf(sub, parsed, [])
    sub.lastResult = { ok: true, at: iso(t), ...summaryOf(parsed, layer) }
    // Any step failing takes back the ones before it: no address or layer is left without its subscription
    try {
      await secrets.set(secretName(id), address.url, { description: `Calendar subscription address (${address.host})` })
      await writeLayer(id, (data) => { data.events = layer })
      // Checked again where it is written: two adds at once must not both win
      await updateMeta((data) => {
        if (data.subscriptions.length >= MAX_SUBSCRIPTIONS) throw new HttpError(400, `At most ${MAX_SUBSCRIPTIONS} subscriptions: remove one first`)
        if (data.subscriptions.some(s => s.hash === address.hash)) throw new HttpError(409, 'You are already subscribed to this calendar')
        data.subscriptions.push(sub)
      })
    } catch (err) {
      await dropFiles(id)
      throw err
    }
    return { subscription: sub, summary: sub.lastResult }
  }

  /**
   * Fetch a subscription again and replace its layer. Resolves { subscription, summary }; a failure is recorded on
   * the subscription (a scheduled one also delays its next try) and thrown.
   */
  const refresh = async (id, { scheduled = false, signal } = {}) => {
    const sub = await mustGet(id)
    if (busy.has(sub.id)) throw new HttpError(409, 'This subscription is being refreshed')
    busy.add(sub.id)
    try {
      const url = await secrets.get(secretName(sub.id))
      if (!url) throw new HttpError(410, 'The address of this subscription is gone: remove it and add it again')
      const parsed = await fetchCalendar({ url, host: sub.host }, signal)
      const layer = await writeLayer(sub.id, (data) => {
        data.events = layerOf(sub, parsed, data.events)
        return data.events
      })
      const t = now()
      const summary = { ok: true, at: iso(t), ...summaryOf(parsed, layer) }
      const updated = await updateMeta((data) => {
        const found = data.subscriptions.find(s => s.id === sub.id)
        if (!found) return null
        Object.assign(found, { refreshedAt: iso(t), failures: 0, lastResult: summary, nextAt: found.every ? nextAt(found.every, t) : null })
        return found
      })
      // Unsubscribed while it was fetched or written: the layer just written goes too
      if (!updated) {
        await dropFiles(sub.id)
        throw new HttpError(404, 'No such subscription')
      }
      return { subscription: updated, summary }
    } catch (err) {
      // Not the subscription's fault (the web capability or the site asks to slow down, or the job was stopped): it
      // stays as it was
      if (err?.status !== 429 && !signal?.aborted) {
        await updateMeta((data) => {
          const found = data.subscriptions.find(s => s.id === sub.id)
          if (!found) return
          const failures = scheduled ? (found.failures || 0) + 1 : found.failures || 0
          Object.assign(found, { failures, lastResult: { ok: false, at: iso(now()), ...errorOf(err) } })
          if (scheduled && found.every) found.nextAt = nextAt(found.every, now(), failures)
        })
      }
      throw err
    } finally {
      busy.delete(sub.id)
    }
  }

  /** Change a subscription's name or schedule (null: only when the owner refreshes) */
  const update = async (id, { name, every }) => {
    await mustGet(id)
    if (every !== undefined && every !== null && !EVERY.includes(every)) throw new HttpError(400, `every must be ${EVERY.join(', ')} or null`)
    if (name !== undefined && (typeof name !== 'string' || !ev.cleanText(name, MAX_NAME))) throw new HttpError(400, `name must be text of 1-${MAX_NAME} characters`)
    return updateMeta((data) => {
      const found = data.subscriptions.find(s => s.id === id)
      // Removed while this change was on its way
      if (!found) throw new HttpError(404, 'No such subscription')
      if (name !== undefined) found.name = ev.cleanText(name, MAX_NAME)
      if (every !== undefined) {
        found.every = every
        found.failures = 0
        // From the last refresh, or soon when that is longer ago than the interval
        found.nextAt = every ? nextAt(every, Math.max(Date.parse(found.refreshedAt) || 0, now() - INTERVALS[every])) : null
      }
      return found
    })
  }

  /** Remove a subscription: its address, its layer and its entry. Memories made from its events stay. */
  const remove = async (id) => {
    const sub = await mustGet(id)
    await updateMeta((data) => { data.subscriptions = data.subscriptions.filter(s => s.id !== sub.id) })
    await dropFiles(sub.id)
    return sub
  }

  /**
   * The scheduler job's run: refresh the subscriptions that are due. Each refresh is audited as
   * subscription.refresh with `scheduled: true` (the actor is the system). Resolves { due, refreshed, failed }
   */
  const runDue = async ({ signal, log: jobLog = log } = {}) => {
    const t = now()
    const due = (await list())
      .filter(s => s.every && Date.parse(s.nextAt) <= t)
      .sort((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt))
    const outcome = { due: due.length, refreshed: 0, failed: 0 }
    for (const [i, { id }] of due.slice(0, PER_RUN).entries()) {
      if (signal?.aborted) break
      if (i > 0 && !await pause(PAUSE_MS, signal).then(() => true, () => false)) break
      const result = await refresh(id, { scheduled: true, signal }).catch(err => ({ err }))
      if (!result.err) {
        audit(null, 'subscription.refresh', id, { scheduled: true, events: result.summary.events, flagged: result.summary.flagged })
        outcome.refreshed++
        continue
      }
      if (result.err.status === 429) { jobLog('stopped early (rate-limited); the rest stay due'); break }
      // Removed meanwhile, or already being refreshed by the owner
      if (result.err.status === 404 || result.err.status === 409) continue
      audit(null, 'subscription.refresh', id, { scheduled: true, failed: true, status: result.err.upstreamStatus || result.err.status || null })
      log(`⚠️ Scheduled refresh of calendar subscription ${id} failed: ${result.err.code || result.err.status || result.err.name}`)
      outcome.failed++
    }
    jobLog(`${outcome.refreshed} refreshed, ${outcome.failed} failed, ${outcome.due - outcome.refreshed - outcome.failed} left due`)
    return outcome
  }

  return { list, events, getEvent, updateEvent, add, refresh, update, remove, runDue }
}

/** A subscription as the page and the API show it: never its address or the address's hash */
const publicView = ({ hash, ...sub }) => sub

module.exports = { createSubscriptions, addressOf, publicView, EVERY, JOB }
