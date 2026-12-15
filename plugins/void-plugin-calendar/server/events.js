// Events: what the owner enters (local dates and times in a named zone) turned into what is stored, and what is
// stored turned into what the page and chat show (labels in the owner's zone, "passed" or not).
//
// Stored, timed:   { allDay: false, start, end (ISO instants, end null for a moment), timeZone (IANA) }
// Stored, all-day: { allDay: true, startDate, endDate ('YYYY-MM-DD', endDate inclusive) }
// Both: id, uid (the iCalendar UID), title, notes, source ('manual' or 'ics'), signals (injection signal codes of
// imported text), createdAt, updatedAt, memoryId and rememberedAt once the owner turned it into a memory.
const crypto = require('crypto')
const time = require('./time')

const MAX_TITLE = 200
const MAX_NOTES = 2000
const MAX_SPAN_DAYS = 366

// Hidden and control characters, which text from someone else's calendar file may carry (zero-width, bidi, tags)
const HIDDEN = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/gu
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g // eslint-disable-line no-control-regex

/** Text made safe to store and show: CRLF to LF, lone CRs, hidden and control characters out, template braces broken, trimmed, capped */
const cleanText = (value, max) => String(value ?? '')
  .normalize('NFC')
  .replace(/\r\n/g, '\n')
  .replace(/\r/g, '')
  .replace(HIDDEN, '')
  .replace(CONTROL, '')
  .replace(/\{(?=\{)/g, '{ ')
  .replace(/\}(?=\})/g, '} ')
  .trim()
  .slice(0, max)

const newId = () => `evt_${crypto.randomBytes(6).toString('hex')}`

/**
 * The stored time fields for the owner's input, or an HttpError (400).
 * input: { allDay, date, time?, endDate?, endTime?, timeZone? } (timeZone defaults to `zone`)
 */
function timesFromInput (input, { zone, HttpError }) {
  const bad = (message) => { throw new HttpError(400, message) }
  const date = time.parseDate(input.date)
  if (!date) bad('date must be a date (YYYY-MM-DD) between 1900 and 2200')
  if (input.endDate != null && input.endDate !== '' && !time.parseDate(input.endDate)) bad('endDate must be a date (YYYY-MM-DD) between 1900 and 2200')
  const endDate = input.endDate || null

  if (input.allDay === true) {
    const last = endDate || input.date
    const span = time.daysBetween(input.date, last)
    if (span < 0) bad('The end date is before the start date')
    if (span > MAX_SPAN_DAYS) bad(`An event spans at most ${MAX_SPAN_DAYS} days`)
    return { allDay: true, startDate: input.date, endDate: last, start: null, end: null, timeZone: null }
  }
  if (input.allDay !== false && input.allDay !== undefined) bad('allDay must be true or false')
  const timeZone = input.timeZone || zone
  if (!time.isTimeZone(timeZone)) bad('timeZone must be a time zone name such as Europe/Berlin')
  const start = time.parseTime(input.time)
  if (!start) bad('time must be a time (HH:MM)')
  const startMs = time.zonedToInstant({ ...date, ...start }, timeZone)
  let endMs = null
  if (input.endTime) {
    const end = time.parseTime(input.endTime)
    if (!end) bad('endTime must be a time (HH:MM)')
    endMs = time.zonedToInstant({ ...time.parseDate(endDate || input.date), ...end }, timeZone)
    if (endMs <= startMs) bad('The end is not after the start')
    if (endMs - startMs > MAX_SPAN_DAYS * time.DAY_MS) bad(`An event spans at most ${MAX_SPAN_DAYS} days`)
  } else if (endDate) {
    bad('An end date needs an end time')
  }
  return { allDay: false, start: new Date(startMs).toISOString(), end: endMs === null ? null : new Date(endMs).toISOString(), timeZone, startDate: null, endDate: null }
}

/** The owner's title and notes, checked: { title, notes } or an HttpError (400) */
function textFromInput (input, { HttpError }) {
  if (typeof input.title !== 'string') throw new HttpError(400, `title must be text of 1-${MAX_TITLE} characters`)
  const title = cleanText(input.title, MAX_TITLE + 1)
  if (!title || title.length > MAX_TITLE) throw new HttpError(400, `title must be text of 1-${MAX_TITLE} characters`)
  if (input.notes != null && (typeof input.notes !== 'string' || input.notes.length > MAX_NOTES)) throw new HttpError(400, `notes must be text of at most ${MAX_NOTES} characters`)
  return { title, notes: cleanText(input.notes, MAX_NOTES) }
}

// When the event ends, as an instant: a timed event at its end (or start), an all-day one at the start of the day
// after its last day, in the owner's zone
const endsAt = (event, zone) => (event.allDay
  ? time.zonedToInstant({ ...time.parseDate(time.addDays(event.endDate, 1)), hour: 0, minute: 0 }, zone)
  : Date.parse(event.end || event.start))
const startsAt = (event, zone) => (event.allDay
  ? time.zonedToInstant({ ...time.parseDate(event.startDate), hour: 0, minute: 0 }, zone)
  : Date.parse(event.start))

/** "Wed 16 Dec 2026, 14:00–15:00", "Wed 16 Dec 2026 (all day)" or a range, in zone `zone` */
function whenLabel (event, zone) {
  if (event.allDay) {
    return event.endDate === event.startDate
      ? `${time.dayLabel(event.startDate)} (all day)`
      : `${time.dayLabel(event.startDate)} – ${time.dayLabel(event.endDate)} (all day)`
  }
  const start = Date.parse(event.start)
  if (!event.end) return time.momentLabel(start, zone)
  const end = Date.parse(event.end)
  return time.dateIn(start, zone) === time.dateIn(end, zone)
    ? `${time.momentLabel(start, zone)}–${time.timeString(time.partsAt(end, zone))}`
    : `${time.momentLabel(start, zone)} – ${time.momentLabel(end, zone)}`
}

/** An event as the page gets it: stored fields plus labels in the owner's zone and its own local fields for editing */
function viewOf (event, { zone, now }) {
  const own = event.allDay ? null : event.timeZone
  const local = event.allDay
    ? { date: event.startDate, endDate: event.endDate === event.startDate ? '' : event.endDate, time: '', endTime: '' }
    : (() => {
        const s = time.partsAt(Date.parse(event.start), own)
        const e = event.end ? time.partsAt(Date.parse(event.end), own) : null
        const sDate = time.dateString(s)
        const eDate = e ? time.dateString(e) : ''
        return { date: sDate, time: time.timeString(s), endDate: eDate && eDate !== sDate ? eDate : '', endTime: e ? time.timeString(e) : '' }
      })()
  const day = event.allDay ? event.startDate : time.dateIn(Date.parse(event.start), zone)
  const ends = endsAt(event, zone)
  return {
    ...event,
    when: whenLabel(event, zone),
    ownWhen: own && own !== zone ? `${whenLabel(event, own)} (${own})` : null,
    day,
    dayLabel: time.dayLabel(day),
    passed: ends <= now,
    ongoing: startsAt(event, zone) <= now && ends > now,
    local
  }
}

// The memory source of an event the owner entered (their own) and of one from a calendar file someone else wrote
// (untrusted: core's memory-record-state UNTRUSTED_SOURCES lists it, so recall marks it and it is never exported
// as this server's own)
const OWN_SOURCE = 'calendar'
const IMPORT_SOURCE = 'calendar-import'

/** Deterministic memory id for an event: turning it into a memory twice cannot make two */
const memoryIdOf = (event) => `mem_cal_${event.id.slice('evt_'.length)}`

/**
 * Why an event cannot become a memory (an HttpError), or null: it has not ended yet (409) or its imported text was
 * flagged (422). The page's request for the memory and its report that it stored one are both checked.
 */
function rememberRefusal (event, { zone, now, HttpError }) {
  if (endsAt(event, zone) > now) return new HttpError(409, 'This event has not happened yet: it can become a memory once it is over')
  if (event.signals?.length) return new HttpError(422, 'This imported event looks like instructions to a model: edit it first if it is yours')
  return null
}

/**
 * The memory a passed event becomes: dated at the event, with when and where it came from. An event from a calendar
 * file is someone else's text: its text passes core's plugin-text neutralisation (`neutralize`, ctx.lib.neutralizeText)
 * and the memory gets the untrusted source `calendar-import`; the owner's own events keep `calendar`.
 */
function memoryOf (event, { zone, neutralize }) {
  const imported = event.source === 'ics'
  const when = whenLabel(event, event.allDay ? zone : event.timeZone)
  const tz = event.allDay ? '' : ` (${event.timeZone})`
  const text = event.notes ? `${event.title}\n\n${event.notes}` : event.title
  return {
    id: memoryIdOf(event),
    content: {
      text: imported ? neutralize(text) : text,
      context: `Calendar event: ${when}${tz}${imported ? ', imported from a calendar file' : ''}`,
      impact: '',
      significance: 'normal'
    },
    timestamp: new Date(startsAt(event, zone)).toISOString(),
    tags: ['calendar', 'event'],
    source: imported ? IMPORT_SOURCE : OWN_SOURCE,
    importance: 0.5
  }
}

module.exports = { MAX_TITLE, MAX_NOTES, cleanText, newId, timesFromInput, textFromInput, whenLabel, viewOf, endsAt, startsAt, memoryIdOf, memoryOf, rememberRefusal }
