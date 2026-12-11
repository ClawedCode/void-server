// Notification center helpers used by the bell and panel: priority ranking and tones, badge and count
// labels, relative times, sorting, day grouping, live merging, toast choice and link safety.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/notifications.js')

const NOW = new Date(2026, 11, 10, 15, 0, 0).getTime() // local time: grouping is by the viewer's day
const ago = (ms) => new Date(NOW - ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const item = (id, overrides = {}) => ({
  id, title: id, priority: 'normal', read: false, dismissed: false, count: 1,
  createdAt: ago(HOUR), updatedAt: ago(HOUR), ...overrides
})

test('highestPriority picks the most urgent unread priority', async () => {
  const { highestPriority } = await load()
  assert.equal(highestPriority({ unread: 0, low: 0, normal: 0, high: 0, critical: 0 }), null)
  assert.equal(highestPriority({ unread: 2, low: 2, normal: 0, high: 0, critical: 0 }), 'low')
  assert.equal(highestPriority({ unread: 3, low: 1, normal: 1, high: 1, critical: 0 }), 'high')
  assert.equal(highestPriority({ unread: 1, low: 0, normal: 0, high: 0, critical: 1 }), 'critical')
  assert.equal(highestPriority(null), null)
})

test('priority tones use theme classes only', async () => {
  const { PRIORITY_TONES, PRIORITIES } = await load()
  assert.deepEqual(PRIORITIES, ['low', 'normal', 'high', 'critical'])
  for (const priority of PRIORITIES) {
    const tone = PRIORITY_TONES[priority]
    assert.ok(tone.label && tone.badge && tone.text, priority)
    assert.doesNotMatch(`${tone.badge} ${tone.text}`, /#|rgb|(red|green|blue|yellow|orange|gray)-\d/, priority)
  }
  assert.match(PRIORITY_TONES.critical.badge, /bg-error/)
  assert.match(PRIORITY_TONES.high.badge, /bg-warning/)
})

test('badgeLabel and formatCount', async () => {
  const { badgeLabel, formatCount } = await load()
  assert.equal(badgeLabel(0), '')
  assert.equal(badgeLabel(7), '7')
  assert.equal(badgeLabel(99), '99')
  assert.equal(badgeLabel(100), '99+')
  assert.equal(formatCount(1), '')
  assert.equal(formatCount(undefined), '')
  assert.equal(formatCount(3), '×3')
})

test('bellLabel describes the unread state for screen readers', async () => {
  const { bellLabel } = await load()
  assert.equal(bellLabel({ unread: 0, low: 0, normal: 0, high: 0, critical: 0 }), 'Notifications, none unread')
  assert.equal(bellLabel({ unread: 1, low: 0, normal: 1, high: 0, critical: 0 }), 'Notifications, 1 unread')
  assert.equal(bellLabel({ unread: 4, low: 1, normal: 0, high: 2, critical: 1 }), 'Notifications, 4 unread, 1 critical')
})

test('relativeTime: just now, minutes, hours, days, then a date', async () => {
  const { relativeTime } = await load()
  assert.equal(relativeTime(ago(10_000), NOW), 'just now')
  assert.equal(relativeTime(ago(5 * MIN), NOW), '5m ago')
  assert.equal(relativeTime(ago(3 * HOUR), NOW), '3h ago')
  assert.equal(relativeTime(ago(2 * DAY), NOW), '2d ago')
  assert.match(relativeTime(ago(30 * DAY), NOW), /\d/)
  assert.equal(relativeTime(new Date(NOW + 5000).toISOString(), NOW), 'just now', 'clock skew is not "in the future"')
  assert.equal(relativeTime('not a date', NOW), '')
})

test('sortNotifications: newest activity first, ties by creation', async () => {
  const { sortNotifications } = await load()
  const items = [
    item('old', { updatedAt: ago(3 * HOUR) }),
    item('bumped', { createdAt: ago(5 * HOUR), updatedAt: ago(1 * MIN) }),
    item('mid', { updatedAt: ago(2 * HOUR) })
  ]
  const sorted = sortNotifications(items)
  assert.deepEqual(sorted.map(i => i.id), ['bumped', 'mid', 'old'])
  assert.deepEqual(items.map(i => i.id), ['old', 'bumped', 'mid'], 'input untouched')
})

test('groupNotifications: Today, Yesterday and Earlier by local day; empty groups left out', async () => {
  const { groupNotifications } = await load()
  const groups = groupNotifications([
    item('a', { updatedAt: ago(2 * HOUR) }),
    item('b', { updatedAt: ago(20 * HOUR) }),
    item('c', { updatedAt: ago(5 * DAY) }),
    item('d', { updatedAt: ago(1 * MIN) })
  ], NOW)
  assert.deepEqual(groups.map(g => [g.id, g.label, g.items.map(i => i.id)]), [
    ['today', 'Today', ['d', 'a']],
    ['yesterday', 'Yesterday', ['b']],
    ['earlier', 'Earlier', ['c']]
  ])
  assert.deepEqual(groupNotifications([item('x', { updatedAt: ago(MIN) })], NOW).map(g => g.id), ['today'])
  assert.deepEqual(groupNotifications([], NOW), [])
})

test('mergeNotification adds or replaces by id, drops dismissed items, and keeps the order', async () => {
  const { mergeNotification } = await load()
  const list = [item('a', { updatedAt: ago(HOUR) }), item('b', { updatedAt: ago(2 * HOUR) })]
  const added = mergeNotification(list, item('c', { updatedAt: ago(MIN) }))
  assert.deepEqual(added.map(i => i.id), ['c', 'a', 'b'])
  const bumped = mergeNotification(added, item('b', { updatedAt: ago(0), count: 2 }))
  assert.deepEqual(bumped.map(i => [i.id, i.count]), [['b', 2], ['c', 1], ['a', 1]])
  assert.deepEqual(mergeNotification(bumped, item('a', { dismissed: true })).map(i => i.id), ['b', 'c'])
  assert.equal(mergeNotification(list, null), list)
})

test('shouldToast: only new high or critical items', async () => {
  const { shouldToast } = await load()
  assert.equal(shouldToast({ reason: 'added', item: { priority: 'high' } }), true)
  assert.equal(shouldToast({ reason: 'added', item: { priority: 'critical' } }), true)
  assert.equal(shouldToast({ reason: 'added', item: { priority: 'normal' } }), false)
  assert.equal(shouldToast({ reason: 'updated', item: { priority: 'critical' } }), false)
  assert.equal(shouldToast({ reason: 'read' }), false)
  assert.equal(shouldToast(null), false)
})

test('isInAppLink matches the server rule', async () => {
  const { isInAppLink } = await load()
  assert.equal(isInAppLink('/settings/jobs'), true)
  assert.equal(isInAppLink('/logs?tab=incidents'), true)
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '', null, '/a b']) {
    assert.equal(isInAppLink(bad), false, String(bad))
  }
})
