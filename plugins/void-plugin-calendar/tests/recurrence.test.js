// Repeating events: the rule subset, expansion inside a window (wall-clock time kept across daylight-saving changes,
// the 31st skipping shorter months), exceptions and changed occurrences, bounds, labels and the RRULE text.
const test = require('node:test')
const assert = require('node:assert/strict')
const r = require('../server/recurrence')
const { HttpError } = require('../../../server/lib/http-error')

const rule = (fields) => {
  const built = r.buildRule(fields)
  assert.deepEqual(built.problems, [])
  return { ...built.rule, until: fields.until || null }
}
const timed = (start, timeZone, repeat, extra = {}) => ({ id: 'evt_000000000001', title: 'T', notes: '', allDay: false, start, end: extra.end || null, timeZone, repeat, signals: [], ...extra })
const allDay = (startDate, endDate, repeat, extra = {}) => ({ id: 'evt_000000000002', title: 'A', notes: '', allDay: true, startDate, endDate, start: null, end: null, timeZone: null, repeat, signals: [], ...extra })
const window = (from, to, zone = 'UTC', limit) => ({ from: Date.parse(from), to: Date.parse(to), zone, limit })
const starts = (res) => res.occurrences.map(o => o.start || o.startDate)
const keys = (res) => res.occurrences.map(o => o.occurrence)

test('a weekly event keeps its wall-clock time across both daylight-saving changes', () => {
  // Mondays 09:00 in Berlin: 08:00 UTC in winter, 07:00 UTC in summer (clocks go forward 29 Mar, back 25 Oct 2026)
  const standup = timed('2026-03-16T08:00:00.000Z', 'Europe/Berlin', rule({ freq: 'WEEKLY' }), { end: '2026-03-16T08:15:00.000Z' })
  const spring = r.expand(standup, window('2026-03-16T00:00:00Z', '2026-04-07T00:00:00Z'))
  assert.deepEqual(starts(spring), ['2026-03-16T08:00:00.000Z', '2026-03-23T08:00:00.000Z', '2026-03-30T07:00:00.000Z', '2026-04-06T07:00:00.000Z'])
  assert.deepEqual(spring.occurrences.map(o => Date.parse(o.end) - Date.parse(o.start)), [900_000, 900_000, 900_000, 900_000], 'each lasts as long as the first')
  assert.deepEqual(keys(spring), ['2026-03-16', '2026-03-23', '2026-03-30', '2026-04-06'])
  const autumn = r.expand(standup, window('2026-10-19T00:00:00Z', '2026-11-03T00:00:00Z'))
  assert.deepEqual(starts(autumn), ['2026-10-19T07:00:00.000Z', '2026-10-26T08:00:00.000Z', '2026-11-02T08:00:00.000Z'])

  // The same in New York, whose changes fall on other dates (8 Mar and 1 Nov 2026)
  const ny = timed('2026-03-02T14:00:00.000Z', 'America/New_York', rule({ freq: 'WEEKLY' }))
  assert.deepEqual(starts(r.expand(ny, window('2026-03-01T00:00:00Z', '2026-03-10T00:00:00Z'))), ['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z'])
  assert.deepEqual(starts(r.expand(ny, window('2026-10-26T00:00:00Z', '2026-11-03T00:00:00Z'))), ['2026-10-26T13:00:00.000Z', '2026-11-02T14:00:00.000Z'])
})

test('an occurrence in a daylight-saving gap moves forward by the gap; in an overlap it is the first', () => {
  const night = timed('2026-03-06T10:30:00.000Z', 'America/Los_Angeles', rule({ freq: 'DAILY' })) // 02:30 PST
  assert.deepEqual(starts(r.expand(night, window('2026-03-07T00:00:00Z', '2026-03-10T00:00:00Z'))), [
    '2026-03-07T10:30:00.000Z', '2026-03-08T10:30:00.000Z' /* 03:30 PDT: 02:30 does not exist */, '2026-03-09T09:30:00.000Z'
  ])
  const late = timed('2026-10-30T08:30:00.000Z', 'America/Los_Angeles', rule({ freq: 'DAILY' })) // 01:30 PDT
  assert.deepEqual(starts(r.expand(late, window('2026-10-31T00:00:00Z', '2026-11-02T12:00:00Z'))), ['2026-10-31T08:30:00.000Z', '2026-11-01T08:30:00.000Z', '2026-11-02T09:30:00.000Z'])
})

test('a monthly rule on the 31st skips the months without one', () => {
  const rent = allDay('2026-01-31', '2026-01-31', rule({ freq: 'MONTHLY' }))
  assert.deepEqual(starts(r.expand(rent, window('2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'))), ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31', '2026-08-31', '2026-10-31', '2026-12-31'])
  const evening = timed('2026-01-31T18:00:00.000Z', 'Europe/London', rule({ freq: 'MONTHLY', count: 4 }))
  assert.deepEqual(starts(r.expand(evening, window('2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'))), ['2026-01-31T18:00:00.000Z', '2026-03-31T17:00:00.000Z', '2026-05-31T17:00:00.000Z', '2026-07-31T17:00:00.000Z'], 'COUNT counts occurrences, not months')
  const leap = allDay('2024-02-29', '2024-02-29', rule({ freq: 'YEARLY' }))
  assert.deepEqual(starts(r.expand(leap, window('2024-01-01T00:00:00Z', '2033-01-01T00:00:00Z'))), ['2024-02-29', '2028-02-29', '2032-02-29'])
})

test('BYDAY: weekdays, the nth and the last weekday of a month, the nth of a month in a year', () => {
  const w = window('2026-12-01T00:00:00Z', '2027-03-01T00:00:00Z')
  const weekdays = allDay('2026-12-14', '2026-12-14', rule({ freq: 'DAILY', byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }))
  assert.deepEqual(starts(r.expand(weekdays, window('2026-12-14T00:00:00Z', '2026-12-22T00:00:00Z'))), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'])
  const third = allDay('2026-12-16', '2026-12-16', rule({ freq: 'MONTHLY', byDay: ['3WE'] }))
  assert.deepEqual(starts(r.expand(third, w)), ['2026-12-16', '2027-01-20', '2027-02-17'])
  const last = allDay('2026-12-25', '2026-12-25', rule({ freq: 'MONTHLY', byDay: ['-1FR'] }))
  assert.deepEqual(starts(r.expand(last, w)), ['2026-12-25', '2027-01-29', '2027-02-26'])
  const thanksgiving = allDay('2026-11-26', '2026-11-26', rule({ freq: 'YEARLY', byMonth: [11], byDay: ['4TH'] }))
  assert.deepEqual(starts(r.expand(thanksgiving, window('2026-01-01T00:00:00Z', '2029-01-01T00:00:00Z'))), ['2026-11-26', '2027-11-25', '2028-11-23'])
  const payday = allDay('2026-12-15', '2026-12-15', rule({ freq: 'MONTHLY', byMonthDay: [15, -1] }))
  assert.deepEqual(starts(r.expand(payday, window('2026-12-01T00:00:00Z', '2027-03-01T00:00:00Z'))), ['2026-12-15', '2026-12-31', '2027-01-15', '2027-01-31', '2027-02-15', '2027-02-28'])
})

test('INTERVAL, WKST, COUNT and UNTIL; the first date always counts, even off the rule', () => {
  // Every other week on Tue and Thu, starting on a Wednesday: the Wednesday is the first of 5
  const rule1 = rule({ freq: 'WEEKLY', interval: 2, byDay: ['TU', 'TH'], count: 5 })
  const e = allDay('2026-12-02', '2026-12-02', rule1)
  assert.deepEqual(starts(r.expand(e, window('2026-11-01T00:00:00Z', '2027-03-01T00:00:00Z'))), ['2026-12-02', '2026-12-03', '2026-12-15', '2026-12-17', '2026-12-29'])
  // The week starting on Sunday changes which weeks are "every other"
  const su = allDay('2026-12-06', '2026-12-06', rule({ freq: 'WEEKLY', interval: 2, byDay: ['SU', 'MO'], wkst: 'SU' }))
  assert.deepEqual(starts(r.expand(su, window('2026-12-01T00:00:00Z', '2026-12-25T00:00:00Z'))), ['2026-12-06', '2026-12-07', '2026-12-20', '2026-12-21'])
  const mo = allDay('2026-12-06', '2026-12-06', rule({ freq: 'WEEKLY', interval: 2, byDay: ['SU', 'MO'] }))
  assert.deepEqual(starts(r.expand(mo, window('2026-12-01T00:00:00Z', '2026-12-25T00:00:00Z'))), ['2026-12-06', '2026-12-14', '2026-12-20'])
  // UNTIL is the last day an occurrence may start, inclusive
  const until = allDay('2026-12-01', '2026-12-02', rule({ freq: 'DAILY', interval: 3, until: '2026-12-10' }))
  assert.deepEqual(starts(r.expand(until, window('2026-11-01T00:00:00Z', '2027-01-01T00:00:00Z'))), ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10'])
  assert.equal(r.expand(until, window('2026-11-01T00:00:00Z', '2027-01-01T00:00:00Z')).occurrences.at(-1).endDate, '2026-12-11', 'a two-day event stays two days')
})

test('an UNTIL instant becomes the last day an occurrence starts on, at the event\'s time of day', () => {
  const wall = { hour: 9, minute: 0, second: 0 }
  assert.equal(r.untilDayOf(Date.parse('2027-03-01T08:00:00Z'), { zone: 'Europe/Berlin', wall }), '2027-03-01')
  assert.equal(r.untilDayOf(Date.parse('2027-03-01T07:59:59Z'), { zone: 'Europe/Berlin', wall }), '2027-02-28')
  assert.equal(r.untilDayOf(Date.parse('2027-03-01T22:59:59Z'), { zone: 'Europe/Berlin', wall }), '2027-03-01')
})

test('skipped dates are left out; a changed occurrence keeps its key and may move into or out of the window', () => {
  const series = timed('2026-12-07T09:00:00.000Z', 'UTC', rule({ freq: 'WEEKLY' }), {
    end: '2026-12-07T10:00:00.000Z',
    exdates: ['2026-12-14'],
    overrides: {
      '2026-12-21': { allDay: false, start: '2026-12-22T15:00:00.000Z', end: '2026-12-22T16:00:00.000Z', timeZone: 'UTC', title: 'Moved', notes: '', signals: ['x'] },
      '2027-01-04': { allDay: false, start: '2026-12-30T09:00:00.000Z', end: '2026-12-30T10:00:00.000Z', timeZone: 'UTC', title: '', notes: '', signals: [] },
      '2026-12-23': { allDay: false, start: '2026-12-29T09:00:00.000Z', end: null, timeZone: 'UTC', title: 'Not a date of the rule', notes: '', signals: [] }
    },
    remembered: { '2026-12-07': 'mem_cal_000000000001_20261207' }
  })
  const res = r.expand(series, window('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'))
  assert.deepEqual(res.occurrences.map(o => [o.occurrence, o.start, o.title, o.changed]), [
    ['2026-12-07', '2026-12-07T09:00:00.000Z', 'T', false],
    ['2026-12-21', '2026-12-22T15:00:00.000Z', 'Moved', true],
    ['2026-12-28', '2026-12-28T09:00:00.000Z', 'T', false],
    ['2027-01-04', '2026-12-30T09:00:00.000Z', 'T', true]
  ])
  assert.deepEqual(res.occurrences[1].signals, ['x'], 'a changed occurrence carries its own signals')
  assert.equal(res.occurrences[0].memoryId, 'mem_cal_000000000001_20261207')
  assert.equal(res.occurrences[0].overrides, undefined, 'an occurrence does not carry the series\' maps')
  assert.equal(r.occurrenceOn(series, '2026-12-14'), null, 'skipped')
  assert.equal(r.occurrenceOn(series, '2026-12-15'), null, 'not a date of the rule')
  assert.equal(r.occurrenceOn(series, '2026-12-28').start, '2026-12-28T09:00:00.000Z')
  assert.equal(r.occurrenceOn(series, 'nonsense'), null)
})

test('expansion is bounded: an old daily rule is cheap to read today, and a query stops at its cap', () => {
  const old = timed('1901-01-01T12:00:00.000Z', 'UTC', rule({ freq: 'DAILY' }))
  const started = Date.now()
  const res = r.expand(old, window('2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z'))
  assert.equal(res.occurrences.length, 7)
  assert.ok(Date.now() - started < 500)
  const capped = r.expand(old, window('2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'UTC', 10))
  assert.equal(capped.occurrences.length, 10)
  assert.equal(capped.capped, true)
  const all = r.occurrencesIn([old, timed('2026-12-02T00:00:00.000Z', 'UTC', null)], { ...window('2026-12-01T00:00:00Z', '2026-12-04T00:00:00Z'), limit: 3 })
  assert.equal(all.occurrences.length, 3)
  assert.equal(all.capped, true)
  // A count rule far in the past has ended; the next occurrence of a live one is found
  assert.deepEqual(r.nextOccurrence(timed('2000-01-01T12:00:00.000Z', 'UTC', rule({ freq: 'YEARLY', count: 3 })), { now: Date.parse('2026-12-16T00:00:00Z'), zone: 'UTC' }), { occurrence: null, known: true })
  assert.equal(r.nextOccurrence(old, { now: Date.parse('2026-12-16T13:00:00Z'), zone: 'UTC' }).occurrence.start, '2026-12-17T12:00:00.000Z')
  // Every 1000 years: nothing in range, found quickly
  assert.equal(r.nextOccurrence(timed('2026-01-01T12:00:00.000Z', 'UTC', rule({ freq: 'YEARLY', interval: 1000 })), { now: Date.parse('2026-12-16T00:00:00Z'), zone: 'UTC' }).occurrence, null)
})

test('a rule that never matches stops after 120 empty periods; a request\'s budget bounds the work across events', () => {
  const never = (i) => allDay('2026-01-01', '2026-01-01', rule({ freq: 'MONTHLY', byMonthDay: [1, 2, 3, 4, 5, 6, 7], byDay: ['2MO', '3TU', '4SU'], count: i % 2 ? 5000 : null }), { id: `evt_${String(i).padStart(12, '0')}` })
  const events = Array.from({ length: 1000 }, (_, i) => never(i))
  const started = Date.now()
  const now = Date.parse('2026-12-16T00:00:00Z')
  const nexts = events.map(e => r.nextOccurrence(e, { now, zone: 'UTC' }))
  assert.ok(nexts.every(n => n.known && n.occurrence === null), 'ended')
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
  // A small budget runs out part way: what it could not work out is said to be unknown, never "ended"
  const budget = r.budgetOf(500)
  const some = events.map(e => r.nextOccurrence({ ...e, repeat: { ...e.repeat, interval: 2 } }, { now, zone: 'UTC', budget }))
  assert.equal(budget.out, true)
  assert.equal(some.at(-1).known, false)
  const res = r.occurrencesIn([timed('2026-12-01T09:00:00.000Z', 'UTC', rule({ freq: 'DAILY' }))], { ...window('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'), limit: 100, budget: r.budgetOf(5) })
  assert.equal(res.capped, true)
  assert.ok(res.occurrences.length <= 5)
})

test('capping keeps the soonest occurrences whatever order events are stored in; the next one is the soonest to start', () => {
  const daily = Array.from({ length: 20 }, (_, i) => timed('2026-12-10T20:00:00.000Z', 'UTC', rule({ freq: 'DAILY' }), { id: `evt_${String(i).padStart(12, '0')}` }))
  const dentist = timed('2026-12-17T09:00:00.000Z', 'UTC', null, { title: 'Dentist' })
  const res = r.occurrencesIn([...daily, dentist], { ...window('2026-12-16T12:00:00Z', '2026-12-23T12:00:00Z'), limit: 30 })
  assert.equal(res.capped, true)
  assert.equal(res.occurrences.length, 30)
  assert.ok(res.occurrences.some(o => o.title === 'Dentist'), 'the soonest are kept')
  assert.ok(res.occurrences.every(o => Date.parse(o.start) <= Date.parse('2026-12-17T20:00:00Z')))

  // Weekly on Mondays, 28 Dec skipped, the 21 Dec occurrence moved to Wed 20 Jan: after 22 Dec the next is 4 Jan, not 20 Jan
  const moved = timed('2026-12-07T09:00:00.000Z', 'UTC', rule({ freq: 'WEEKLY' }), {
    overrides: { '2026-12-21': { allDay: false, start: '2027-01-20T09:00:00.000Z', end: null, timeZone: 'UTC', title: '', notes: '', signals: [] } },
    exdates: ['2026-12-28']
  })
  assert.equal(r.nextOccurrence(moved, { now: Date.parse('2026-12-22T00:00:00Z'), zone: 'UTC' }).occurrence.start, '2027-01-04T09:00:00.000Z', 'the moved one (20 Jan) is not the soonest')
  assert.equal(r.nextOccurrence(moved, { now: Date.parse('2027-01-12T00:00:00Z'), zone: 'UTC' }).occurrence.start, '2027-01-18T09:00:00.000Z')
  assert.equal(r.nextOccurrence(moved, { now: Date.parse('2027-01-19T00:00:00Z'), zone: 'UTC' }).occurrence.start, '2027-01-20T09:00:00.000Z', 'then the moved one')
})

test('rule text: the subset is read, anything else is named', () => {
  assert.deepEqual(r.parseRuleText('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,+2WE;UNTIL=20270301T080000Z'), {
    rule: null, untilValue: null, unsupported: ['BYDAY']
  }, 'an ordinal in a weekly rule is not valid')
  const ok = r.parseRuleText('freq=monthly;byday=+2we;until=20270301T080000Z')
  assert.deepEqual(ok.rule.byDay, ['2WE'])
  assert.equal(ok.untilValue, '20270301T080000Z')
  assert.deepEqual(r.parseRuleText('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1').unsupported, ['BYSETPOS'])
  assert.deepEqual(r.parseRuleText('FREQ=HOURLY').unsupported, ['FREQ=HOURLY'])
  assert.deepEqual(r.parseRuleText('FREQ=DAILY;COUNT=999999').unsupported, ['COUNT'])
  assert.deepEqual(r.parseRuleText('FREQ=DAILY;FREQ=WEEKLY').unsupported, ['FREQ'])
  assert.deepEqual(r.parseRuleText('FREQ=DAILY;BYMONTH=1').unsupported, ['BYMONTH'])
  assert.deepEqual(r.parseRuleText('FREQ=DAILY;UNTIL=tomorrow').unsupported, ['UNTIL'])
  assert.equal(r.ruleText({ ...ok.rule, until: '2027-03-01' }, () => '20270301T080000Z'), 'FREQ=MONTHLY;UNTIL=20270301T080000Z;BYDAY=2WE')
  assert.equal(r.ruleText(rule({ freq: 'YEARLY', interval: 2, count: 3, byMonth: [11], byDay: ['4TH'], wkst: 'SU' }), null), 'FREQ=YEARLY;INTERVAL=2;COUNT=3;BYMONTH=11;BYDAY=4TH;WKST=SU')
})

test('the owner\'s repeat choices are checked', () => {
  const opts = { startDate: '2026-12-16', HttpError }
  assert.equal(r.ruleFromInput(null, opts), null)
  assert.deepEqual(r.ruleFromInput({ freq: 'weekly', byDay: ['mo', 'we'], until: '2027-01-31' }, opts), { freq: 'WEEKLY', interval: 1, count: null, until: '2027-01-31', byDay: ['MO', 'WE'], byMonth: [], byMonthDay: [], wkst: 'MO' })
  for (const [bad, message] of [
    [{ freq: 'HOURLY' }, /FREQ/],
    [{ freq: 'DAILY', interval: 0 }, /INTERVAL/],
    [{ freq: 'DAILY', count: 5001 }, /COUNT/],
    [{ freq: 'WEEKLY', byDay: ['1MO'] }, /BYDAY/],
    [{ freq: 'DAILY', until: '2026-12-01' }, /before/],
    [{ freq: 'DAILY', until: 'soon' }, /until/],
    ['DAILY', /object/]
  ]) assert.throws(() => r.ruleFromInput(bad, opts), (err) => err.status === 400 && message.test(err.message), JSON.stringify(bad))
})

test('labels say how an event repeats', () => {
  const label = (fields, start = '2026-12-16') => r.describe(rule(fields), start)
  assert.equal(label({ freq: 'DAILY' }), 'Every day')
  assert.equal(label({ freq: 'DAILY', byDay: ['FR', 'MO'] }), 'Every day on Mon, Fri')
  assert.equal(label({ freq: 'WEEKLY', interval: 2 }), 'Every 2 weeks on Wed')
  assert.equal(label({ freq: 'WEEKLY', byDay: ['SU', 'MO'], count: 10 }), 'Every week on Mon, Sun, 10 times')
  assert.equal(label({ freq: 'MONTHLY' }), 'Every month on day 16')
  assert.equal(label({ freq: 'MONTHLY', byDay: ['3WE'], until: '2027-03-01' }), 'Every month on the third Wednesday, until Mon 1 Mar 2027')
  assert.equal(label({ freq: 'MONTHLY', byDay: ['-1FR'] }), 'Every month on the last Friday')
  assert.equal(label({ freq: 'MONTHLY', byMonthDay: [-1] }), 'Every month on the last day')
  assert.equal(label({ freq: 'YEARLY' }), 'Every year on 16 Dec')
  assert.equal(label({ freq: 'YEARLY', byMonth: [11], byDay: ['4TH'] }), 'Every year on the fourth Thursday in Nov')
  assert.equal(label({ freq: 'YEARLY', byDay: ['20MO'], count: 1 }), 'Every year on the 20th Monday of the year, once')
})
