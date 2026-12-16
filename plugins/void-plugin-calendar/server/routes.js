// Owner-only API under /api/calendar:
//
//   GET    /events                   { settings, events, series, windowDays, capped, subscriptions, subscriptionJob }
//                                     one-off events and the occurrences of repeating ones from 31 days back to 31
//                                     days ahead, labelled in the owner's zone, soonest first; every repeating event
//                                     with its next occurrence; the owner's own events and those of their
//                                     subscriptions (`subscriptionId` set: read-only; their one-off events only in
//                                     the window, counted with the occurrences); the subscriptions and their job
//   POST   /events                   { title, notes?, allDay, date, time?, endDate?, endTime?, timeZone?, repeat? } add one
//   PUT    /events/:id               the same fields: change one (its memory, if any, is not changed)
//   DELETE /events/:id               delete one, every occurrence of a repeating one (memories stay)
//   POST   /events/:id/skip          { on } skip the occurrence of a repeating event on date `on`
//   DELETE /events/:id/skipped       bring back every skipped occurrence of a repeating event
//   PUT    /settings                 { timeZone } the zone labels, all-day events and chat use
//   POST   /import                   { ics } add the events of a calendar file (text, at most 1 MiB) -> summary
//   GET    /export.ics               the owner's own events as a calendar file (not their subscriptions')
//   GET    /events/:id/memory        ?on= the memory a passed event (one occurrence of a repeating one) becomes
//   POST   /events/:id/remembered    { memoryId, on? } record that it became that memory
//   GET    /subscriptions            { subscriptions, intervals, job } the remote calendars subscribed to (host and a
//                                     masked tail of each address, never the address)
//   POST   /subscriptions            { url, name?, every? } subscribe: fetched once now, kept when that works
//   PUT    /subscriptions/:id        { name?, every? } rename, or refresh on a schedule (every: null for only by hand)
//   POST   /subscriptions/:id/refresh  fetch it again now, replacing its events
//   DELETE /subscriptions/:id        unsubscribe: its address and events go, memories made from them stay
//
// Changes are audited (plugin.calendar.event.create|update|delete|skip|unskip|remember, .import, .export, .settings,
// .subscription.add|update|refresh|remove) with ids, dates, counts, hosts and changed keys, never titles, notes or a
// subscription's address. Nothing here runs on its own (scheduled refreshes are the subscriptions job's).
const { MAX_EVENTS } = require('./store')
const ev = require('./events')
const recurrence = require('./recurrence')
const { parseIcs, toIcs } = require('./ics')
const time = require('./time')
const { publicView, EVERY, JOB } = require('./subscriptions')

const IMPORTS_PER_MINUTE = 10
const FETCHES_PER_MINUTE = 10
const MEMORY_ID = /^mem_cal_[0-9a-f]{12}(?:_\d{8})?$/
// How far back and ahead the page is shown the occurrences of repeating events, at most how many, and how many rule
// periods one request may walk to find them and each repeating event's next occurrence
const WINDOW_DAYS = 31
const MAX_OCCURRENCES = 2000
const REQUEST_PERIODS = 100_000

// What decides where a repeating event's occurrences fall: when they change, its skipped and changed occurrences no
// longer belong to it
const shapeKey = (e) => JSON.stringify([e.allDay, e.start, e.end, e.timeZone, e.startDate, e.endDate, e.repeat || null])

// The subscriptions job as the page shows it
const jobOf = (status) => status && { enabled: status.enabled, running: status.running, nextRun: status.nextRun, lastRun: status.lastRun }

function createRouter ({ express, store, subscriptions, schedule, lib, audit, requireOwner, now = () => Date.now() }) {
  const { assertSafeId, rateLimit, HttpError, neutralizeText } = lib
  const router = express.Router()
  router.use(requireOwner)

  const limitOf = (limit, error) => rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error })
  })
  const importLimit = limitOf(IMPORTS_PER_MINUTE, 'Too many imports; try again in a minute')
  const fetchLimit = limitOf(FETCHES_PER_MINUTE, 'Too many subscription fetches; try again in a minute')

  const view = async (event) => {
    const zone = await store.zone()
    return event.repeat ? ev.seriesViewOf(event, { zone, now: now(), budget: recurrence.budgetOf(REQUEST_PERIODS) }) : ev.viewOf(event, { zone, now: now() })
  }
  // An event of the owner's or of a subscription; `own` refuses a subscription's, which is read-only
  const eventOf = async (raw, { own = false } = {}) => {
    const id = assertSafeId(raw)
    const event = (await store.get(id)) || (await subscriptions.getEvent(id))
    if (!event) throw new HttpError(404, 'No such event')
    if (own && event.subscriptionId) throw new HttpError(403, 'This event comes from a subscribed calendar: it is read-only')
    return event
  }
  // Change an event where it is kept: fn(event) changes it in place and returns the result
  const updateEvent = (event, fn) => (event.subscriptionId
    ? subscriptions.updateEvent(event.id, fn)
    : store.update((data) => fn(findIn(data, event.id))))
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
    const { settings, events: own } = await store.load()
    const events = [...own, ...await subscriptions.events()]
    const zone = settings.timeZone
    const t = now()
    const repeating = events.filter(e => e.repeat)
    const series = new Map(repeating.map(e => [e.id, e]))
    const budget = recurrence.budgetOf(REQUEST_PERIODS)
    const from = t - WINDOW_DAYS * time.DAY_MS
    const to = t + WINDOW_DAYS * time.DAY_MS
    const { occurrences, capped } = recurrence.occurrencesIn(repeating, { from, to, zone, limit: MAX_OCCURRENCES, budget })
    // Subscribed one-off events count like occurrences: only the window's, within the same cap, the soonest kept
    const subscribed = events.filter(e => !e.repeat && e.subscriptionId && ev.endsAt(e, zone) > from && ev.startsAt(e, zone) < to)
    const windowed = [...occurrences, ...subscribed].sort(byStart(zone))
    const seriesViews = repeating.sort(byStart(zone)).map(e => ev.seriesViewOf(e, { zone, now: t, budget }))
    res.json({
      success: true,
      settings,
      events: [...own.filter(e => !e.repeat), ...windowed.slice(0, MAX_OCCURRENCES)].sort(byStart(zone)).map(e => ev.viewOf(e, { zone, now: t, series: series.get(e.id) || e })),
      series: seriesViews,
      windowDays: WINDOW_DAYS,
      capped: capped || budget.out || windowed.length > MAX_OCCURRENCES,
      subscriptions: (await subscriptions.list()).map(publicView),
      subscriptionJob: jobOf(schedule?.get(JOB.id))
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
    const { id } = await eventOf(req.params.id, { own: true })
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
    const { id } = await eventOf(req.params.id, { own: true })
    await store.update((data) => { data.events = data.events.filter(e => e.id !== id) })
    audit(req, 'event.delete', id, {})
    res.json({ success: true })
  })

  router.post('/events/:id/skip', async (req, res) => {
    const { id } = await eventOf(req.params.id, { own: true })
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
    const { id } = await eventOf(req.params.id, { own: true })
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
    const text = ev.fileText(lib)
    const summary = await store.update((data) => {
      const known = new Set(data.events.map(e => e.uid))
      const sameAs = new Set(data.events.map(e => `${e.title}|${e.start || e.startDate}`))
      let imported = 0
      let duplicates = 0
      let flagged = 0
      let repeating = 0
      for (const raw of parsed.events) {
        const event = ev.eventFromFile(raw, { id: ev.newId(), source: 'ics', at, text })
        const key = `${event.title}|${raw.start || raw.startDate}`
        if ((raw.uid && known.has(raw.uid)) || (!raw.uid && sameAs.has(key))) { duplicates++; continue }
        if (data.events.length >= MAX_EVENTS) break
        if (ev.isFlagged(event)) flagged++
        if (raw.repeat) repeating++
        data.events.push(event)
        known.add(event.uid)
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
    const target = await eventOf(req.params.id)
    const { id } = target
    const { memoryId, on } = req.body || {}
    const zone = await store.zone()
    const event = await updateEvent(target, (found) => {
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

  router.get('/subscriptions', async (req, res) => res.json({
    success: true,
    subscriptions: (await subscriptions.list()).map(publicView),
    intervals: EVERY,
    job: jobOf(schedule?.get(JOB.id))
  }))

  router.post('/subscriptions', fetchLimit, async (req, res) => {
    const { url, name, every = null } = req.body || {}
    const { subscription, summary } = await subscriptions.add({ url, name, every })
    audit(req, 'subscription.add', subscription.id, { host: subscription.host, every, events: summary.events, flagged: summary.flagged })
    res.status(201).json({ success: true, subscription: publicView(subscription), summary })
  })

  router.put('/subscriptions/:id', async (req, res) => {
    const { name, every } = req.body || {}
    const subscription = await subscriptions.update(req.params.id, { name, every })
    audit(req, 'subscription.update', subscription.id, { keys: ['name', 'every'].filter(k => req.body?.[k] !== undefined), every: subscription.every })
    res.json({ success: true, subscription: publicView(subscription) })
  })

  router.post('/subscriptions/:id/refresh', fetchLimit, async (req, res) => {
    const { subscription, summary } = await subscriptions.refresh(req.params.id)
    audit(req, 'subscription.refresh', subscription.id, { events: summary.events, flagged: summary.flagged })
    res.json({ success: true, subscription: publicView(subscription), summary })
  })

  router.delete('/subscriptions/:id', async (req, res) => {
    const subscription = await subscriptions.remove(req.params.id)
    audit(req, 'subscription.remove', subscription.id, {})
    res.json({ success: true })
  })

  router.use(lib.createErrorHandler({ fields: (err) => (err.memoryId ? { memoryId: err.memoryId } : {}) }))
  return router
}

module.exports = { createRouter }
