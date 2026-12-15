// iCalendar (RFC 5545) in and out, kept small and defensive.
//
// Import reads VEVENTs from a calendar file: UID, SUMMARY, DESCRIPTION, DTSTART, DTEND or DURATION, STATUS. Dates
// (VALUE=DATE) become all-day events; times in UTC ("Z") are instants; times with a TZID are read in that zone when
// the runtime knows it (aliases and a leading "/" accepted), otherwise in the owner's zone, as are floating times,
// and the summary counts them. Recurring events (RRULE) are imported as their first occurrence and counted;
// overridden occurrences (RECURRENCE-ID) and cancelled events are skipped. VTIMEZONE definitions are not read: the
// runtime's zone data is. Anything malformed is skipped with a reason, never fatal; the input is bounded (size,
// lines, nesting, events) before any of it is read.
//
// Export writes every event with its UID: timed events in UTC (with X-VOID-TIMEZONE naming the zone it was entered
// in, which an import here reads back), all-day events as dates. Lines are folded at 75 octets, CRLF.
const time = require('./time')

const MAX_BYTES = 1024 * 1024
const MAX_LINES = 100_000
const MAX_DEPTH = 8
const MAX_EVENTS = 1000
const PRODID = '-//void-server//calendar plugin//EN'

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
  const result = { events: [], skipped, recurring: 0, zonesAssumed: 0, truncated: false }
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
      if (kind === 'VEVENT' && stack.length === 2 && stack[0] === 'VCALENDAR') event = { props: {} }
      continue
    }
    if (prop.name === 'END') {
      const kind = prop.value.trim().toUpperCase()
      if (stack.at(-1) !== kind) throw new HttpError(422, `The calendar file closes ${kind.slice(0, 20)} where ${String(stack.at(-1)).slice(0, 20)} is open`)
      stack.pop()
      if (kind === 'VEVENT' && event) {
        if (result.events.length >= MAX_EVENTS) result.truncated = true
        else finish(event)
        event = null
      }
      continue
    }
    // Properties of the event itself, not of a component inside it (VALARM)
    if (event && stack.length === 2 && !(prop.name in event.props)) event.props[prop.name] = prop
  }
  if (stack.length) throw new HttpError(422, 'The calendar file ends inside a component')
  return result

  function finish ({ props, bad }) {
    if (bad) return skip('malformed')
    if (props.STATUS && props.STATUS.value.trim().toUpperCase() === 'CANCELLED') return skip('cancelled')
    if (props['RECURRENCE-ID']) return skip('recurrence-override')
    const start = readTime(props.DTSTART, zone)
    if (!start) return skip(props.DTSTART ? 'bad-date' : 'no-start')
    const uid = props.UID ? props.UID.value.trim().slice(0, 255) : null
    const title = props.SUMMARY ? unescapeText(props.SUMMARY.value) : ''
    const notes = props.DESCRIPTION ? unescapeText(props.DESCRIPTION.value) : ''
    if (props.RRULE) result.recurring++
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
      return result.events.push({ uid, title, notes, allDay: true, startDate: start.date, endDate, start: null, end: null, timeZone: null })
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
    return result.events.push({
      uid,
      title,
      notes,
      allDay: false,
      start: new Date(start.ms).toISOString(),
      end: endMs === null ? null : new Date(endMs).toISOString(),
      timeZone: own || start.zone || zone,
      startDate: null,
      endDate: null
    })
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

const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const dateStamp = (date) => date.replace(/-/g, '')

/** A calendar file with every event */
function toIcs (events) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH']
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${escapeText(e.uid)}`, `DTSTAMP:${utcStamp(Date.parse(e.updatedAt || e.createdAt))}`)
    if (e.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${dateStamp(e.startDate)}`, `DTEND;VALUE=DATE:${dateStamp(time.addDays(e.endDate, 1))}`)
    } else {
      lines.push(`DTSTART:${utcStamp(Date.parse(e.start))}`)
      if (e.end) lines.push(`DTEND:${utcStamp(Date.parse(e.end))}`)
      lines.push(`X-VOID-TIMEZONE:${e.timeZone}`)
    }
    lines.push(`SUMMARY:${escapeText(e.title)}`)
    if (e.notes) lines.push(`DESCRIPTION:${escapeText(e.notes)}`)
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}

module.exports = { parseIcs, toIcs, fold }
