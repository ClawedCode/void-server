// Time zones: wall-clock times in a named zone to instants (DST gaps and overlaps resolved one way), zone names
// as calendar files spell them, dates and labels.
const test = require('node:test')
const assert = require('node:assert/strict')
const time = require('../server/time')

const iso = (ms) => new Date(ms).toISOString()

test('a wall-clock time in a zone is the instant that zone shows it', () => {
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 12, day: 16, hour: 14, minute: 0 }, 'Europe/Berlin')), '2026-12-16T13:00:00.000Z')
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 7, day: 16, hour: 14, minute: 0 }, 'Europe/Berlin')), '2026-07-16T12:00:00.000Z')
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 12, day: 16, hour: 9, minute: 30 }, 'Asia/Kolkata')), '2026-12-16T04:00:00.000Z')
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 12, day: 16, hour: 0, minute: 0 }, 'UTC')), '2026-12-16T00:00:00.000Z')
})

test('a time that does not exist moves forward by the gap; one that occurs twice is its first occurrence', () => {
  const la = 'America/Los_Angeles'
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, la)), '2026-03-08T10:30:00.000Z', '02:30 PST does not exist: 03:30 PDT')
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, la)), '2026-11-01T08:30:00.000Z', '01:30 PDT, the first of two')
  assert.equal(iso(time.zonedToInstant({ year: 2026, month: 3, day: 29, hour: 2, minute: 30 }, 'Europe/Berlin')), '2026-03-29T01:30:00.000Z')
})

test('zone names: canonical names, aliases and a leading slash are known; Windows and made-up names are not', () => {
  assert.equal(time.isTimeZone('Europe/Berlin'), true)
  assert.equal(time.isTimeZone('Mars/Olympus'), false)
  assert.equal(time.canonicalZone('/Europe/Berlin'), 'Europe/Berlin')
  assert.ok(time.canonicalZone('Asia/Calcutta'))
  assert.equal(time.canonicalZone('W. Europe Standard Time'), null)
  assert.equal(time.canonicalZone('Mars/Olympus'), null)
  assert.equal(time.canonicalZone('x'.repeat(100)), null)
  assert.ok(time.isTimeZone(time.defaultZone()))
})

test('dates are checked, and labelled in a zone', () => {
  assert.deepEqual(time.parseDate('2026-12-16'), { year: 2026, month: 12, day: 16 })
  for (const bad of ['2026-02-30', '2026-13-01', '1800-01-01', '16.12.2026', 20261216]) assert.equal(time.parseDate(bad), null, String(bad))
  assert.deepEqual(time.parseTime('09:05'), { hour: 9, minute: 5 })
  assert.equal(time.parseTime('24:00'), null)
  assert.equal(time.addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(time.daysBetween('2026-12-24', '2026-12-26'), 2)
  assert.equal(time.momentLabel(Date.parse('2026-12-16T23:30:00Z'), 'Europe/Berlin'), 'Thu 17 Dec 2026, 00:30')
  assert.equal(time.dateIn(Date.parse('2026-12-16T23:30:00Z'), 'America/New_York'), '2026-12-16')
})
