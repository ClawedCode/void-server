// Shared display formatters: each option set keeps the wording a screen used before they were shared.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/format.js')
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

test('formatBytes: default trims to two decimals and goes up to TB', async () => {
  const { formatBytes } = await load()
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(null), '0 B')
  assert.equal(formatBytes(undefined), '0 B')
  assert.equal(formatBytes(NaN), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(5 * 1024 ** 3), '5 GB')
  assert.equal(formatBytes(3 * 1024 ** 4), '3 TB')
})

test('formatBytes: fixed decimals, capped units and an empty fallback', async () => {
  const { formatBytes } = await load()
  assert.equal(formatBytes(2048, { fixed: 1 }), '2.0 KB')
  assert.equal(formatBytes(1024 ** 3, { units: ['B', 'KB', 'MB'], fixed: 1 }), '1024.0 MB')
  const finetune = { units: ['B', 'KB', 'MB'], fixed: 1 }
  assert.deepEqual([512, 2048, 5 * 1024 * 1024].map(n => formatBytes(n, finetune)), ['512 B', '2.0 KB', '5.0 MB'])
  assert.equal(formatBytes(undefined, { empty: '' }), '')
  assert.equal(formatBytes(0, { empty: '' }), '0 B')
})

test('formatDate: styles and fallbacks', async () => {
  const { formatDate } = await load()
  const iso = '2026-03-10T12:00:00.000Z'
  assert.equal(formatDate(iso), new Date(iso).toLocaleString())
  assert.equal(formatDate(iso, { style: 'date' }), new Date(iso).toLocaleDateString())
  assert.match(formatDate(iso, { style: 'short' }), /^[A-Z][a-z]{2} \d{1,2}, 2026$/)
  assert.equal(formatDate(new Date(iso).getTime()), new Date(iso).toLocaleString())
  for (const empty of [null, undefined, '', 0]) assert.equal(formatDate(empty), 'Never')
  assert.equal(formatDate(null, { fallback: 'N/A' }), 'N/A')
  assert.equal(formatDate('not a date', { fallback: '-' }), '-')
})

test('formatDuration: long and compact', async () => {
  const { formatDuration } = await load()
  assert.equal(formatDuration(null), '—')
  assert.equal(formatDuration(undefined), '—')
  assert.equal(formatDuration(0), '0 ms')
  assert.equal(formatDuration(850), '850 ms')
  assert.equal(formatDuration(1500), '1.5 s')
  assert.equal(formatDuration(125_000), '2 min 5 s')
  assert.equal(formatDuration(2 * MIN), '2 min')
  assert.equal(formatDuration(2 * HOUR + 5 * MIN), '2 h 5 min')
  assert.equal(formatDuration(850, { compact: true }), '850ms')
  assert.equal(formatDuration(1500, { compact: true }), '1.5s')
  assert.equal(formatDuration(90_000, { compact: true }), '1.5m')
})

test('relativeTime: long form covers past and future', async () => {
  const { relativeTime } = await load()
  const now = Date.UTC(2026, 2, 10, 12)
  const at = (ms) => new Date(now + ms).toISOString()
  assert.equal(relativeTime(null, now), '—')
  assert.equal(relativeTime('not a date', now), '—')
  assert.equal(relativeTime(at(30_000), now), 'in less than a minute')
  assert.equal(relativeTime(at(5 * MIN), now), 'in 5 min')
  assert.equal(relativeTime(at(-3 * HOUR), now), '3 h ago')
  assert.equal(relativeTime(at(2 * DAY), now), 'in 2 days')
  assert.equal(relativeTime(at(-10_000), now), 'just now')
})

test('relativeTime: short form is never in the future and falls back to a date', async () => {
  const { relativeTime } = await load()
  const now = new Date(2026, 11, 10, 15, 0, 0).getTime()
  const at = (ms) => new Date(now + ms).toISOString()
  const short = { short: true }
  assert.equal(relativeTime(at(-10_000), now, short), 'just now')
  assert.equal(relativeTime(at(-5 * MIN), now, short), '5m ago')
  assert.equal(relativeTime(at(-3 * HOUR), now, short), '3h ago')
  assert.equal(relativeTime(at(-2 * DAY), now, short), '2d ago')
  assert.match(relativeTime(at(-30 * DAY), now, short), /\d/)
  assert.equal(relativeTime(at(5000), now, short), 'just now', 'clock skew is not "in the future"')
  assert.equal(relativeTime('not a date', now, short), '')
  assert.equal(relativeTime(null, now, short), '')
})
