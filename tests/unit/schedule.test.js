// Schedule specs: validation/normalization, next-run calculation for each trigger, the day-of-week
// filter and quiet hours. All times are local.
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeSchedule, nextRunTime, inQuietHours, quietHoursEnd, formatTrigger } = require('../../server/lib/schedule')

const at = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime()
const MIN = 60_000
const HOUR = 60 * MIN

test('normalizeSchedule accepts trigger strings', () => {
  assert.deepEqual(normalizeSchedule('0 2 * * *'), { type: 'cron', cron: '0 2 * * *' })
  assert.deepEqual(normalizeSchedule('  @daily '), { type: 'cron', cron: '@daily' })
  assert.deepEqual(normalizeSchedule('every 5m'), { type: 'interval', everyMs: 5 * MIN })
  assert.deepEqual(normalizeSchedule('every 2h'), { type: 'interval', everyMs: 2 * HOUR })
  assert.deepEqual(normalizeSchedule('every 30s'), { type: 'interval', everyMs: 30_000 })
  assert.deepEqual(normalizeSchedule('every 1d'), { type: 'interval', everyMs: 24 * HOUR })
  assert.deepEqual(normalizeSchedule('daily 02:00-04:00'), { type: 'window', start: '02:00', end: '04:00' })
  assert.deepEqual(normalizeSchedule('manual'), { type: 'manual' })
})

test('normalizeSchedule accepts objects with filters and drops unknown keys', () => {
  assert.deepEqual(
    normalizeSchedule({ type: 'interval', everyMs: 600_000, days: [5, 1, 1, 3], quietHours: { start: '22:00', end: '07:00' }, junk: 1 }),
    { type: 'interval', everyMs: 600_000, days: [1, 3, 5], quietHours: { start: '22:00', end: '07:00' } }
  )
  assert.deepEqual(
    normalizeSchedule({ trigger: 'daily 23:00-01:00', days: [0, 6] }),
    { type: 'window', start: '23:00', end: '01:00', days: [0, 6] }
  )
  assert.deepEqual(normalizeSchedule({ type: 'cron', cron: '*/5 * * * *' }), { type: 'cron', cron: '*/5 * * * *' })
  assert.deepEqual(normalizeSchedule({ trigger: 'every 1h', days: [0, 1, 2, 3, 4, 5, 6] }), { type: 'interval', everyMs: HOUR, days: [0, 1, 2, 3, 4, 5, 6] })
})

test('normalizeSchedule rejects bad input with a 400', () => {
  for (const input of [
    undefined, null, 42, '', 'sometimes', 'every 0m', 'every 5x', 'every 5s', 'every 400d',
    'daily 25:00-26:00', 'daily 02:00-02:00', '0 0 31 2 *', 'x'.repeat(300),
    { type: 'interval', everyMs: 1.5 }, { type: 'interval', everyMs: '600000' }, { type: 'bogus' },
    { type: 'window', start: '2:00', end: '04:00' }, { type: 'cron', cron: '* *' },
    { trigger: 'every 5m', days: [] }, { trigger: 'every 5m', days: [7] }, { trigger: 'every 5m', days: 'mon' },
    { trigger: 'every 5m', quietHours: { start: '22:00' } }, { trigger: 'every 5m', quietHours: { start: '22:00', end: '22:00' } },
    { trigger: 'every 5m', quietHours: 'night' }, []
  ]) {
    assert.throws(() => normalizeSchedule(input), (err) => err.status === 400, JSON.stringify(input))
  }
})

test('formatTrigger round-trips through normalizeSchedule', () => {
  for (const text of ['0 2 * * *', 'every 5m', 'every 2h', 'every 90s', 'every 3d', 'daily 02:00-04:00', 'manual']) {
    assert.equal(formatTrigger(normalizeSchedule(text)), text)
  }
  assert.equal(formatTrigger({ type: 'interval', everyMs: 90 * MIN }), 'every 90m')
})

test('cron: next run after a time', () => {
  const schedule = normalizeSchedule('30 2 * * *')
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 1) }), at(2026, 3, 10, 2, 30))
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 3) }), at(2026, 3, 11, 2, 30))
})

test('cron: day-of-week filter skips to the next allowed day', () => {
  // 2026-03-10 is a Tuesday; allow Thursday (4) only
  const schedule = normalizeSchedule({ trigger: '0 * * * *', days: [4] })
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 12) }), at(2026, 3, 12, 0))
})

test('interval: from + period, with day filter and quiet hours', () => {
  const every = normalizeSchedule('every 5m')
  assert.equal(nextRunTime(every, { from: at(2026, 3, 10, 12) }), at(2026, 3, 10, 12, 5))

  const weekdays = normalizeSchedule({ trigger: 'every 1h', days: [1, 2, 3, 4, 5] })
  // Friday 23:30 + 1h lands on Saturday -> Monday 00:00
  assert.equal(nextRunTime(weekdays, { from: at(2026, 3, 13, 23, 30) }), at(2026, 3, 16, 0, 0))

  const quiet = normalizeSchedule({ trigger: 'every 1h', quietHours: { start: '22:00', end: '07:00' } })
  assert.equal(nextRunTime(quiet, { from: at(2026, 3, 10, 21, 30) }), at(2026, 3, 11, 7, 0))
  assert.equal(nextRunTime(quiet, { from: at(2026, 3, 11, 1, 0) }), at(2026, 3, 11, 7, 0))
  assert.equal(nextRunTime(quiet, { from: at(2026, 3, 11, 8, 0) }), at(2026, 3, 11, 9, 0))
})

test('quiet hours: same-day and overnight ranges', () => {
  const day = { start: '12:00', end: '14:00' }
  assert.equal(inQuietHours(day, at(2026, 3, 10, 11, 59)), false)
  assert.equal(inQuietHours(day, at(2026, 3, 10, 12, 0)), true)
  assert.equal(inQuietHours(day, at(2026, 3, 10, 13, 59)), true)
  assert.equal(inQuietHours(day, at(2026, 3, 10, 14, 0)), false)
  assert.equal(quietHoursEnd(day, at(2026, 3, 10, 12, 30)), at(2026, 3, 10, 14, 0))

  const night = { start: '22:00', end: '07:00' }
  assert.equal(inQuietHours(night, at(2026, 3, 10, 21, 59)), false)
  assert.equal(inQuietHours(night, at(2026, 3, 10, 23, 0)), true)
  assert.equal(inQuietHours(night, at(2026, 3, 11, 6, 59)), true)
  assert.equal(inQuietHours(night, at(2026, 3, 11, 7, 0)), false)
  assert.equal(quietHoursEnd(night, at(2026, 3, 10, 23, 0)), at(2026, 3, 11, 7, 0))
  assert.equal(quietHoursEnd(night, at(2026, 3, 11, 2, 0)), at(2026, 3, 11, 7, 0))
})

test('cron run inside quiet hours is deferred to the end of quiet hours', () => {
  const schedule = normalizeSchedule({ trigger: '0 3 * * *', quietHours: { start: '01:00', end: '05:30' } })
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 0) }), at(2026, 3, 10, 5, 30))
})

test('window: random time inside the next daily window', () => {
  const schedule = normalizeSchedule('daily 02:00-04:00')
  const before = at(2026, 3, 10, 1)
  assert.equal(nextRunTime(schedule, { from: before, random: () => 0 }), at(2026, 3, 10, 2))
  assert.equal(nextRunTime(schedule, { from: before, random: () => 0.5 }), at(2026, 3, 10, 3))
  assert.ok(nextRunTime(schedule, { from: before, random: () => 0.999999 }) < at(2026, 3, 10, 4))

  // already past the window: tomorrow's window
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 5), random: () => 0 }), at(2026, 3, 11, 2))

  // inside the window and not yet run in it: the rest of today's window
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 3), random: () => 0.5 }), at(2026, 3, 10, 3, 30))

  // inside the window but it already ran in this window: tomorrow
  assert.equal(nextRunTime(schedule, { from: at(2026, 3, 10, 3), lastRun: at(2026, 3, 10, 2, 10), random: () => 0 }), at(2026, 3, 11, 2))
})

test('window: overnight windows and the day filter', () => {
  const overnight = normalizeSchedule('daily 23:00-01:00')
  // 00:30 is inside the window that opened yesterday at 23:00
  assert.equal(nextRunTime(overnight, { from: at(2026, 3, 11, 0, 30), random: () => 0.5 }), at(2026, 3, 11, 0, 45))
  assert.equal(nextRunTime(overnight, { from: at(2026, 3, 11, 12), random: () => 0.5 }), at(2026, 3, 12, 0, 0))

  // Saturday (6) only; 2026-03-10 is a Tuesday
  const saturdays = normalizeSchedule({ trigger: 'daily 02:00-04:00', days: [6] })
  assert.equal(nextRunTime(saturdays, { from: at(2026, 3, 10, 1), random: () => 0 }), at(2026, 3, 14, 2))
})

test('manual schedules never run on their own', () => {
  assert.equal(nextRunTime(normalizeSchedule('manual'), { from: at(2026, 3, 10) }), null)
})
