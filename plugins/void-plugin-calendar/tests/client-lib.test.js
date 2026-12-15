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
    importSummary({ imported: 3, duplicates: 2, recurring: 1, zonesAssumed: 2, zone: 'Europe/Berlin', flagged: 1, skipped: { cancelled: 1, odd: 2 }, truncated: true }),
    'Imported 3 events · 2 already here · 1 repeating event: first occurrence only · 2 times without a known zone read in Europe/Berlin · 1 flagged · 1 skipped (cancelled) · 2 skipped (odd) · stopped at the event limit'
  )
})

test('fills the form for a new or an existing event and sends only the fields that apply', async () => {
  const { formFields, formBody } = await load()
  const fresh = formFields(null, 'Europe/Berlin')
  assert.equal(fresh.timeZone, 'Europe/Berlin')
  assert.equal(fresh.allDay, false)
  const existing = formFields({ title: 'Call', notes: '', allDay: false, timeZone: 'America/New_York', local: { date: '2026-12-16', time: '09:00', endDate: '', endTime: '09:30' } }, 'Europe/Berlin')
  assert.deepEqual(formBody(existing), { title: 'Call', notes: '', allDay: false, date: '2026-12-16', time: '09:00', endDate: null, endTime: '09:30', timeZone: 'America/New_York' })
  assert.deepEqual(formBody({ ...existing, allDay: true, endDate: '2026-12-17' }), { title: 'Call', notes: '', allDay: true, date: '2026-12-16', endDate: '2026-12-17' })
  assert.equal(formBody({ ...existing, endDate: '2026-12-17', endTime: '' }).endDate, null, 'an end date without an end time is dropped')
})
