// Repeating events: a bounded subset of iCalendar's RRULE (RFC 5545 3.3.10), expanded only inside a window.
//
// Stored rule: { freq, interval, count, until, byDay, byMonth, byMonthDay, wkst }
//   freq        DAILY | WEEKLY | MONTHLY | YEARLY
//   interval    1-1000
//   count       1-5000 occurrences (DTSTART included), or null
//   until       'YYYY-MM-DD', the last day an occurrence may start (inclusive; for a timed event a day in its own
//               zone), or null
//   byDay       ['MO', '3WE', '-1FR'] (ordinals only with MONTHLY and YEARLY)
//   byMonth     [1-12] (YEARLY only)
//   byMonthDay  [1..31 or -31..-1] (MONTHLY only)
//   wkst        the day a week starts on ('MO' unless the file says otherwise)
// Anything else (BYSETPOS, BYYEARDAY, BYWEEKNO, BYHOUR and finer, HOURLY and finer, RDATE, EXRULE, a second RRULE) is
// not read: such an event is imported as its first occurrence and the import summary says so.
//
// The rule runs on calendar dates, with no zone involved: a timed occurrence is the event's own wall-clock start time
// on that date in its own zone, so 09:00 in Berlin stays 09:00 across daylight-saving changes (a time a change skips
// moves forward by the gap and one that happens twice is the first, as for any event), and lasts as long as the first
// one. The rule makes at most one occurrence a day, so each occurrence is keyed by its date: the key of exceptions
// (EXDATE), changed occurrences (RECURRENCE-ID) and remembered ones. Nothing is expanded except for a window, and
// every expansion is bounded (periods walked, occurrences returned).
const time = require('./time')

const { DAY_MS } = time
const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const KNOWN_PARTS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTH', 'BYMONTHDAY', 'WKST'])
const MAX_INTERVAL = 1000
const MAX_COUNT = 5000
const MAX_PERIODS = 20_000
// A rule that makes no occurrence in this many periods in a row is taken to make no more (no rule in the subset that
// can still match leaves such a gap: a monthly one is ten years, a yearly one 120)
const MAX_EMPTY_PERIODS = 120
const MAX_EXDATES = 1000
const MAX_OVERRIDES = 500
const BYDAY = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/

// Dates as day numbers (days since 1970-01-01), so the rule's arithmetic never meets a zone or a clock change
const dayNumber = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS
const dateOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10)
const ymd = (n) => { const d = new Date(n * DAY_MS); return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() } }
const dayOf = (year, month, day) => Date.UTC(year, month - 1, day) / DAY_MS
const weekdayOf = (n) => (((n + 4) % 7) + 7) % 7
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate()
const LAST_DAY = dayNumber('2200-12-31')

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max
const toInt = (v) => (typeof v === 'number' ? v : /^[+-]?\d{1,6}$/.test(String(v)) ? Number(v) : NaN)

/**
 * A rule from its fields, normalised: { rule, problems } where problems names each part that is outside the subset
 * (empty when the rule is usable). `until` is left to the caller.
 */
function buildRule ({ freq, interval = 1, count = null, byDay = [], byMonth = [], byMonthDay = [], wkst = 'MO' }) {
  const problems = []
  const f = String(freq || '').toUpperCase()
  if (!FREQS.includes(f)) problems.push(`FREQ=${f.slice(0, 12)}`)
  const iv = toInt(interval)
  if (!isInt(iv, 1, MAX_INTERVAL)) problems.push('INTERVAL')
  const n = count === null || count === undefined || count === '' ? null : toInt(count)
  if (n !== null && !isInt(n, 1, MAX_COUNT)) problems.push('COUNT')
  const ws = String(wkst).toUpperCase()
  if (!WEEKDAYS.includes(ws)) problems.push('WKST')
  const lists = [byDay, byMonth, byMonthDay]
  if (lists.some(l => !Array.isArray(l) || l.length > 60)) return { rule: null, problems: [...problems, 'BYDAY'] }

  const months = byMonth.map(toInt)
  if (months.length && (f !== 'YEARLY' || !months.every(m => isInt(m, 1, 12)))) problems.push('BYMONTH')
  const monthDays = byMonthDay.map(toInt)
  if (monthDays.length && (f !== 'MONTHLY' || !monthDays.every(d => isInt(Math.abs(d), 1, 31)))) problems.push('BYMONTHDAY')
  const maxOrdinal = f === 'MONTHLY' || (f === 'YEARLY' && months.length) ? 5 : f === 'YEARLY' ? 53 : 0
  const days = []
  for (const raw of byDay) {
    const m = BYDAY.exec(String(raw).toUpperCase().trim())
    const ord = m?.[1] === undefined ? 0 : Number(m[1])
    if (!m || (m[1] !== undefined && (ord === 0 || Math.abs(ord) > maxOrdinal))) { problems.push('BYDAY'); break }
    days.push(`${ord || ''}${m[2]}`)
  }
  const uniq = (l) => [...new Set(l)]
  return {
    rule: problems.length
      ? null
      : { freq: f, interval: iv, count: n, until: null, byDay: uniq(days), byMonth: uniq(months).sort((a, b) => a - b), byMonthDay: uniq(monthDays), wkst: ws },
    problems: uniq(problems)
  }
}

/** The parts of an RRULE value: { fields: { FREQ: 'WEEKLY', ... }, unsupported: ['BYSETPOS', ...] } */
function splitRuleText (value) {
  const fields = {}
  const unsupported = []
  for (const part of String(value).trim().split(';')) {
    if (!part) continue
    const eq = part.indexOf('=')
    const key = (eq > 0 ? part.slice(0, eq) : part).trim().toUpperCase().slice(0, 16)
    if (!KNOWN_PARTS.has(key) || key in fields) unsupported.push(key)
    else fields[key] = part.slice(eq + 1).trim()
  }
  return { fields, unsupported }
}

/** An RRULE value as a rule (its UNTIL still raw, as `untilValue`): { rule, untilValue, unsupported } */
function parseRuleText (value) {
  const { fields, unsupported } = splitRuleText(value)
  const list = (v) => (v ? v.split(',').map(x => x.trim()) : [])
  const { rule, problems } = buildRule({
    freq: fields.FREQ,
    interval: fields.INTERVAL ?? 1,
    count: fields.COUNT ?? null,
    byDay: list(fields.BYDAY),
    byMonth: list(fields.BYMONTH),
    byMonthDay: list(fields.BYMONTHDAY),
    wkst: fields.WKST || 'MO'
  })
  const bad = [...unsupported, ...problems]
  if (fields.UNTIL !== undefined && !/^\d{8}(T\d{6}Z?)?$/.test(fields.UNTIL)) bad.push('UNTIL')
  return bad.length ? { rule: null, untilValue: null, unsupported: [...new Set(bad)] } : { rule, untilValue: fields.UNTIL ?? null, unsupported: [] }
}

/**
 * The last day a timed occurrence may start, from an UNTIL instant: the day of `untilMs` in the event's zone, or the
 * day before when that day's occurrence (at the event's wall-clock time) would start after it.
 */
function untilDayOf (untilMs, { zone, wall }) {
  const day = time.dateIn(untilMs, zone)
  return time.zonedToInstant({ ...time.parseDate(day), ...wall }, zone) <= untilMs ? day : time.addDays(day, -1)
}

/**
 * The rule the owner entered (the page's repeat choices, or a rule from a calendar file sent back unchanged), checked:
 * the rule, null for none, or an HttpError (400). With both a count and an end date it ends at whichever comes first.
 */
function ruleFromInput (input, { startDate, HttpError }) {
  if (input === null || input === undefined || input === false) return null
  if (typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'repeat must be an object such as { freq: "WEEKLY" }')
  const { rule, problems } = buildRule(input)
  if (problems.length) throw new HttpError(400, `repeat: ${problems.join(', ')} is not something this calendar repeats by`)
  if (input.until !== null && input.until !== undefined && input.until !== '') {
    if (!time.parseDate(input.until)) throw new HttpError(400, 'repeat.until must be a date (YYYY-MM-DD)')
    if (input.until < startDate) throw new HttpError(400, 'repeat.until is before the first occurrence')
    rule.until = input.until
  }
  return rule
}

// The rule compiled against its first date: the periods it walks and the dates each period holds
function compile (rule, startDate) {
  const S = dayNumber(startDate)
  const s = ymd(S)
  const I = rule.interval
  const plain = new Set()
  const ordinal = []
  for (const d of rule.byDay) {
    const m = BYDAY.exec(d)
    const wd = WEEKDAYS.indexOf(m[2])
    if (m[1] === undefined) plain.add(wd)
    else ordinal.push({ n: Number(m[1]), wd })
  }
  const byWeekday = plain.size > 0 || ordinal.length > 0
  const W0 = S - ((weekdayOf(S) - WEEKDAYS.indexOf(rule.wkst) + 7) % 7)
  const M0 = s.year * 12 + s.month - 1

  // The days of a span [first, last] that the weekday parts pick: every plain weekday, and the nth of an ordinal one
  const weekdaysIn = (first, last) => {
    const picked = new Set()
    for (let d = first; d <= last; d++) if (plain.has(weekdayOf(d))) picked.add(d)
    for (const { n, wd } of ordinal) {
      const firstOf = first + ((wd - weekdayOf(first) + 7) % 7)
      const lastOf = last - ((weekdayOf(last) - wd + 7) % 7)
      const d = n > 0 ? firstOf + (n - 1) * 7 : lastOf + (n + 1) * 7
      if (d >= first && d <= last) picked.add(d)
    }
    return picked
  }
  const monthDays = (year, month) => {
    const n = daysInMonth(year, month)
    const first = dayOf(year, month, 1)
    let days = null
    if (rule.byMonthDay.length) {
      days = new Set(rule.byMonthDay.map(v => (v > 0 ? v : n + 1 + v)).filter(v => v >= 1 && v <= n).map(v => first + v - 1))
    }
    if (byWeekday) {
      const picked = weekdaysIn(first, first + n - 1)
      days = days ? new Set([...days].filter(d => picked.has(d))) : picked
    }
    if (!days) days = new Set(s.day <= n ? [first + s.day - 1] : []) // the 31st skips shorter months
    return [...days]
  }

  const periods = {
    DAILY: {
      of: (d) => Math.floor((d - S) / I),
      start: (p) => S + p * I,
      days: (p) => { const d = S + p * I; return !plain.size || plain.has(weekdayOf(d)) ? [d] : [] }
    },
    WEEKLY: {
      of: (d) => Math.floor((d - W0) / (7 * I)),
      start: (p) => W0 + p * 7 * I,
      days: (p) => {
        const w = W0 + p * 7 * I
        const wanted = plain.size ? plain : new Set([weekdayOf(S)])
        return [0, 1, 2, 3, 4, 5, 6].map(i => w + i).filter(d => wanted.has(weekdayOf(d)))
      }
    },
    MONTHLY: {
      of: (d) => { const f = ymd(d); return Math.floor((f.year * 12 + f.month - 1 - M0) / I) },
      start: (p) => { const mi = M0 + p * I; return dayOf(Math.floor(mi / 12), (mi % 12) + 1, 1) },
      days: (p) => { const mi = M0 + p * I; return monthDays(Math.floor(mi / 12), (mi % 12) + 1) }
    },
    YEARLY: {
      of: (d) => Math.floor((ymd(d).year - s.year) / I),
      start: (p) => dayOf(s.year + p * I, 1, 1),
      days: (p) => {
        const year = s.year + p * I
        if (byWeekday && !rule.byMonth.length) return [...weekdaysIn(dayOf(year, 1, 1), dayOf(year, 12, 31))]
        return (rule.byMonth.length ? rule.byMonth : [s.month]).flatMap(m => monthDays(year, m))
      }
    }
  }[rule.freq]
  return { S, ...periods }
}

/**
 * A budget of periods for one request, shared by every event it expands: once spent, expansion stops and the request
 * says so (`out`), so no number of events and no rule can make a request expensive.
 */
const budgetOf = (periods) => ({ left: periods, out: false })

/**
 * The days (day numbers) the rule makes in [fromDay, toDay], in order: the first date always (RFC 5545: DTSTART is
 * the first occurrence), then each period's dates after it. Walks at most MAX_PERIODS periods, stops after
 * MAX_EMPTY_PERIODS empty ones in a row, and spends one of `budget`'s periods for each (stopping when it is out).
 */
function * ruleDays (c, fromDay, toDay, budget = null) {
  if (fromDay <= c.S && c.S <= toDay) yield c.S
  const begin = Math.max(fromDay, c.S)
  let empty = 0
  for (let p = Math.max(0, c.of(begin)), walked = 0; walked < MAX_PERIODS && empty < MAX_EMPTY_PERIODS; p++, walked++) {
    if (c.start(p) > toDay) return
    if (budget && --budget.left < 0) { budget.out = true; return }
    const days = c.days(p)
    empty = days.length ? 0 : empty + 1
    for (const d of days.sort((a, b) => a - b)) {
      if (d <= c.S || d < begin) continue
      if (d > toDay) return
      yield d
    }
  }
}

// A rule's compiled form and its last day (COUNT walked once from the start), kept per rule and first date. null when
// `budget` ran out while counting (nothing is kept then)
const compiledCache = new Map()
function compiled (rule, startDate, budget = null) {
  const key = `${startDate}|${JSON.stringify(rule)}`
  let hit = compiledCache.get(key)
  if (!hit) {
    const c = compile(rule, startDate)
    let lastDay = Math.min(LAST_DAY, rule.until ? dayNumber(rule.until) : LAST_DAY)
    if (rule.count !== null) {
      let n = 0
      let lastSeen = c.S
      for (const d of ruleDays(c, c.S, lastDay, budget)) {
        lastSeen = d
        if (++n >= rule.count) break
      }
      if (budget?.out) return null
      lastDay = Math.min(lastDay, lastSeen)
    }
    hit = { ...c, lastDay }
    if (compiledCache.size > 5000) compiledCache.clear()
    compiledCache.set(key, hit)
  }
  return hit
}

// When an event or occurrence starts and ends, as instants: a timed one at its start and end (or start), an all-day one
// at the start of its first day and of the day after its last, in the owner's zone
const startsAt = (item, zone) => (item.allDay
  ? time.zonedToInstant({ ...time.parseDate(item.startDate), hour: 0, minute: 0 }, zone)
  : Date.parse(item.start))
const endsAt = (item, zone) => (item.allDay
  ? time.zonedToInstant({ ...time.parseDate(time.addDays(item.endDate, 1)), hour: 0, minute: 0 }, zone)
  : Date.parse(item.end || item.start))
const overlaps = (item, { from, to, zone }) => endsAt(item, zone) > from && startsAt(item, zone) < to

// What every occurrence of an event shares: its first date, the wall-clock time of day and length of a timed one, the
// number of extra days of an all-day one
function shapeOf (event) {
  if (event.allDay) return { allDay: true, startDate: event.startDate, span: time.daysBetween(event.startDate, event.endDate) }
  const start = Date.parse(event.start)
  const p = time.partsAt(start, event.timeZone)
  return {
    allDay: false,
    zone: event.timeZone,
    startDate: time.dateString(p),
    wall: { hour: p.hour, minute: p.minute, second: p.second },
    duration: event.end ? Date.parse(event.end) - start : null
  }
}

const iso = (ms) => new Date(ms).toISOString()

// One occurrence: the series' fields (without its exceptions, changes and memory map), the occurrence's own times
// (or its changed ones), the key, and its memory if remembered
function occurrenceOf (event, shape, key) {
  const { overrides, exdates, remembered, memoryId, rememberedAt, ...series } = event
  const d = dayNumber(key)
  const times = shape.allDay
    ? { allDay: true, startDate: key, endDate: dateOf(d + shape.span), start: null, end: null }
    : (() => {
        const s = time.zonedToInstant({ ...ymd(d), ...shape.wall }, shape.zone)
        return { allDay: false, start: iso(s), end: shape.duration === null ? null : iso(s + shape.duration), startDate: null, endDate: null }
      })()
  const changed = overrides?.[key]
  const own = changed
    ? {
        allDay: changed.allDay,
        start: changed.start,
        end: changed.end,
        startDate: changed.startDate,
        endDate: changed.endDate,
        timeZone: changed.allDay ? null : changed.timeZone || event.timeZone,
        title: changed.title || event.title,
        notes: changed.notes || event.notes,
        signals: [...new Set([...(event.signals || []), ...(changed.signals || [])])].sort()
      }
    : {}
  return { ...series, ...times, ...own, occurrence: key, changed: Boolean(changed), memoryId: remembered?.[key] || null, rememberedAt: null }
}

// The first day whose occurrence can still overlap an instant: that instant's day in the zone the rule's days are in,
// less the occurrence's length and a day
const firstDayFor = (shape, at, zone) =>
  dayNumber(time.dateIn(at, shape.allDay ? zone : shape.zone)) - (shape.allDay ? shape.span + 1 : Math.ceil((shape.duration || 0) / DAY_MS) + 1)

/**
 * The occurrences of a repeating event that overlap [from, to) (instants), soonest first, with its exceptions skipped
 * and its changed occurrences in place (one moved into the window from a date outside it included):
 * { occurrences, capped }. `zone` is the owner's (all-day events); at most `limit` occurrences; `budget` is the
 * request's (capped when it ran out).
 */
function expand (event, { from, to, zone, limit = Infinity, budget = null }) {
  const shape = shapeOf(event)
  const c = compiled(event.repeat, shape.startDate, budget)
  if (!c) return { occurrences: [], capped: true }
  const skipped = new Set(event.exdates || [])
  const overrides = event.overrides || {}
  const window = { from, to, zone }
  const fromDay = firstDayFor(shape, from, zone)
  const toDay = Math.min(dayNumber(time.dateIn(to, shape.allDay ? zone : shape.zone)) + 1, c.lastDay)
  const out = []
  const seen = new Set()
  let capped = false
  const take = (occ) => {
    if (!overlaps(occ, window)) return true
    if (out.length >= limit) { capped = true; return false }
    out.push(occ)
    return true
  }
  for (const d of ruleDays(c, fromDay, toDay, budget)) {
    const key = dateOf(d)
    seen.add(key)
    if (!skipped.has(key) && !take(occurrenceOf(event, shape, key))) break
  }
  for (const key of Object.keys(overrides)) {
    if (capped) break
    if (seen.has(key) || skipped.has(key) || !isRuleDay(c, key, budget)) continue
    take(occurrenceOf(event, shape, key))
  }
  return { occurrences: out.sort((a, b) => startsAt(a, zone) - startsAt(b, zone)), capped: capped || Boolean(budget?.out) }
}

// Whether the rule makes an occurrence on `key` (a date), within its end
function isRuleDay (c, key, budget = null) {
  if (!time.parseDate(key)) return false
  const d = dayNumber(key)
  if (d > c.lastDay) return false
  for (const x of ruleDays(c, d, d, budget)) return x === d
  return false
}

/** The occurrence of a repeating event on date `key`, or null when it has none that day (or it was skipped) */
function occurrenceOn (event, key) {
  const shape = shapeOf(event)
  if (event.exdates?.includes(key) || !isRuleDay(compiled(event.repeat, shape.startDate), key)) return null
  return occurrenceOf(event, shape, key)
}

/**
 * The occurrence not over at `now` that starts soonest (a changed one included wherever it moved): { occurrence,
 * known }, occurrence null when the series has ended, known false when `budget` ran out before it was found.
 */
function nextOccurrence (event, { now, zone, budget = null }) {
  if (budget?.out) return { occurrence: null, known: false }
  const shape = shapeOf(event)
  const c = compiled(event.repeat, shape.startDate, budget)
  if (!c) return { occurrence: null, known: false }
  const skipped = new Set(event.exdates || [])
  const overrides = event.overrides || {}
  let best = null
  const consider = (occ) => {
    if (endsAt(occ, zone) > now && (!best || startsAt(occ, zone) < startsAt(best, zone))) best = occ
  }
  for (const key of Object.keys(overrides)) {
    if (!skipped.has(key) && isRuleDay(c, key, budget)) consider(occurrenceOf(event, shape, key))
  }
  // Unchanged occurrences start in date order: the first not over is the soonest of them
  for (const d of ruleDays(c, firstDayFor(shape, now, zone), c.lastDay, budget)) {
    const key = dateOf(d)
    if (skipped.has(key) || overrides[key]) continue
    const occ = occurrenceOf(event, shape, key)
    if (endsAt(occ, zone) > now) { consider(occ); break }
  }
  return budget?.out ? { occurrence: null, known: false } : { occurrence: best, known: true }
}

/**
 * The occurrences of every event (a one-off event is its own occurrence) overlapping [from, to), soonest first: the
 * soonest `limit` of them, whatever order the events are stored in. { occurrences, capped }; `budget` is the
 * request's.
 */
function occurrencesIn (events, { from, to, zone, limit, budget = null }) {
  let out = []
  let capped = false
  const bySoonest = (a, b) => startsAt(a, zone) - startsAt(b, zone)
  // Keep at most twice the limit while collecting: the soonest `limit` survive each trim
  const trim = () => {
    if (out.length <= limit) return
    out = out.sort(bySoonest).slice(0, limit)
    capped = true
  }
  for (const e of events) {
    if (!e.repeat) {
      if (overlaps(e, { from, to, zone })) out.push(e)
    } else {
      const r = expand(e, { from, to, zone, limit, budget })
      out.push(...r.occurrences)
      capped = capped || r.capped
    }
    if (out.length >= 2 * limit) trim()
  }
  trim()
  return { occurrences: out.sort(bySoonest), capped }
}

// Labels
const DAY_NAMES = { SU: 'Sun', MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat' }
const LONG_DAY_NAMES = { SU: 'Sunday', MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday' }
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth']
const ordinalWord = (n) => {
  if (n === -1) return 'last'
  if (n < 0) return `${ordinalWord(-n)}-to-last`
  if (ORDINALS[n]) return ORDINALS[n]
  const tens = n % 100
  return `${n}${tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`
}
// Monday first, whatever the ordinal
const sortDays = (days) => [...days].sort((a, b) => ((WEEKDAYS.indexOf(a.slice(-2)) + 6) % 7) - ((WEEKDAYS.indexOf(b.slice(-2)) + 6) % 7))
const dayPart = (d) => {
  const m = BYDAY.exec(d)
  return m[1] === undefined ? `every ${LONG_DAY_NAMES[m[2]]}` : `the ${ordinalWord(Number(m[1]))} ${LONG_DAY_NAMES[m[2]]}`
}
const monthDayPart = (v) => (v === -1 ? 'the last day' : v < 0 ? `the ${ordinalWord(-v)}-to-last day` : `day ${v}`)

/** "Every 2 weeks on Mon, Wed, 10 times", "Every month on the last Friday, until Mon 1 Mar 2027" */
function describe (rule, startDate) {
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[rule.freq]
  let text = rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`
  const s = time.parseDate(startDate)
  if (rule.freq === 'DAILY' && rule.byDay.length) text += ` on ${sortDays(rule.byDay).map(d => DAY_NAMES[d]).join(', ')}`
  if (rule.freq === 'WEEKLY') {
    const days = rule.byDay.length ? rule.byDay : [WEEKDAYS[weekdayOf(dayNumber(startDate))]]
    text += ` on ${sortDays(days).map(d => DAY_NAMES[d]).join(', ')}`
  }
  if (rule.freq === 'MONTHLY') {
    const parts = [...rule.byMonthDay.map(monthDayPart), ...sortDays(rule.byDay).map(dayPart)]
    text += ` on ${parts.length ? parts.join(', ') : `day ${s.day}`}`
  }
  if (rule.freq === 'YEARLY') {
    const months = rule.byMonth.length ? rule.byMonth : [s.month]
    if (rule.byDay.length) {
      const where = rule.byMonth.length ? ` in ${months.map(m => MONTH_NAMES[m - 1]).join(', ')}` : ' of the year'
      text += ` on ${sortDays(rule.byDay).map(dayPart).join(', ')}${where}`
    } else {
      text += ` on ${months.map(m => `${s.day} ${MONTH_NAMES[m - 1]}`).join(', ')}`
    }
  }
  if (rule.count) text += rule.count === 1 ? ', once' : `, ${rule.count} times`
  if (rule.until) text += `, until ${time.dayLabel(rule.until)}`
  return text
}

/** The RRULE value of a rule; `untilStamp` writes its UNTIL (a date for all-day events, a UTC time for timed ones) */
function ruleText (rule, untilStamp) {
  const parts = [`FREQ=${rule.freq}`]
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`)
  if (rule.count) parts.push(`COUNT=${rule.count}`)
  if (rule.until) parts.push(`UNTIL=${untilStamp(rule.until)}`)
  if (rule.byMonth.length) parts.push(`BYMONTH=${rule.byMonth.join(',')}`)
  if (rule.byMonthDay.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(',')}`)
  if (rule.byDay.length) parts.push(`BYDAY=${rule.byDay.join(',')}`)
  if (rule.wkst !== 'MO') parts.push(`WKST=${rule.wkst}`)
  return parts.join(';')
}

module.exports = {
  budgetOf,
  MAX_EXDATES,
  MAX_OVERRIDES,
  buildRule,
  parseRuleText,
  untilDayOf,
  ruleFromInput,
  expand,
  occurrenceOn,
  occurrencesIn,
  nextOccurrence,
  shapeOf,
  startsAt,
  endsAt,
  describe,
  ruleText
}
