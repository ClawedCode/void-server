// iCalendar (RFC 5545) in and out, kept small and defensive.
//
// Import reads VEVENTs from a calendar file: UID, SUMMARY, DESCRIPTION, DTSTART, DTEND or DURATION, STATUS, RRULE,
// EXDATE and RECURRENCE-ID. Dates (VALUE=DATE) become all-day events; times in UTC ("Z") are instants; times with a
// TZID are read in that zone when the runtime knows it (aliases and a leading "/" accepted), otherwise in the owner's
// zone, as are floating times, and the summary counts them. A repeating event keeps its rule when the rule is in the
// subset recurrence.js reads, with its skipped dates (EXDATE) and its changed occurrences (a VEVENT with the same UID
// and a RECURRENCE-ID; a cancelled one becomes a skipped date); a rule outside the subset imports the event as its
// first occurrence, and the summary says so and names the parts it did not read. A changed occurrence without its
// series in the file, and cancelled events, are skipped. VTIMEZONE definitions are not read: the runtime's zone data
// is. Anything malformed is skipped with a reason, never fatal; the input is bounded (size, lines, nesting, events)
// before any of it is read.
//
// Export writes every event with its UID: timed events in UTC (with X-VOID-TIMEZONE naming the zone it was entered
// in, which an import here reads back), all-day events as dates. A repeating timed event is written in its own zone
// (TZID, with a VTIMEZONE built from the runtime's zone data) so another calendar keeps its wall-clock time across
// daylight-saving changes; its rule, skipped dates and changed occurrences go with it. Lines are folded at 75 octets,
// CRLF.
const time = require('./time')
const recurrence = require('./recurrence')
const { vtimezone } = require('./vtimezone')

const { utcStamp, pad } = time

const MAX_BYTES = 1024 * 1024
const MAX_LINES = 100_000
const MAX_DEPTH = 8
const MAX_EVENTS = 1000
const PRODID = '-//void-server//calendar plugin//EN'
const ZONE_YEARS_BACK = 2

const DATE_VALUE = /^(\d{4})(\d{2})(\d{2})$/
const DATE_TIME_VALUE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/
const DURATION_VALUE = /^\+?P(?:(\d{1,4})W)?(?:(\d{1,4})D)?(?:T(?:(\d{1,4})H)?(?:(\d{1,5})M)?(?:(\d{1,6})S)?)?$/

/** Unfolded content lines: a line starting with a space or tab continues the one before */
function unfold (text) {
  const lines = []
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && lines.length) lines[lines.length - 1] += raw.slice(1)
    else if (raw) lines.push(raw)
    if (lines.length > MAX_LINES) return null
  }
  return lines
}

/** { name, params: { NAME: value }, value } of a content line, or null. Quoted parameter values may hold ; and : */
function parseLine (line) {
  let i = 0
  let quoted = false
  const parts = []
  let current = ''
  for (; i < line.length; i++) {
    const c = line[i]
    if (c === '"') quoted = !quoted
    else if (!quoted && (c === ';' || c === ':')) {
      parts.push(current)
      current = ''
      if (c === ':') break
      continue
    }
    current += c
  }
  if (i >= line.length) return null // no value separator
  const [name, ...rawParams] = parts
  if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) return null
  const params = {}
  for (const p of rawParams) {
    const eq = p.indexOf('=')
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"(.*)"$/, '$1')
  }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) }
}

/** TEXT value unescaped: \n \N \, \; \\ */
const unescapeText = (value) => value.replace(/\\([nN,;\\])/g, (m, c) => (c === 'n' || c === 'N' ? '\n' : c))
// TEXT escaped (RFC 5545 3.3.11): backslash, semicolon and comma get a backslash; every line break, a lone CR
// included, is \n (a raw CR would end the content line on import)
const escapeText = (value) => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n')

/**
 * A DTSTART/DTEND value: { date } for a DATE, { ms } for a time it can place, plus `assumed: true` when the zone was
 * unknown or absent and `zone` was used. null when malformed.
 */
function readTime (prop, zone) {
  if (!prop) return null
  const value = prop.value.trim()
  const asDate = DATE_VALUE.exec(value)
  if (asDate || prop.params.VALUE === 'DATE') {
    if (!asDate) return null
    const date = `${asDate[1]}-${asDate[2]}-${asDate[3]}`
    return time.parseDate(date) ? { date } : null
  }
  const m = DATE_TIME_VALUE.exec(value)
  if (!m) return null
  const date = `${m[1]}-${m[2]}-${m[3]}`
  const fields = { ...time.parseDate(date), hour: Number(m[4]), minute: Number(m[5]), second: Number(m[6]) }
  if (!fields.year || fields.hour > 23 || fields.minute > 59 || fields.second > 60) return null
  if (m[7] === 'Z') return { ms: Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, Math.min(fields.second, 59)) }
  const known = prop.params.TZID ? time.canonicalZone(prop.params.TZID) : null
  return { ms: time.zonedToInstant({ ...fields, second: Math.min(fields.second, 59) }, known || zone), assumed: !known, zone: known || zone }
}

const durationMs = (value) => {
  const m = DURATION_VALUE.exec(String(value).trim())
  if (!m || m.slice(1).every(x => x === undefined)) return null
  const [w, d, h, min, s] = m.slice(1).map(x => Number(x || 0))
  return ((((w * 7 + d) * 24 + h) * 60 + min) * 60 + s) * 1000
}

/**
 * Events in a calendar file. Resolves { events, skipped: { reason: count }, recurring, zonesAssumed, truncated }.
 * Each event: { uid, title, notes, allDay, start, end, timeZone, startDate, endDate } with raw (uncleaned) text.
 * @param {string} text
 * @param {{ zone: string, HttpError: Function }} options zone: the owner's, for floating times and zones the runtime
 *   does not know. Throws an HttpError (413 too large, 422 not a calendar file or broken nesting).
 */
function parseIcs (text, { zone, HttpError }) {
  const skipped = {}
  const skip = (reason) => { skipped[reason] = (skipped[reason] || 0) + 1 }
  const result = { events: [], skipped, repeating: 0, firstOnly: 0, unsupported: [], zonesAssumed: 0, truncated: false }
  const unsupported = new Set()
  const overrides = []
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw new HttpError(413, `A calendar file is at most ${MAX_BYTES / 1024 / 1024} MiB`)
  const lines = unfold(text.replace(/^\uFEFF/, ''))
  if (!lines) throw new HttpError(413, `A calendar file is at most ${MAX_LINES} lines`)
  if (!lines.length || !/^BEGIN:VCALENDAR$/i.test(lines[0].trim())) throw new HttpError(422, 'Not an iCalendar file (it does not start with BEGIN:VCALENDAR)')

  const stack = []
  let event = null
  for (const line of lines) {
    const prop = parseLine(line)
    if (!prop) { if (event) event.bad = true; continue }
    if (prop.name === 'BEGIN') {
      const kind = prop.value.trim().toUpperCase()
      stack.push(kind)
      if (stack.length > MAX_DEPTH) throw new HttpError(422, 'The calendar file nests components too deeply')
      if (kind === 'VEVENT' && stack.length === 2 && stack[0] === 'VCALENDAR') event = { props: {}, exdates: [], extraRules: new Set() }
      continue
    }
    if (prop.name === 'END') {
      const kind = prop.value.trim().toUpperCase()
      if (stack.at(-1) !== kind) throw new HttpError(422, `The calendar file closes ${kind.slice(0, 20)} where ${String(stack.at(-1)).slice(0, 20)} is open`)
      stack.pop()
      if (kind === 'VEVENT' && event) {
        if (result.events.length + overrides.length >= MAX_EVENTS) result.truncated = true
        else finish(event)
        event = null
      }
      continue
    }
    // Properties of the event itself, not of a component inside it (VALARM); EXDATE may come more than once, and
    // a second RRULE (or an RDATE or EXRULE) is outside what this calendar repeats by
    if (!event || stack.length !== 2) continue
    if (prop.name === 'RDATE' || prop.name === 'EXRULE' || (prop.name === 'RRULE' && event.props.RRULE)) event.extraRules.add(prop.name)
    if (prop.name === 'EXDATE') {
      if (event.exdates.length < recurrence.MAX_EXDATES) event.exdates.push(prop)
    } else if (!(prop.name in event.props)) {
      event.props[prop.name] = prop
    }
  }
  if (stack.length) throw new HttpError(422, 'The calendar file ends inside a component')
  attachOverrides()
  return result

  // The times of a VEVENT: { allDay, start, end, startDate, endDate, timeZone } or null with the reason skipped
  function timesOf (props) {
    const start = readTime(props.DTSTART, zone)
    if (!start) { skip(props.DTSTART ? 'bad-date' : 'no-start'); return null }
    if (start.date) {
      // DTEND of a date is exclusive; DURATION in days
      let endDate = start.date
      const end = readTime(props.DTEND, zone)
      if (end?.date && end.date > start.date) endDate = time.addDays(end.date, -1)
      else if (!props.DTEND && props.DURATION) {
        const ms = durationMs(props.DURATION.value)
        if (ms && ms >= time.DAY_MS) endDate = time.addDays(start.date, Math.ceil(ms / time.DAY_MS) - 1)
      }
      if (time.daysBetween(start.date, endDate) > 366) endDate = time.addDays(start.date, 366)
      return { allDay: true, startDate: start.date, endDate, start: null, end: null, timeZone: null }
    }
    const own = props['X-VOID-TIMEZONE'] ? time.canonicalZone(props['X-VOID-TIMEZONE'].value.trim()) : null
    if (start.assumed && !own) result.zonesAssumed++
    let endMs = null
    const end = readTime(props.DTEND, zone)
    if (end?.ms) endMs = end.ms
    else if (!props.DTEND && props.DURATION) {
      const ms = durationMs(props.DURATION.value)
      if (ms) endMs = start.ms + ms
    }
    if (endMs !== null && (endMs <= start.ms || endMs - start.ms > 366 * time.DAY_MS)) endMs = null
    return { allDay: false, start: new Date(start.ms).toISOString(), end: endMs === null ? null : new Date(endMs).toISOString(), timeZone: own || start.zone || zone, startDate: null, endDate: null }
  }

  function finish ({ props, bad, exdates, extraRules }) {
    if (bad) return skip('malformed')
    const uid = props.UID ? props.UID.value.trim().slice(0, 255) : null
    const cancelled = props.STATUS && props.STATUS.value.trim().toUpperCase() === 'CANCELLED'
    const title = props.SUMMARY ? unescapeText(props.SUMMARY.value) : ''
    const notes = props.DESCRIPTION ? unescapeText(props.DESCRIPTION.value) : ''
    if (props['RECURRENCE-ID']) {
      // A changed (or cancelled) occurrence of a series: attached to it once the whole file is read
      if (!uid || props['RECURRENCE-ID'].params.RANGE) return skip('recurrence-override')
      const times = cancelled ? {} : timesOf(props)
      if (!times) return
      return overrides.push({ uid, recurrenceId: props['RECURRENCE-ID'], cancelled, title, notes, ...times })
    }
    if (cancelled) return skip('cancelled')
    const times = timesOf(props)
    if (!times) return
    const event = { uid, title, notes, ...times, repeat: null, exdates: [], overrides: {} }
    if (props.RRULE) {
      const parsed = recurrence.parseRuleText(props.RRULE.value)
      const until = parsed.untilValue ? untilDay(parsed.untilValue, event) : null
      const parts = [...parsed.unsupported, ...extraRules, ...(until === undefined ? ['UNTIL'] : [])]
      if (parts.length) {
        result.firstOnly++
        for (const part of parts) unsupported.add(part)
      } else {
        event.repeat = { ...parsed.rule, until }
        event.exdates = [...new Set(exdates.flatMap(p => occurrenceKeys(p, event)))].sort()
        result.repeating++
      }
    }
    return result.events.push(event)
  }

  // The occurrence dates a property names (EXDATE, RECURRENCE-ID: a comma-separated list of dates or times), each the
  // day the series' occurrence starts on (in the series' own zone for a timed one)
  function occurrenceKeys (prop, series) {
    return prop.value.split(',').slice(0, recurrence.MAX_EXDATES).flatMap(value => {
      const t = readTime({ value, params: prop.params }, series.allDay ? zone : series.timeZone)
      if (!t) return []
      if (t.date) return [t.date]
      return [time.dateIn(t.ms, series.allDay ? zone : series.timeZone)]
    })
  }

  // A rule's UNTIL as the last day an occurrence starts on (undefined when it is not a real date)
  function untilDay (value, series) {
    const t = readTime({ value, params: {} }, series.allDay ? zone : series.timeZone)
    if (!t) return undefined
    if (t.date) return t.date
    if (series.allDay) return time.dateIn(t.ms, zone)
    return recurrence.untilDayOf(t.ms, { zone: series.timeZone, wall: recurrence.shapeOf(series).wall })
  }

  function attachOverrides () {
    const byUid = new Map(result.events.filter(e => e.uid && e.repeat).map(e => [e.uid, e]))
    for (const o of overrides) {
      const series = byUid.get(o.uid)
      const [key] = series ? occurrenceKeys(o.recurrenceId, series) : []
      if (!key) { skip('recurrence-override'); continue }
      if (o.cancelled) {
        if (!series.exdates.includes(key)) series.exdates = [...series.exdates, key].sort()
        continue
      }
      if (Object.keys(series.overrides).length >= recurrence.MAX_OVERRIDES) { skip('recurrence-override'); continue }
      const { uid, recurrenceId, cancelled, ...changed } = o
      series.overrides[key] = changed
    }
    result.unsupported = [...unsupported].sort().slice(0, 10)
  }
}

/** A content line folded at 75 octets (continuations start with a space), never inside a character */
function fold (line) {
  const out = []
  let current = ''
  let bytes = 0
  for (const ch of line) {
    const size = Buffer.byteLength(ch)
    if (bytes + size > (out.length ? 74 : 75)) {
      out.push(current)
      current = ''
      bytes = 0
    }
    current += ch
    bytes += size
  }
  out.push(current)
  return out.join('\r\n ')
}

const dateStamp = (date) => date.replace(/-/g, '')

// A wall-clock time on a day: 'YYYY-MM-DD' and { hour, minute, second } as 20261216T090000
const wallStamp = (date, wall) => `${dateStamp(date)}T${pad(wall.hour)}${pad(wall.minute)}${pad(wall.second)}`

// The times of an event or a changed occurrence: timed in UTC with the zone it was entered in, all-day as dates
const timeLines = (e) => (e.allDay
  ? [`DTSTART;VALUE=DATE:${dateStamp(e.startDate)}`, `DTEND;VALUE=DATE:${dateStamp(time.addDays(e.endDate, 1))}`]
  : [`DTSTART:${utcStamp(Date.parse(e.start))}`, ...(e.end ? [`DTEND:${utcStamp(Date.parse(e.end))}`] : []), `X-VOID-TIMEZONE:${e.timeZone}`])

// A repeating event: a timed one in its own zone (so its wall-clock time holds across daylight-saving changes), its
// rule, and its skipped dates
function seriesLines (e) {
  const shape = recurrence.shapeOf(e)
  if (e.allDay) {
    return [
      ...timeLines(e),
      `RRULE:${recurrence.ruleText(e.repeat, dateStamp)}`,
      ...(e.exdates?.length ? [`EXDATE;VALUE=DATE:${e.exdates.map(dateStamp).join(',')}`] : [])
    ]
  }
  const tz = `TZID=${e.timeZone}`
  const local = (ms) => { const p = time.partsAt(ms, e.timeZone); return wallStamp(time.dateString(p), p) }
  return [
    `DTSTART;${tz}:${local(Date.parse(e.start))}`,
    ...(e.end ? [`DTEND;${tz}:${local(Date.parse(e.end))}`] : []),
    `RRULE:${recurrence.ruleText(e.repeat, (day) => utcStamp(time.zonedToInstant({ ...time.parseDate(day), ...shape.wall }, e.timeZone)))}`,
    ...(e.exdates?.length ? [`EXDATE;${tz}:${e.exdates.map(day => wallStamp(day, shape.wall)).join(',')}`] : [])
  ]
}

// A changed occurrence: the series' UID, the occurrence it replaces (RECURRENCE-ID), its own times and text
function overrideLines (e, key, o, stamp) {
  const wall = e.allDay ? null : recurrence.shapeOf(e).wall
  return [
    'BEGIN:VEVENT',
    `UID:${escapeText(e.uid)}`,
    stamp,
    e.allDay ? `RECURRENCE-ID;VALUE=DATE:${dateStamp(key)}` : `RECURRENCE-ID;TZID=${e.timeZone}:${wallStamp(key, wall)}`,
    ...timeLines({ ...o, timeZone: o.timeZone || e.timeZone }),
    `SUMMARY:${escapeText(o.title || e.title)}`,
    ...(o.notes || e.notes ? [`DESCRIPTION:${escapeText(o.notes || e.notes)}`] : []),
    'END:VEVENT'
  ]
}

/** A calendar file with every event (`now` sets which years the time zone definitions cover) */
function toIcs (events, { now = Date.now() } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH']
  // One VTIMEZONE for each zone a repeating timed event is written in: from its earliest start, but no further back
  // than ZONE_YEARS_BACK (older occurrences are read with the earliest definition), to next year
  const thisYear = new Date(now).getUTCFullYear()
  const zones = new Map()
  for (const e of events.filter(x => x.repeat && !x.allDay)) {
    const year = Math.max(time.partsAt(Date.parse(e.start), e.timeZone).year, thisYear - ZONE_YEARS_BACK)
    zones.set(e.timeZone, Math.min(zones.get(e.timeZone) ?? year, year))
  }
  for (const [zone, firstYear] of zones) lines.push(...vtimezone(zone, { firstYear, lastYear: Math.max(thisYear, firstYear) + 1 }))
  for (const e of events) {
    const stamp = `DTSTAMP:${utcStamp(Date.parse(e.updatedAt || e.createdAt))}`
    lines.push('BEGIN:VEVENT', `UID:${escapeText(e.uid)}`, stamp, ...(e.repeat ? seriesLines(e) : timeLines(e)), `SUMMARY:${escapeText(e.title)}`)
    if (e.notes) lines.push(`DESCRIPTION:${escapeText(e.notes)}`)
    lines.push('END:VEVENT')
    if (e.repeat) for (const [key, o] of Object.entries(e.overrides || {})) lines.push(...overrideLines(e, key, o, stamp))
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}

module.exports = { parseIcs, toIcs, fold }
