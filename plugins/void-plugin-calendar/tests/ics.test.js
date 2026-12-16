// iCalendar import is defensive (folding, escapes, zones, dates, durations, malformed and hostile input) and export
// round-trips through it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseIcs, toIcs, fold } = require('../server/ics')
const { HttpError } = require('../../../server/lib/http-error')

const opts = { zone: 'America/New_York', HttpError }
const cal = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n')
const vevent = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT']

test('reads timed events in their zone, UTC and floating times, and unfolds and unescapes text', () => {
  const r = parseIcs(cal(
    ...vevent('UID:a@x', 'SUMMARY:Team\\, sync\; weekly', 'DTSTART;TZID="/Europe/Berlin":20261216T140000', 'DTEND;TZID=Europe/Berlin:20261216T150000', 'DESCRIPTION:first\\nsecond li', ' ne'),
    ...vevent('UID:b@x', 'SUMMARY:Call', 'DTSTART:20261216T180000Z', 'DURATION:PT45M'),
    ...vevent('UID:c@x', 'SUMMARY:Floating', 'DTSTART:20261217T090000')
  ), opts)
  assert.equal(r.events.length, 3)
  const [a, b, c] = r.events
  assert.deepEqual([a.title, a.notes, a.start, a.end, a.timeZone], ['Team, sync; weekly', 'first\nsecond line', '2026-12-16T13:00:00.000Z', '2026-12-16T14:00:00.000Z', 'Europe/Berlin'])
  assert.deepEqual([b.start, b.end], ['2026-12-16T18:00:00.000Z', '2026-12-16T18:45:00.000Z'])
  assert.deepEqual([c.start, c.timeZone], ['2026-12-17T14:00:00.000Z', 'America/New_York'], 'a floating time is read in the owner\'s zone')
  assert.equal(r.zonesAssumed, 1)
})

test('dates are all-day events with an inclusive last day; an unknown zone is read in the owner\'s and counted', () => {
  const r = parseIcs(cal(
    ...vevent('UID:h', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261227'),
    ...vevent('UID:d', 'SUMMARY:One day', 'DTSTART;VALUE=DATE:20261231'),
    ...vevent('UID:w', 'SUMMARY:Windows', 'DTSTART;TZID=W. Europe Standard Time:20261218T090000')
  ), opts)
  assert.deepEqual(r.events.map(e => [e.allDay, e.startDate, e.endDate]).slice(0, 2), [[true, '2026-12-24', '2026-12-26'], [true, '2026-12-31', '2026-12-31']])
  assert.equal(r.events[2].timeZone, 'America/New_York')
  assert.equal(r.zonesAssumed, 1)
})

test('skips cancelled events, changed occurrences without their series, events without a readable start', () => {
  const r = parseIcs(cal(
    ...vevent('UID:1', 'STATUS:CANCELLED', 'DTSTART:20261201T100000Z'),
    ...vevent('UID:2', 'RECURRENCE-ID:20261208T100000Z', 'DTSTART:20261208T110000Z'),
    ...vevent('UID:3', 'SUMMARY:No start'),
    ...vevent('UID:4', 'DTSTART:20261332T100000Z'),
    ...vevent('UID:5', 'SUMMARY:Weekly', 'DTSTART:20261201T100000Z', 'RRULE:FREQ=WEEKLY', 'BEGIN:VALARM', 'SUMMARY:not the title', 'END:VALARM'),
    ...vevent('UID:6', 'this line has no colon', 'DTSTART:20261201T100000Z')
  ), opts)
  assert.deepEqual(r.skipped, { cancelled: 1, 'recurrence-override': 1, 'no-start': 1, 'bad-date': 1, malformed: 1 })
  assert.equal(r.repeating, 1)
  assert.equal(r.events.length, 1)
  assert.equal(r.events[0].title, 'Weekly', 'an alarm\'s properties are not the event\'s')
})

test('a repeating event keeps its rule, skipped dates and changed occurrences', () => {
  const r = parseIcs(cal(
    ...vevent('UID:standup@x', 'SUMMARY:Standup', 'DTSTART;TZID=Europe/Berlin:20261207T090000', 'DTEND;TZID=Europe/Berlin:20261207T091500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270301T080000Z', 'EXDATE;TZID=Europe/Berlin:20261209T090000,20261214T090000', 'EXDATE:20261216T080000Z'),
    // Changed: moved to the afternoon, with its own title; cancelled; a range (not read); for a series not in the file
    ...vevent('UID:standup@x', 'RECURRENCE-ID;TZID=Europe/Berlin:20261221T090000', 'SUMMARY:Standup (late)', 'DTSTART;TZID=Europe/Berlin:20261221T150000', 'DURATION:PT30M'),
    ...vevent('UID:standup@x', 'RECURRENCE-ID:20261223T080000Z', 'STATUS:CANCELLED'),
    ...vevent('UID:standup@x', 'RECURRENCE-ID;RANGE=THISANDFUTURE:20261228T080000Z', 'DTSTART:20261228T100000Z'),
    ...vevent('UID:other@x', 'RECURRENCE-ID:20261228T080000Z', 'DTSTART:20261228T100000Z'),
    ...vevent('UID:bday@x', 'SUMMARY:Birthday', 'DTSTART;VALUE=DATE:20260131', 'RRULE:FREQ=YEARLY;UNTIL=20300131', 'EXDATE;VALUE=DATE:20280131')
  ), opts)
  assert.equal(r.events.length, 2)
  assert.equal(r.repeating, 2)
  assert.deepEqual(r.skipped, { 'recurrence-override': 2 })
  const [standup, bday] = r.events
  assert.deepEqual(standup.repeat, { freq: 'WEEKLY', interval: 1, count: null, until: '2027-03-01', byDay: ['MO', 'WE'], byMonth: [], byMonthDay: [], wkst: 'MO' })
  assert.deepEqual(standup.exdates, ['2026-12-09', '2026-12-14', '2026-12-16', '2026-12-23'])
  assert.deepEqual(standup.overrides, {
    '2026-12-21': { title: 'Standup (late)', notes: '', allDay: false, start: '2026-12-21T14:00:00.000Z', end: '2026-12-21T14:30:00.000Z', timeZone: 'Europe/Berlin', startDate: null, endDate: null }
  })
  assert.deepEqual([bday.repeat.freq, bday.repeat.until, bday.exdates], ['YEARLY', '2030-01-31', ['2028-01-31']])
})

test('a rule outside the subset imports the event as its first occurrence, and names what was not read', () => {
  const r = parseIcs(cal(
    ...vevent('UID:a', 'DTSTART:20261201T100000Z', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'),
    ...vevent('UID:b', 'DTSTART:20261201T100000Z', 'RRULE:FREQ=HOURLY'),
    ...vevent('UID:c', 'DTSTART:20261201T100000Z', 'RRULE:FREQ=DAILY', 'RDATE:20261225T100000Z'),
    ...vevent('UID:d', 'DTSTART:20261201T100000Z', 'RRULE:FREQ=DAILY', 'RRULE:FREQ=WEEKLY'),
    ...vevent('UID:e', 'DTSTART:20261201T100000Z', 'RRULE:FREQ=DAILY;UNTIL=20261399'),
    ...vevent('UID:e', 'RECURRENCE-ID:20261202T100000Z', 'DTSTART:20261202T110000Z')
  ), opts)
  assert.equal(r.events.length, 5)
  assert.ok(r.events.every(e => e.repeat === null))
  assert.equal(r.firstOnly, 5)
  assert.equal(r.repeating, 0)
  assert.deepEqual(r.unsupported, ['BYSETPOS', 'FREQ=HOURLY', 'RDATE', 'RRULE', 'UNTIL'])
  assert.deepEqual(r.skipped, { 'recurrence-override': 1 }, 'a changed occurrence of a series kept as its first occurrence is skipped, as before')
})

test('a timed rule\'s UNTIL is the last day an occurrence starts on, at its time of day', () => {
  const [a, b] = parseIcs(cal(
    ...vevent('UID:a', 'DTSTART;TZID=Europe/Berlin:20261201T090000', 'RRULE:FREQ=DAILY;UNTIL=20261210T075959Z'),
    ...vevent('UID:b', 'DTSTART;TZID=Europe/Berlin:20261201T090000', 'RRULE:FREQ=DAILY;UNTIL=20261210')
  ), opts).events
  assert.equal(a.repeat.until, '2026-12-09')
  assert.equal(b.repeat.until, '2026-12-10')
})

test('export writes a repeating timed event in its own zone, with its zone\'s definition, and reads back the same', () => {
  const rule = { freq: 'WEEKLY', interval: 2, count: null, until: '2027-06-28', byDay: ['MO'], byMonth: [], byMonthDay: [], wkst: 'MO' }
  const series = {
    uid: 's@void-server', title: 'Review', notes: '', allDay: false, start: '2026-12-07T08:00:00.000Z', end: '2026-12-07T09:00:00.000Z', timeZone: 'Europe/Berlin',
    repeat: rule, exdates: ['2027-01-04'], createdAt: '2026-12-01T00:00:00.000Z',
    overrides: { '2027-04-12': { allDay: false, start: '2027-04-13T12:00:00.000Z', end: '2027-04-13T13:00:00.000Z', timeZone: 'Europe/Berlin', title: 'Review (moved)', notes: 'room 2' } }
  }
  const yearly = { uid: 'y@void-server', title: 'Anniversary', notes: '', allDay: true, startDate: '2026-12-16', endDate: '2026-12-16', repeat: { ...rule, freq: 'YEARLY', interval: 1, until: null, count: 10, byDay: [] }, exdates: ['2027-12-16'], overrides: {}, createdAt: '2026-12-01T00:00:00.000Z' }
  const text = toIcs([series, yearly], { now: Date.parse('2026-12-16T00:00:00Z') })
  assert.match(text, /BEGIN:VTIMEZONE\r\nTZID:Europe\/Berlin\r\n/)
  assert.match(text, /BEGIN:DAYLIGHT\r\nDTSTART:20260329T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nTZOFFSETFROM:\+0100\r\nTZOFFSETTO:\+0200\r\n/)
  assert.match(text, /DTSTART;TZID=Europe\/Berlin:20261207T090000\r\nDTEND;TZID=Europe\/Berlin:20261207T100000\r\n/)
  assert.match(text, /RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20270628T070000Z;BYDAY=MO\r\n/, 'UNTIL in UTC: 09:00 in Berlin summer time')
  assert.match(text, /EXDATE;TZID=Europe\/Berlin:20270104T090000\r\n/)
  assert.match(text, /RECURRENCE-ID;TZID=Europe\/Berlin:20270412T090000\r\nDTSTART:20270413T120000Z/)
  assert.match(text, /DTSTART;VALUE=DATE:20261216\r\nDTEND;VALUE=DATE:20261217\r\nRRULE:FREQ=YEARLY;COUNT=10\r\nEXDATE;VALUE=DATE:20271216\r\n/)
  assert.equal(text.match(/BEGIN:VTIMEZONE/g).length, 1)
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line)

  const back = parseIcs(text, opts)
  assert.equal(back.repeating, 2)
  const [s, y] = back.events
  assert.deepEqual([s.start, s.end, s.timeZone, s.repeat, s.exdates], [series.start, series.end, series.timeZone, rule, series.exdates])
  assert.deepEqual(s.overrides, { '2027-04-12': { ...series.overrides['2027-04-12'], startDate: null, endDate: null } })
  assert.deepEqual([y.repeat, y.exdates], [yearly.repeat, yearly.exdates])
})

test('refuses what is not a calendar, too large, or broken, with an HttpError', () => {
  assert.throws(() => parseIcs('hello', opts), (err) => err instanceof HttpError && err.status === 422)
  assert.throws(() => parseIcs('BEGIN:VCALENDAR\r\n' + 'X:' + 'a'.repeat(1024 * 1024), opts), (err) => err.status === 413)
  assert.throws(() => parseIcs(cal('BEGIN:VEVENT', 'DTSTART:20261201T100000Z'), opts), (err) => err.status === 422)
  assert.throws(() => parseIcs(cal(...Array(10).fill('BEGIN:X')), opts), (err) => err.status === 422 && /nests/.test(err.message))
  assert.throws(() => parseIcs(cal('BEGIN:VEVENT', 'END:VTODO'), opts), (err) => err.status === 422)
})

test('a large hostile file is read in linear time', () => {
  const many = Array.from({ length: 1500 }, (_, i) => vevent(`UID:${i}`, `DTSTART:20261201T${String(i % 24).padStart(2, '0')}0000Z`, 'SUMMARY:' + '"'.repeat(200))).flat()
  const started = Date.now()
  const r = parseIcs(cal(...many), opts)
  assert.equal(r.events.length, 1000)
  assert.equal(r.truncated, true)
  assert.ok(Date.now() - started < 3000)
})

test('export writes UTC times with the event\'s zone, dates with an exclusive end, escapes and folds, and reads back', () => {
  const events = [
    { uid: 'a@void-server', title: 'Café, sync; ☕ ' + 'long '.repeat(30), notes: 'line 1\nline 2', allDay: false, start: '2026-12-16T13:00:00.000Z', end: '2026-12-16T14:00:00.000Z', timeZone: 'Europe/Berlin', createdAt: '2026-12-15T10:00:00.000Z', updatedAt: '2026-12-15T11:00:00.000Z' },
    { uid: 'b@void-server', title: 'Holiday', notes: '', allDay: true, startDate: '2026-12-24', endDate: '2026-12-26', createdAt: '2026-12-15T10:00:00.000Z' }
  ]
  const text = toIcs(events)
  assert.match(text, /^BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-\/\/void-server\/\/calendar plugin\/\/EN\r\n/)
  assert.match(text, /DTSTART:20261216T130000Z\r\nDTEND:20261216T140000Z\r\nX-VOID-TIMEZONE:Europe\/Berlin/)
  assert.match(text, /DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227/)
  assert.match(text, /DTSTAMP:20261215T110000Z/)
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line)
  const back = parseIcs(text, opts).events
  assert.deepEqual(back.map(e => [e.uid, e.title, e.notes, e.start, e.end, e.timeZone, e.startDate, e.endDate]), events.map(e => [e.uid, e.title, e.notes, e.start || null, e.end || null, e.timeZone || null, e.startDate || null, e.endDate || null]))
})

test('export escapes semicolons, commas and backslashes, and every line break a lone CR included', () => {
  const event = { uid: 'cr@void-server', title: 'a;b,c' + String.fromCharCode(92) + 'd', notes: 'one\rEND:VEVENT\r\ntwo\nthree', allDay: true, startDate: '2026-12-01', endDate: '2026-12-01', createdAt: '2026-12-01T00:00:00.000Z' }
  const text = toIcs([event])
  const B = String.fromCharCode(92)
  assert.ok(text.includes(`SUMMARY:a${B};b${B},c${B}${B}d\r\n`), text)
  assert.ok(text.includes(`DESCRIPTION:one${B}nEND:VEVENT${B}ntwo${B}nthree\r\n`), text)
  const [back] = parseIcs(text, opts).events
  assert.equal(back.title, event.title)
  assert.equal(back.notes, 'one\nEND:VEVENT\ntwo\nthree')
})

test('folding never splits a character', () => {
  const folded = fold('SUMMARY:' + '☕'.repeat(40))
  for (const part of folded.split('\r\n ')) assert.doesNotMatch(Buffer.from(part).toString(), /�/)
  assert.equal(folded.replace(/\r\n /g, ''), 'SUMMARY:' + '☕'.repeat(40))
})
