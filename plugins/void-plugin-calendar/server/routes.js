// Owner-only API under /api/calendar:
//
//   GET    /events                   { settings, events, series, windowDays, capped } one-off events and the occurrences
//                                     of repeating ones from 31 days back to 31 days ahead, labelled in the owner's
//                                     zone, soonest first; every repeating event with its next occurrence
//   POST   /events                   { title, notes?, allDay, date, time?, endDate?, endTime?, timeZone?, repeat? } add one
//   PUT    /events/:id               the same fields: change one (its memory, if any, is not changed)
//   DELETE /events/:id               delete one, every occurrence of a repeating one (memories stay)
//   POST   /events/:id/skip          { on } skip the occurrence of a repeating event on date `on`
//   DELETE /events/:id/skipped       bring back every skipped occurrence of a repeating event
//   PUT    /settings                 { timeZone } the zone labels, all-day events and chat use
//   POST   /import                   { ics } add the events of a calendar file (text, at most 1 MiB) -> summary
//   GET    /export.ics               every event as a calendar file
//   GET    /events/:id/memory        ?on= the memory a passed event (one occurrence of a repeating one) becomes
//   POST   /events/:id/remembered    { memoryId, on? } record that it became that memory
//
// Changes are audited (plugin.calendar.event.create|update|delete|skip|unskip|remember, .import, .export, .settings)
// with ids, dates, counts and changed keys, never titles or notes. Nothing here runs on its own.
const { MAX_EVENTS } = require('./store')
const ev = require('./events')
const recurrence = require('./recurrence')
const { parseIcs, toIcs } = require('./ics')
const time = require('./time')

const IMPORTS_PER_MINUTE = 10
const MEMORY_ID = /^mem_cal_[0-9a-f]{12}(?:_\d{8})?$/
// How far back and ahead the page is shown the occurrences of repeating events, at most how many, and how many rule
// periods one request may walk to find them and each repeating event's next occurrence
const WINDOW_DAYS = 31
const MAX_OCCURRENCES = 2000
const REQUEST_PERIODS = 100_000

// What decides where a repeating event's occurrences fall: when they change, its skipped and changed occurrences no
// longer belong to it
const shapeKey = (e) => JSON.stringify([e.allDay, e.start, e.end, e.timeZone, e.startDate, e.endDate, e.repeat || null])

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

  const view = async (event) => {
    const zone = await store.zone()
    return event.repeat ? ev.seriesViewOf(event, { zone, now: now(), budget: recurrence.budgetOf(REQUEST_PERIODS) }) : ev.viewOf(event, { zone, now: now() })
  }
  const eventOf = async (raw) => {
    const event = await store.get(assertSafeId(raw))
    if (!event) throw new HttpError(404, 'No such event')
    return event
  }
  const byStart = (zone) => (a, b) => ev.startsAt(a, zone) - ev.startsAt(b, zone)
  const findIn = (data, id) => {
    const found = data.events.find(e => e.id === id)
    if (!found) throw new HttpError(404, 'No such event')
    return found
  }
  // The event itself, or for a repeating one its occurrence on date `on`
  const occurrenceOf = (event, on) => {
    if (!event.repeat) return event
    if (!time.parseDate(on)) throw new HttpError(400, 'on must be the date (YYYY-MM-DD) of one occurrence of this repeating event')
    const occurrence = recurrence.occurrenceOn(event, on)
    if (!occurrence) throw new HttpError(404, 'This repeating event has no occurrence on that date')
    return occurrence
  }
  const repeatingOf = (data, id) => {
    const found = findIn(data, id)
    if (!found.repeat) throw new HttpError(400, 'Only a repeating event has occurrences')
    return found
  }

  router.get('/events', async (req, res) => {
    const { settings, events } = await store.load()
    const zone = settings.timeZone
    const t = now()
    const repeating = events.filter(e => e.repeat)
    const series = new Map(repeating.map(e => [e.id, e]))
    const budget = recurrence.budgetOf(REQUEST_PERIODS)
    const { occurrences, capped } = recurrence.occurrencesIn(repeating, { from: t - WINDOW_DAYS * time.DAY_MS, to: t + WINDOW_DAYS * time.DAY_MS, zone, limit: MAX_OCCURRENCES, budget })
    const seriesViews = repeating.sort(byStart(zone)).map(e => ev.seriesViewOf(e, { zone, now: t, budget }))
    res.json({
      success: true,
      settings,
      events: [...events.filter(e => !e.repeat), ...occurrences].sort(byStart(zone)).map(e => ev.viewOf(e, { zone, now: t, series: series.get(e.id) || e })),
      series: seriesViews,
      windowDays: WINDOW_DAYS,
      capped: capped || budget.out
    })
  })

  router.post('/events', async (req, res) => {
    const body = req.body || {}
    const zone = await store.zone()
    const text = ev.textFromInput(body, { HttpError })
    const times = ev.timesFromInput(body, { zone, HttpError })
    const repeat = ev.repeatFromInput(body, times, { HttpError })
    const at = new Date(now()).toISOString()
    const event = await store.update((data) => {
      if (data.events.length >= MAX_EVENTS) throw new HttpError(400, `At most ${MAX_EVENTS} events: delete some first`)
      const id = ev.newId()
      const created = { id, uid: `${id}@void-server`, ...text, ...times, repeat, ...(repeat ? { exdates: [], overrides: {}, remembered: {} } : {}), source: 'manual', signals: [], createdAt: at, updatedAt: at, memoryId: null, rememberedAt: null }
      data.events.push(created)
      return created
    })
    audit(req, 'event.create', event.id, { allDay: event.allDay, repeat: repeat?.freq || null })
    res.status(201).json({ success: true, event: await view(event) })
  })

  router.put('/events/:id', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    const body = req.body || {}
    const text = ev.textFromInput(body, { HttpError })
    const times = ev.timesFromInput(body, { zone: await store.zone(), HttpError })
    const repeat = ev.repeatFromInput(body, times, { HttpError })
    let cleared = 0
    const event = await store.update((data) => {
      const found = findIn(data, id)
      const reshaped = shapeKey(found) !== shapeKey({ ...times, repeat })
      // The owner's own words now: an imported event's signals no longer apply
      Object.assign(found, text, times, { repeat, signals: [], updatedAt: new Date(now()).toISOString() })
      if (!repeat || reshaped) {
        // Skipped and changed occurrences were of the old dates: they go; which occurrences became memories stays
        cleared = (found.exdates?.length || 0) + Object.keys(found.overrides || {}).length
        if (repeat) Object.assign(found, { exdates: [], overrides: {}, remembered: found.remembered || {} })
        else { delete found.exdates; delete found.overrides }
      }
      return found
    })
    audit(req, 'event.update', id, { allDay: event.allDay, repeat: repeat?.freq || null, cleared })
    res.json({ success: true, event: await view(event) })
  })

  router.delete('/events/:id', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    await store.update((data) => { data.events = data.events.filter(e => e.id !== id) })
    audit(req, 'event.delete', id, {})
    res.json({ success: true })
  })

  router.post('/events/:id/skip', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    const { on } = req.body || {}
    const event = await store.update((data) => {
      const found = repeatingOf(data, id)
      occurrenceOf(found, on)
      if (found.exdates.length >= recurrence.MAX_EXDATES) throw new HttpError(400, `At most ${recurrence.MAX_EXDATES} skipped occurrences: bring them back or change the event`)
      found.exdates = [...found.exdates, on].sort()
      found.updatedAt = new Date(now()).toISOString()
      return found
    })
    audit(req, 'event.skip', id, { on })
    res.json({ success: true, event: await view(event) })
  })

  router.delete('/events/:id/skipped', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    let count = 0
    const event = await store.update((data) => {
      const found = repeatingOf(data, id)
      count = found.exdates.length
      found.exdates = []
      found.updatedAt = new Date(now()).toISOString()
      return found
    })
    audit(req, 'event.unskip', id, { count })
    res.json({ success: true, event: await view(event) })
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
    // Someone else's text: core's plugin-text neutralisation, then the plugin's own cleaning and caps
    const clean = (text, max) => ev.cleanText(neutralizeText(text), max)
    const signalsOf = (title, notes) => [...new Set(detectInjection(`${title}\n${notes}`).signals.map(s => s.code))].sort()
    const summary = await store.update((data) => {
      const known = new Set(data.events.map(e => e.uid))
      const sameAs = new Set(data.events.map(e => `${e.title}|${e.start || e.startDate}`))
      let imported = 0
      let duplicates = 0
      let flagged = 0
      let repeating = 0
      for (const raw of parsed.events) {
        const title = clean(raw.title, ev.MAX_TITLE) || 'Untitled event'
        const notes = clean(raw.notes, ev.MAX_NOTES)
        const key = `${title}|${raw.start || raw.startDate}`
        if ((raw.uid && known.has(raw.uid)) || (!raw.uid && sameAs.has(key))) { duplicates++; continue }
        if (data.events.length >= MAX_EVENTS) break
        const id = ev.newId()
        const signals = signalsOf(title, notes)
        const times = { allDay: raw.allDay, start: raw.start, end: raw.end, timeZone: raw.timeZone, startDate: raw.startDate, endDate: raw.endDate }
        const series = raw.repeat
          ? {
              exdates: raw.exdates,
              // A changed occurrence's text is someone else's too, flagged on its own
              overrides: Object.fromEntries(Object.entries(raw.overrides).map(([date, o]) => {
                const t = clean(o.title, ev.MAX_TITLE)
                const n = clean(o.notes, ev.MAX_NOTES)
                return [date, { allDay: o.allDay, start: o.start, end: o.end, timeZone: o.timeZone, startDate: o.startDate, endDate: o.endDate, title: t, notes: n, signals: signalsOf(t, n) }]
              })),
              remembered: {}
            }
          : {}
        if (signals.length || Object.values(series.overrides || {}).some(o => o.signals.length)) flagged++
        if (raw.repeat) repeating++
        const uid = raw.uid || `${id}@void-server`
        data.events.push({ id, uid, title, notes, ...times, repeat: raw.repeat, ...series, source: 'ics', signals, createdAt: at, updatedAt: at, memoryId: null, rememberedAt: null })
        known.add(uid)
        sameAs.add(key)
        imported++
      }
      return { imported, duplicates, flagged, repeating, skipped: parsed.skipped, firstOnly: parsed.firstOnly, unsupported: parsed.unsupported, zonesAssumed: parsed.zonesAssumed, truncated: parsed.truncated || imported + duplicates < parsed.events.length }
    })
    audit(req, 'import', null, { imported: summary.imported, duplicates: summary.duplicates, flagged: summary.flagged })
    res.json({ success: true, zone, ...summary })
  })

  router.get('/export.ics', async (req, res) => {
    const { events, settings } = await store.load()
    audit(req, 'export', null, { events: events.length })
    res.set('Content-Type', 'text/calendar; charset=utf-8')
    res.set('Content-Disposition', 'attachment; filename="void-calendar.ics"')
    res.send(toIcs([...events].sort(byStart(settings.timeZone)), { now: now() }))
  })

  router.get('/events/:id/memory', async (req, res) => {
    const event = await eventOf(req.params.id)
    const zone = await store.zone()
    const item = occurrenceOf(event, req.query.on)
    if (item.memoryId) throw Object.assign(new HttpError(409, 'This event is already a memory'), { memoryId: item.memoryId })
    const refusal = ev.rememberRefusal(item, { zone, now: now(), HttpError })
    if (refusal) throw refusal
    res.json({ success: true, memory: ev.memoryOf(item, { zone, neutralize: neutralizeText, series: event }) })
  })

  router.post('/events/:id/remembered', async (req, res) => {
    const { id } = await eventOf(req.params.id)
    const { memoryId, on } = req.body || {}
    const zone = await store.zone()
    const event = await store.update((data) => {
      const found = findIn(data, id)
      const item = occurrenceOf(found, on)
      const refusal = ev.rememberRefusal(item, { zone, now: now(), HttpError })
      if (refusal) throw refusal
      const expected = ev.memoryIdOf(found, found.repeat ? on : null)
      if (typeof memoryId !== 'string' || !MEMORY_ID.test(memoryId) || memoryId !== expected) throw new HttpError(400, 'memoryId must be the memory this event becomes')
      if (found.repeat) {
        found.remembered = { ...found.remembered, [on]: memoryId }
      } else {
        found.memoryId = memoryId
        found.rememberedAt = found.rememberedAt || new Date(now()).toISOString()
      }
      return found
    })
    audit(req, 'event.remember', id, { memoryId, ...(event.repeat ? { on } : {}) })
    const shown = event.repeat
      ? ev.viewOf(recurrence.occurrenceOn(event, on), { zone, now: now(), series: event })
      : await view(event)
    res.json({ success: true, event: shown })
  })

  router.use(lib.createErrorHandler({ fields: (err) => (err.memoryId ? { memoryId: err.memoryId } : {}) }))
  return router
}

module.exports = { createRouter }
