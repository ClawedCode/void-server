// client/src/lib/requestGuards.js: one request at a time (the record import form, the record history actions) and
// only the latest answer counts (the record history view).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/requestGuards.js')

test('singleFlight skips a call made while one is running, then runs again', async () => {
  const { singleFlight } = await load()
  const guard = singleFlight()
  let release
  let calls = 0
  const slow = () => new Promise((resolve) => { calls++; release = resolve })
  const first = guard.run(slow)
  assert.equal(guard.busy, true, 'busy as soon as run is called, before any await')
  assert.equal(await guard.run(slow), undefined)
  await Promise.resolve()
  assert.equal(calls, 1)
  release('done')
  assert.equal(await first, 'done')
  assert.equal(guard.busy, false)
  assert.equal(await guard.run(async () => 'again'), 'again')
})

test('singleFlight is free again after a call that throws', async () => {
  const { singleFlight } = await load()
  const guard = singleFlight()
  await assert.rejects(guard.run(async () => { throw new Error('boom') }), /boom/)
  assert.equal(guard.busy, false)
  assert.equal(await guard.run(() => 1), 1)
})

test('latestOnly: an older request is stale once a newer one begins or the view is invalidated', async () => {
  const { latestOnly } = await load()
  const requests = latestOnly()
  const a = requests.begin()
  assert.equal(requests.isCurrent(a), true)
  const b = requests.begin()
  assert.equal(requests.isCurrent(a), false)
  assert.equal(requests.isCurrent(b), true)
  requests.invalidate()
  assert.equal(requests.isCurrent(b), false)
})

test('latestOnly keeps only the newest answer when answers arrive out of order', async () => {
  const { latestOnly } = await load()
  const requests = latestOnly()
  let shown = null
  const answers = {}
  const fetchFor = (root) => new Promise((resolve) => { answers[root] = resolve })
  const loadRoot = async (root) => {
    const token = requests.begin()
    const body = await fetchFor(root)
    if (requests.isCurrent(token)) shown = body
  }
  const slow = loadRoot('old')
  const fast = loadRoot('new')
  answers.new({ root: 'new' })
  await fast
  answers.old({ root: 'old' })
  await slow
  assert.deepEqual(shown, { root: 'new' })
})
