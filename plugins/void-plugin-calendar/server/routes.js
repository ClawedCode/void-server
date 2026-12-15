// Owner-only API under /api/calendar:
//
//   GET    /events                   { settings, events } every event with labels in the owner's zone, soonest first
//   POST   /events                   { title, notes?, allDay, date, time?, endDate?, endTime?, timeZone? } add one
//   PUT    /events/:id               the same fields: change one (its memory, if any, is not changed)
//   DELETE /events/:id               delete one (its memory, if any, stays)
//   PUT    /settings                 { timeZone } the zone labels, all-day events and chat use
//   POST   /import                   { ics } add the events of a calendar file (text, at most 1 MiB) -> summary
//   GET    /export.ics               every event as a calendar file
//   GET    /events/:id/memory        the memory a passed event becomes (the page then creates it, see README)
//   POST   /events/:id/remembered    { memoryId } record that it became that memory
//
// Changes are audited (plugin.calendar.event.create|update|delete|remember, .import, .export, .settings) with ids,
// counts and changed keys, never titles or notes. Nothing here runs on its own.
const { MAX_EVENTS } = require('./store')
const ev = require('./events')
const { parseIcs, toIcs } = require('./ics')
const time = require('./time')

const IMPORTS_PER_MINUTE = 10
const MEMORY_ID = /^mem_cal_[0-9a-f]{12}$/

function createRouter ({ express, store, lib, audit, requireOwner, now = () => Date.now() }) {
  const { assertSafeId, rateLimit, HttpError, detectInjection, neutralizeText } = lib
  const router = express.Router()
  router.use(requireOwner)

  const importLimit = rateLimit({
    windowMs: 60_000,
    limit: IMPORTS_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: 'Too many imports; try again in a minute' })
  })

  const view = async (event) => ev.viewOf(event, { zone: await store.zone(), now: now() })
  const eventOf = async (raw) => {
    const event = await store.get(assertSafeId(raw))
    if (!event) throw new HttpError(404, 'No such event')
    return event
  }
  const byStart = (zone) => (a, b) => ev.startsAt(a, zone) - ev.startsAt(b, zone)

  router.get('/events', async (req, res) => {
    const { settings, events } = await store.load()
    const t = now()
    res.json({
      success: true,
      settings,
      events: [...events].sort(byStart(settings.timeZone)).map(e => ev.viewOf(e, { zone: settings.timeZone, now: t }))
    })
  })

  router.post('/events', async (req, res) => {
    const body = req.body || {}
    const zone = await store.zone()
    const text = ev.textFromInput(body, { HttpError })
    const times = ev.timesFromInput(body, { zone, HttpError })
    const at = new Date(now()).toISOString()
    const event = await store.update((data) => {
      if (data.events.length >= MAX_EVENTS) throw new HttpError(400, `At most ${MAX_EVENTS} events: delete some first`)
      const id = ev.newId()
      const created = { id, uid: `${id}@void-server`, ...text, ...times, source: 'manual', signals: [], createdAt: at, updatedAt: at, memoryId: null, rememberedAt: null }
      data.events.push(created)
      return created
    })
    audit(req, 'event.create', event.id, { allDay: event.allDay })
    res.status(201).json({ success: true, event: await view(event) })
  })

  router.put('/events/:id', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    const body = req.body || {}
    const text = ev.textFromInput(body, { HttpError })
    const times = ev.timesFromInput(body, { zone: await store.zone(), HttpError })
    const event = await store.update((data) => {
      const found = data.events.find(e => e.id === id)
      if (!found) throw new HttpError(404, 'No such event')
      // The owner's own words now: an imported event's signals no longer apply
      Object.assign(found, text, times, { signals: [], updatedAt: new Date(now()).toISOString() })
      return found
    })
    audit(req, 'event.update', id, { allDay: event.allDay })
    res.json({ success: true, event: await view(event) })
  })

  router.delete('/events/:id', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    await store.update((data) => { data.events = data.events.filter(e => e.id !== id) })
    audit(req, 'event.delete', id, {})
    res.json({ success: true })
  })

  router.put('/settings', async (req, res) => {
    const { timeZone } = req.body || {}
    if (!time.isTimeZone(timeZone)) throw new HttpError(400, 'timeZone must be a time zone name such as Europe/Berlin')
    const settings = await store.update((data) => {
      data.settings.timeZone = timeZone
      return data.settings
    })
    audit(req, 'settings', null, { keys: ['timeZone'] })
    res.json({ success: true, settings })
  })

  router.post('/import', importLimit, async (req, res) => {
    const { ics } = req.body || {}
    if (typeof ics !== 'string' || !ics.trim()) throw new HttpError(400, 'ics must be the text of a calendar file')
    const zone = await store.zone()
    const parsed = parseIcs(ics, { zone, HttpError })
    const at = new Date(now()).toISOString()
    const summary = await store.update((data) => {
      const known = new Set(data.events.map(e => e.uid))
      const sameAs = new Set(data.events.map(e => `${e.title}|${e.start || e.startDate}`))
      let imported = 0
      let duplicates = 0
      let flagged = 0
      for (const raw of parsed.events) {
        // Someone else's text: core's plugin-text neutralisation, then the plugin's own cleaning and caps
        const title = ev.cleanText(neutralizeText(raw.title), ev.MAX_TITLE) || 'Untitled event'
        const notes = ev.cleanText(neutralizeText(raw.notes), ev.MAX_NOTES)
        const key = `${title}|${raw.start || raw.startDate}`
        if ((raw.uid && known.has(raw.uid)) || (!raw.uid && sameAs.has(key))) { duplicates++; continue }
        if (data.events.length >= MAX_EVENTS) break
        const id = ev.newId()
        const signals = [...new Set(detectInjection(`${title}\n${notes}`).signals.map(s => s.code))].sort()
        if (signals.length) flagged++
        const uid = raw.uid || `${id}@void-server`
        data.events.push({ id, uid, title, notes, allDay: raw.allDay, start: raw.start, end: raw.end, timeZone: raw.timeZone, startDate: raw.startDate, endDate: raw.endDate, source: 'ics', signals, createdAt: at, updatedAt: at, memoryId: null, rememberedAt: null })
        known.add(uid)
        sameAs.add(key)
        imported++
      }
      return { imported, duplicates, flagged, skipped: parsed.skipped, recurring: parsed.recurring, zonesAssumed: parsed.zonesAssumed, truncated: parsed.truncated || imported + duplicates < parsed.events.length }
    })
    audit(req, 'import', null, { imported: summary.imported, duplicates: summary.duplicates, flagged: summary.flagged })
    res.json({ success: true, zone, ...summary })
  })

  router.get('/export.ics', async (req, res) => {
    const { events, settings } = await store.load()
    audit(req, 'export', null, { events: events.length })
    res.set('Content-Type', 'text/calendar; charset=utf-8')
    res.set('Content-Disposition', 'attachment; filename="void-calendar.ics"')
    res.send(toIcs([...events].sort(byStart(settings.timeZone))))
  })

  router.get('/events/:id/memory', async (req, res) => {
    const event = await eventOf(req.params.id)
    const zone = await store.zone()
    if (event.memoryId) throw Object.assign(new HttpError(409, 'This event is already a memory'), { memoryId: event.memoryId })
    const refusal = ev.rememberRefusal(event, { zone, now: now(), HttpError })
    if (refusal) throw refusal
    res.json({ success: true, memory: ev.memoryOf(event, { zone, neutralize: neutralizeText }) })
  })

  router.post('/events/:id/remembered', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    const { memoryId } = req.body || {}
    const zone = await store.zone()
    const event = await store.update((data) => {
      const found = data.events.find(e => e.id === id)
      if (!found) throw new HttpError(404, 'No such event')
      const refusal = ev.rememberRefusal(found, { zone, now: now(), HttpError })
      if (refusal) throw refusal
      if (typeof memoryId !== 'string' || !MEMORY_ID.test(memoryId) || memoryId !== ev.memoryIdOf(found)) throw new HttpError(400, 'memoryId must be the memory this event becomes')
      found.memoryId = memoryId
      found.rememberedAt = found.rememberedAt || new Date(now()).toISOString()
      return found
    })
    audit(req, 'event.remember', id, { memoryId })
    res.json({ success: true, event: await view(event) })
  })

  router.use(lib.createErrorHandler({ fields: (err) => (err.memoryId ? { memoryId: err.memoryId } : {}) }))
  return router
}

module.exports = { createRouter }
