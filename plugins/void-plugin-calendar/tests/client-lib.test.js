// client/lib/calendar.js: how the Calendar page splits and groups events, summarises an import and fills its form.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/calendar.js')
const ev = (id, day, passed) => ({ id, day, passed })

test('splits upcoming from past (newest first) and groups by day in order', async () => {
  const { splitEvents, groupByDay } = await load()
  const { upcoming, past } = splitEvents([ev('a', '2026-12-10', true), ev('b', '2026-12-12', true), ev('c', '2026-12-16', false), ev('d', '2026-12-16', false), ev('e', '2026-12-18', false)])
  assert.deepEqual(past.map(e => e.id), ['b', 'a'])
  assert.deepEqual(groupByDay(upcoming).map(([day, list]) => [day, list.map(e => e.id)]), [['2026-12-16', ['c', 'd']], ['2026-12-18', ['e']]])
})

test('summarises an import in words', async () => {
  const { importSummary } = await load()
  assert.equal(importSummary({ imported: 1, duplicates: 0, skipped: {} }), 'Imported 1 event')
  assert.equal(
    importSummary({ imported: 3, duplicates: 2, repeating: 2, firstOnly: 1, unsupported: ['BYSETPOS'], zonesAssumed: 2, zone: 'Europe/Berlin', flagged: 1, skipped: { cancelled: 1, odd: 2 }, truncated: true }),
    'Imported 3 events · 2 already here · 2 repeating · 1 repeating event: first occurrence only (BYSETPOS not read) · 2 times without a known zone read in Europe/Berlin · 1 flagged · 1 skipped (cancelled) · 2 skipped (odd) · stopped at the event limit'
  )
})

test('fills the form for a new or an existing event and sends only the fields that apply', async () => {
  const { formFields, formBody } = await load()
  const fresh = formFields(null, 'Europe/Berlin')
  assert.equal(fresh.timeZone, 'Europe/Berlin')
  assert.equal(fresh.allDay, false)
  const existing = formFields({ title: 'Call', notes: '', allDay: false, timeZone: 'America/New_York', local: { date: '2026-12-16', time: '09:00', endDate: '', endTime: '09:30' } }, 'Europe/Berlin')
  assert.deepEqual(formBody(existing), { title: 'Call', notes: '', allDay: false, date: '2026-12-16', time: '09:00', endDate: null, endTime: '09:30', timeZone: 'America/New_York', repeat: null })
  assert.deepEqual(formBody({ ...existing, allDay: true, endDate: '2026-12-17' }), { title: 'Call', notes: '', allDay: true, date: '2026-12-16', endDate: '2026-12-17', repeat: null })
  assert.equal(formBody({ ...existing, endDate: '2026-12-17', endTime: '' }).endDate, null, 'an end date without an end time is dropped')
})

const stored = (fields) => ({ freq: 'WEEKLY', interval: 1, count: null, until: null, byDay: [], byMonth: [], byMonthDay: [], wkst: 'MO', ...fields })

test('repeat choices: the monthly options a date offers, and the rule each choice makes', async () => {
  const { monthlyChoices, repeatBody, formFields } = await load()
  assert.deepEqual(monthlyChoices('2026-12-30').map(c => c.label), ['On day 30', 'On the fifth Wednesday', 'On the last Wednesday'])
  assert.deepEqual(monthlyChoices('2026-12-16').map(c => c.value), ['day', 'nth'])
  const f = { ...formFields(null, 'UTC'), date: '2026-12-30' }
  assert.equal(repeatBody(f), null)
  assert.deepEqual(repeatBody({ ...f, repeat: 'WEEKLY' }), { freq: 'WEEKLY', interval: 1, byDay: ['WE'] }, 'the first date\'s weekday by default')
  assert.deepEqual(repeatBody({ ...f, repeat: 'WEEKLY', weekdays: ['MO', 'FR'], interval: '2', ends: 'count', count: '6' }), { freq: 'WEEKLY', interval: 2, byDay: ['MO', 'FR'], count: 6 })
  assert.deepEqual(repeatBody({ ...f, repeat: 'MONTHLY', monthly: 'last', ends: 'until', until: '2027-06-30' }), { freq: 'MONTHLY', interval: 1, byDay: ['-1WE'], until: '2027-06-30' })
  assert.deepEqual(repeatBody({ ...f, repeat: 'MONTHLY', monthly: 'nth' }), { freq: 'MONTHLY', interval: 1, byDay: ['5WE'] })
  assert.deepEqual(repeatBody({ ...f, repeat: 'YEARLY' }), { freq: 'YEARLY', interval: 1 })
})

test('a stored rule fills the choices, and one they cannot show is kept as it is', async () => {
  const { repeatFields, repeatBody } = await load()
  const weekly = repeatFields(stored({ byDay: ['MO', 'TH'], until: '2027-01-31' }), '2026-12-14')
  assert.deepEqual([weekly.repeat, weekly.weekdays, weekly.ends, weekly.until], ['WEEKLY', ['MO', 'TH'], 'until', '2027-01-31'])
  assert.equal(repeatFields(stored({ freq: 'MONTHLY', byDay: ['-1WE'] }), '2026-12-30').monthly, 'last')
  assert.equal(repeatFields(stored({ freq: 'MONTHLY', byDay: ['5WE'] }), '2026-12-30').monthly, 'nth')
  const thanksgiving = stored({ freq: 'YEARLY', byMonth: [11], byDay: ['4TH'] })
  const custom = repeatFields(thanksgiving, '2026-11-26')
  assert.equal(custom.repeat, 'custom')
  assert.deepEqual(repeatBody({ ...custom, date: '2026-11-26' }), thanksgiving)
  assert.equal(repeatFields(stored({ freq: 'MONTHLY', byDay: ['2MO'] }), '2026-12-16').repeat, 'custom', 'not the first date\'s weekday')
  assert.equal(repeatFields(null, '2026-12-16').repeat, 'none')
})

test('describes a subscription: its schedule, a paused job, failures and the last refresh', async () => {
  const { subscriptionStatus, subscriptionSummary, EVERY_LABELS } = await load()
  const zone = 'Europe/Berlin'
  const ok = { ok: true, at: '2026-12-15T12:00:00Z', events: 4, repeating: 1, flagged: 1, zonesAssumed: 2, skipped: { cancelled: 1 } }
  assert.equal(subscriptionSummary(ok, zone), '4 events · 1 repeating · 2 times without a known zone read in Europe/Berlin · 1 flagged · 1 skipped (cancelled)')
  assert.equal(subscriptionSummary({ events: 1, truncated: true }, zone), '1 event · not every event read')
  assert.deepEqual(subscriptionStatus({ every: null, lastResult: ok }, { zone, job: { enabled: true } }), {
    schedule: 'Refreshed only when you press Refresh',
    last: 'Last refreshed Tue 15 Dec, 13:00: 4 events · 1 repeating · 2 times without a known zone read in Europe/Berlin · 1 flagged · 1 skipped (cancelled)',
    failed: false
  })
  const failing = { every: 'daily', nextAt: '2026-12-17T12:00:00Z', failures: 2, lastResult: { ok: false, at: '2026-12-15T12:00:00Z', message: "The calendar's server answered 503" } }
  assert.deepEqual(subscriptionStatus(failing, { zone, job: { enabled: true } }), {
    schedule: 'Refreshes daily, next after Thu 17 Dec, 13:00 (later than usual after 2 failures)',
    last: "Last refresh failed Tue 15 Dec, 13:00: The calendar's server answered 503",
    failed: true
  })
  assert.match(subscriptionStatus(failing, { zone, job: { enabled: false } }).schedule, /paused under Settings › Jobs/)
  assert.deepEqual(Object.keys(EVERY_LABELS), ['hourly', '6h', 'daily', 'weekly'])
})
