// 5-field cron parsing and next-run calculation. Times are local (the server's timezone), so every
// expectation is built with the local Date constructor.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseCron, nextCronTime } = require('../../server/lib/cron')

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()
const next = (expr, from) => nextCronTime(parseCron(expr), from)

test('parseCron expands wildcards, ranges, steps and lists', () => {
  const cron = parseCron('*/15 9-17/4 1,15 * mon-fri')
  assert.deepEqual([...cron.minute], [0, 15, 30, 45])
  assert.deepEqual([...cron.hour], [9, 13, 17])
  assert.deepEqual([...cron.dom], [1, 15])
  assert.equal(cron.month.size, 12)
  assert.deepEqual([...cron.dow], [1, 2, 3, 4, 5])
  assert.equal(cron.domAny, false)
  assert.equal(cron.dowAny, false)
})

test('parseCron accepts names, 7 as Sunday, a/n steps and macros', () => {
  assert.deepEqual([...parseCron('0 0 * jan,MAR-may sun').month], [1, 3, 4, 5])
  assert.deepEqual([...parseCron('0 0 * * 7').dow], [0])
  assert.deepEqual([...parseCron('0 0 * * 5-7').dow], [0, 5, 6])
  assert.deepEqual([...parseCron('50/5 * * * *').minute], [50, 55])
  assert.deepEqual([...parseCron('@daily').minute], [0])
  assert.deepEqual([...parseCron('@hourly').hour].length, 24)
  assert.deepEqual([...parseCron('@weekly').dow], [0])
  assert.deepEqual([...parseCron('@monthly').dom], [1])
  assert.deepEqual([...parseCron('  0   2  *  *  *  ').hour], [2])
})

test('parseCron rejects malformed expressions', () => {
  for (const expr of [
    '', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * 32 * *',
    '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', 'a * * * *', '1,,2 * * * *',
    '* * * foo *', '@sometimes', '1-2-3 * * * *', '-1 * * * *', '*/x * * * *', 42, null
  ]) {
    assert.throws(() => parseCron(expr), /cron/i, JSON.stringify(expr))
  }
})

test('nextCronTime finds the next matching minute strictly after the given time', () => {
  assert.equal(next('0 2 * * *', at(2026, 3, 10, 1, 0)), at(2026, 3, 10, 2, 0))
  assert.equal(next('0 2 * * *', at(2026, 3, 10, 2, 0)), at(2026, 3, 11, 2, 0))
  assert.equal(next('0 2 * * *', at(2026, 3, 10, 2, 0) + 30_000), at(2026, 3, 11, 2, 0))
  assert.equal(next('*/15 * * * *', at(2026, 3, 10, 10, 7)), at(2026, 3, 10, 10, 15))
  assert.equal(next('59 23 * * *', at(2026, 3, 10, 23, 59)), at(2026, 3, 11, 23, 59))
})

test('nextCronTime rolls over month and year ends', () => {
  assert.equal(next('30 4 1 * *', at(2026, 1, 31, 12)), at(2026, 2, 1, 4, 30))
  assert.equal(next('0 0 1 1 *', at(2026, 12, 31, 23, 59)), at(2027, 1, 1, 0, 0))
  assert.equal(next('0 0 31 * *', at(2026, 4, 1)), at(2026, 5, 31))
  assert.equal(next('0 12 29 2 *', at(2026, 3, 1)), at(2028, 2, 29, 12))
})

test('nextCronTime honours day of week', () => {
  // 2026-03-10 is a Tuesday
  assert.equal(new Date(at(2026, 3, 10)).getDay(), 2)
  assert.equal(next('0 9 * * 1', at(2026, 3, 10, 12)), at(2026, 3, 16, 9))
  assert.equal(next('0 9 * * mon-fri', at(2026, 3, 13, 10)), at(2026, 3, 16, 9))
  assert.equal(next('0 9 * * 0', at(2026, 3, 10)), at(2026, 3, 15, 9))
  assert.equal(next('0 9 * * 6,0', at(2026, 3, 14, 9)), at(2026, 3, 15, 9))
})

test('nextCronTime: restricted day of month and day of week match either', () => {
  // the 13th, or any Friday
  assert.equal(next('0 0 13 * 5', at(2026, 3, 1)), at(2026, 3, 6))
  assert.equal(next('0 0 13 * 5', at(2026, 3, 12, 1)), at(2026, 3, 13))
  // day of week only (day of month *) must be a Friday
  assert.equal(next('0 0 * * 5', at(2026, 3, 12, 1)), at(2026, 3, 13))
  // day of month only (day of week *) must be the 20th
  assert.equal(next('0 0 20 * *', at(2026, 3, 12, 1)), at(2026, 3, 20))
})

test('nextCronTime returns null for dates that never exist', () => {
  assert.equal(next('0 0 31 2 *', at(2026, 1, 1)), null)
  assert.equal(next('0 0 30 2 *', at(2026, 1, 1)), null)
})
