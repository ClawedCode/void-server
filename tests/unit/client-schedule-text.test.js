// Settings → Jobs wording: schedules in human words, durations and relative times.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/schedule-text.js')
const MIN = 60_000
const HOUR = 60 * MIN

test('describeSchedule: intervals, windows and manual', async () => {
  const { describeSchedule } = await load()
  assert.equal(describeSchedule({ type: 'interval', everyMs: 5 * MIN }), 'Every 5 minutes')
  assert.equal(describeSchedule({ type: 'interval', everyMs: MIN }), 'Every minute')
  assert.equal(describeSchedule({ type: 'interval', everyMs: HOUR }), 'Every hour')
  assert.equal(describeSchedule({ type: 'interval', everyMs: 2 * HOUR }), 'Every 2 hours')
  assert.equal(describeSchedule({ type: 'interval', everyMs: 90 * MIN }), 'Every 90 minutes')
  assert.equal(describeSchedule({ type: 'interval', everyMs: 24 * HOUR }), 'Every day')
  assert.equal(describeSchedule({ type: 'interval', everyMs: 45_000 }), 'Every 45 seconds')
  assert.equal(describeSchedule({ type: 'window', start: '02:00', end: '04:00' }), 'Daily at a random time between 02:00 and 04:00')
  assert.equal(describeSchedule({ type: 'manual' }), 'Manual only')
  assert.equal(describeSchedule(null), 'Unknown schedule')
})

test('describeSchedule: common cron shapes in words, others shown as cron', async () => {
  const { describeSchedule } = await load()
  const cron = (expr) => describeSchedule({ type: 'cron', cron: expr })
  assert.equal(cron('0 2 * * *'), 'Daily at 02:00')
  assert.equal(cron('@daily'), 'Daily at 00:00')
  assert.equal(cron('15 * * * *'), 'Hourly at :15')
  assert.equal(cron('@hourly'), 'Hourly at :00')
  assert.equal(cron('*/10 * * * *'), 'Every 10 minutes')
  assert.equal(cron('* * * * *'), 'Every minute')
  assert.equal(cron('0 */6 * * *'), 'Every 6 hours')
  assert.equal(cron('30 3 * * 0'), 'Weekly on Sunday at 03:30')
  assert.equal(cron('0 9 * * 1-5'), 'Weekdays at 09:00')
  assert.equal(cron('0 9 * * mon,wed,fri'), 'Mon, Wed, Fri at 09:00')
  assert.equal(cron('0 4 1 * *'), 'Monthly on day 1 at 04:00')
  assert.equal(cron('0 4 1 1 *'), 'Cron: 0 4 1 1 *')
})

test('describeSchedule: day and quiet-hour filters are appended', async () => {
  const { describeSchedule } = await load()
  assert.equal(describeSchedule({ type: 'interval', everyMs: HOUR, days: [1, 2, 3, 4, 5] }), 'Every hour, weekdays')
  assert.equal(describeSchedule({ type: 'interval', everyMs: HOUR, days: [0, 6] }), 'Every hour, weekends')
  assert.equal(describeSchedule({ type: 'interval', everyMs: HOUR, days: [1, 3] }), 'Every hour, on Mon, Wed')
  assert.equal(describeSchedule({ type: 'interval', everyMs: HOUR, days: [0, 1, 2, 3, 4, 5, 6] }), 'Every hour')
  assert.equal(
    describeSchedule({ type: 'cron', cron: '0 2 * * *', quietHours: { start: '22:00', end: '07:00' } }),
    'Daily at 02:00, paused 22:00–07:00'
  )
})

test('formatDuration and relativeTime', async () => {
  const { formatDuration, relativeTime } = await load()
  assert.equal(formatDuration(null), '—')
  assert.equal(formatDuration(0), '0 ms')
  assert.equal(formatDuration(850), '850 ms')
  assert.equal(formatDuration(1500), '1.5 s')
  assert.equal(formatDuration(125_000), '2 min 5 s')
  assert.equal(formatDuration(2 * HOUR + 5 * MIN), '2 h 5 min')

  const now = Date.UTC(2026, 2, 10, 12)
  assert.equal(relativeTime(null, now), '—')
  assert.equal(relativeTime(new Date(now + 30_000).toISOString(), now), 'in less than a minute')
  assert.equal(relativeTime(new Date(now + 5 * MIN).toISOString(), now), 'in 5 min')
  assert.equal(relativeTime(new Date(now - 3 * HOUR).toISOString(), now), '3 h ago')
  assert.equal(relativeTime(new Date(now + 2 * 24 * HOUR).toISOString(), now), 'in 2 days')
  assert.equal(relativeTime(new Date(now - 10_000).toISOString(), now), 'just now')
})
