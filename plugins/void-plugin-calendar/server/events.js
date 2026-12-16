// Events: what the owner enters (local dates and times in a named zone) turned into what is stored, and what is
// stored turned into what the page and chat show (labels in the owner's zone, "passed" or not).
//
// Stored, timed:   { allDay: false, start, end (ISO instants, end null for a moment), timeZone (IANA) }
// Stored, all-day: { allDay: true, startDate, endDate ('YYYY-MM-DD', endDate inclusive) }
// Both: id, uid (the iCalendar UID), title, notes, source ('manual' or 'ics'), signals (injection signal codes of
// imported text), createdAt, updatedAt, memoryId and rememberedAt once the owner turned it into a memory.
// A repeating event (its times are those of its first occurrence) also has repeat (the rule, see recurrence.js),
// exdates (skipped occurrence dates), overrides ({ date: changed occurrence }) and remembered ({ date: memory id }).
const crypto = require('crypto')
const time = require('./time')
const recurrence = require('./recurrence')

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
 * How text from someone else's calendar is made safe (an imported file or a subscription): `clean` is core's
 * plugin-text neutralisation (`lib.neutralizeText`) then cleanText; `signalsOf` the injection signal codes of a title
 * and notes (`lib.detectInjection`)
 */
const fileText = ({ neutralizeText, detectInjection }) => ({
  clean: (text, max) => cleanText(neutralizeText(text), max),
  signalsOf: (title, notes) => [...new Set(detectInjection(`${title}\n${notes}`).signals.map(s => s.code))].sort()
})

/**
 * An event parsed from someone else's calendar file as stored: its text cleaned and checked (`text`, from fileText),
 * a changed occurrence's on its own, with `id`, `source` ('ics' or 'subscription') and `extra` fields
 */
function eventFromFile (raw, { id, source, at, text, extra = {} }) {
  const { clean, signalsOf } = text
  const title = clean(raw.title, MAX_TITLE) || 'Untitled event'
  const notes = clean(raw.notes, MAX_NOTES)
  const series = raw.repeat
    ? {
        exdates: raw.exdates,
        overrides: Object.fromEntries(Object.entries(raw.overrides).map(([date, o]) => {
          const t = clean(o.title, MAX_TITLE)
          const n = clean(o.notes, MAX_NOTES)
          return [date, { allDay: o.allDay, start: o.start, end: o.end, timeZone: o.timeZone, startDate: o.startDate, endDate: o.endDate, title: t, notes: n, signals: signalsOf(t, n) }]
        })),
        remembered: {}
      }
    : {}
  return {
    id,
    uid: raw.uid || `${id}@void-server`,
    title,
    notes,
    allDay: raw.allDay,
    start: raw.start,
    end: raw.end,
    timeZone: raw.timeZone,
    startDate: raw.startDate,
    endDate: raw.endDate,
    repeat: raw.repeat,
    ...series,
    source,
    ...extra,
    signals: signalsOf(title, notes),
    createdAt: at,
    updatedAt: at,
    memoryId: null,
    rememberedAt: null
  }
}

/** Whether an event's text, or a changed occurrence's, showed injection signals */
const isFlagged = (event) => event.signals.length > 0 || Object.values(event.overrides || {}).some(o => o.signals.length > 0)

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

const { startsAt, endsAt } = recurrence

/**
 * The repeat rule the owner chose for an event with these times: the rule, null for none, or an HttpError (400).
 * Checked against the first occurrence's date (in the event's own zone for a timed event).
 */
function repeatFromInput (input, times, { HttpError }) {
  const startDate = times.allDay ? times.startDate : time.dateIn(Date.parse(times.start), times.timeZone)
  return recurrence.ruleFromInput(input.repeat, { startDate, HttpError })
}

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

// An event's own local dates and times, for editing (a repeating event's are its first occurrence's)
function localOf (event) {
  if (event.allDay) return { date: event.startDate, endDate: event.endDate === event.startDate ? '' : event.endDate, time: '', endTime: '' }
  const s = time.partsAt(Date.parse(event.start), event.timeZone)
  const e = event.end ? time.partsAt(Date.parse(event.end), event.timeZone) : null
  const sDate = time.dateString(s)
  const eDate = e ? time.dateString(e) : ''
  return { date: sDate, time: time.timeString(s), endDate: eDate && eDate !== sDate ? eDate : '', endTime: e ? time.timeString(e) : '' }
}

/** "Every week on Mon", or null for an event that does not repeat */
const repeatLabel = (event) => (event.repeat ? recurrence.describe(event.repeat, recurrence.shapeOf(event).startDate) : null)

/**
 * An event or an occurrence as the page gets it: stored fields plus labels in the owner's zone, and the local fields
 * of its series (`series`, the event itself for a one-off) for editing
 */
function viewOf (item, { zone, now, series = item }) {
  const own = item.allDay ? null : item.timeZone
  const day = item.allDay ? item.startDate : time.dateIn(Date.parse(item.start), zone)
  const ends = endsAt(item, zone)
  const { overrides, exdates, remembered, ...fields } = item
  return {
    ...fields,
    repeat: series.repeat || null,
    repeatLabel: repeatLabel(series),
    when: whenLabel(item, zone),
    ownWhen: own && own !== zone ? `${whenLabel(item, own)} (${own})` : null,
    day,
    dayLabel: time.dayLabel(day),
    passed: ends <= now,
    ongoing: startsAt(item, zone) <= now && ends > now,
    local: localOf(series)
  }
}

/**
 * A repeating event as the page's list of them gets it: its first occurrence's labels, how it repeats, its next
 * occurrence (null once it has ended; nextKnown false when the request's `budget` ran out first), and how many of its
 * occurrences were skipped, changed and remembered
 */
function seriesViewOf (event, { zone, now, budget = null }) {
  const { occurrence: next, known } = recurrence.nextOccurrence(event, { now, zone, budget })
  return {
    ...viewOf(event, { zone, now }),
    passed: known && !next,
    ongoing: false,
    next: next ? { occurrence: next.occurrence, when: whenLabel(next, zone), changed: next.changed } : null,
    nextKnown: known,
    skipped: event.exdates?.length || 0,
    changes: Object.keys(event.overrides || {}).length,
    rememberedCount: Object.keys(event.remembered || {}).length
  }
}

// The memory source of an event the owner entered (their own) and of one from a calendar file someone else wrote,
// imported or subscribed to (untrusted: core's memory-record-state UNTRUSTED_SOURCES lists it, so recall marks it
// and it is never exported as this server's own)
const OWN_SOURCE = 'calendar'
const IMPORT_SOURCE = 'calendar-import'

/**
 * Deterministic memory id for an event, or for one occurrence of a repeating event (its date appended): turning it
 * into a memory twice cannot make two
 */
const memoryIdOf = (event, occurrence = null) => `mem_cal_${event.id.slice('evt_'.length)}${occurrence ? `_${occurrence.replace(/-/g, '')}` : ''}`

/**
 * Why an event cannot become a memory (an HttpError), or null: it has not ended yet (409) or its imported text was
 * flagged (422). The page's request for the memory and its report that it stored one are both checked.
 */
function rememberRefusal (event, { zone, now, HttpError }) {
  if (endsAt(event, zone) > now) return new HttpError(409, 'This event has not happened yet: it can become a memory once it is over')
  if (event.signals?.length) {
    return new HttpError(422, event.source === 'subscription'
      ? 'This event from a subscribed calendar looks like instructions to a model: it is not remembered'
      : 'This imported event looks like instructions to a model: edit it first if it is yours')
  }
  return null
}

/**
 * The memory a passed event becomes: dated at the event, with when and where it came from. An event from a calendar
 * file (imported, or from a subscription) is someone else's text: its text passes core's plugin-text neutralisation
 * (`neutralize`, ctx.lib.neutralizeText) and the memory gets the untrusted source `calendar-import`; the owner's own
 * events keep `calendar`.
 */
function memoryOf (event, { zone, neutralize, series = event }) {
  const from = { ics: ', imported from a calendar file', subscription: ', from a subscribed calendar' }[event.source] || ''
  const imported = Boolean(from)
  const when = whenLabel(event, event.allDay ? zone : event.timeZone)
  const tz = event.allDay ? '' : ` (${event.timeZone})`
  const text = event.notes ? `${event.title}\n\n${event.notes}` : event.title
  const repeats = series.repeat ? `, one occurrence of a repeating event (${repeatLabel(series).replace(/^E/, 'e')})` : ''
  return {
    id: memoryIdOf(event, event.occurrence || null),
    content: {
      text: imported ? neutralize(text) : text,
      context: `Calendar event: ${when}${tz}${repeats}${from}`,
      impact: '',
      significance: 'normal'
    },
    timestamp: new Date(startsAt(event, zone)).toISOString(),
    tags: ['calendar', 'event'],
    source: imported ? IMPORT_SOURCE : OWN_SOURCE,
    importance: 0.5
  }
}

module.exports = { MAX_TITLE, MAX_NOTES, cleanText, newId, fileText, eventFromFile, isFlagged, timesFromInput, textFromInput, repeatFromInput, whenLabel, viewOf, seriesViewOf, endsAt, startsAt, memoryIdOf, memoryOf, rememberRefusal }
