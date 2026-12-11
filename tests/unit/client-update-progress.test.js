// Client helpers for the update progress panel (client/src/utils/update-progress.js).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/update-progress.js')

const status = (over = {}) => ({
  id: 'run-1',
  state: 'running',
  currentStep: 'build',
  from: { version: '0.18.0', commit: 'a'.repeat(40) },
  to: { version: '0.19.0', commit: 'b'.repeat(40) },
  steps: [{ id: 'build', label: 'Build client', state: 'running' }],
  result: null,
  ...over
})

const memoryStorage = () => {
  const map = new Map()
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) }
}

test('final states and run matching', async () => {
  const { isFinal, isRun } = await load()
  assert.equal(isFinal(status()), false)
  assert.equal(isFinal(status({ state: 'starting' })), false)
  for (const state of ['succeeded', 'refused', 'failed']) assert.equal(isFinal(status({ state })), true)
  assert.equal(isFinal(null), false)
  assert.equal(isRun(status(), 'run-1'), true)
  assert.equal(isRun(status(), 'run-0'), false)
  assert.equal(isRun(status(), null), true)
  assert.equal(isRun(null, 'run-1'), false)
})

test('headline follows the current step and the outcome', async () => {
  const { headline } = await load()
  assert.equal(headline(null), 'Starting update…')
  assert.equal(headline(status()), 'Build client…')
  assert.equal(headline(status({ state: 'succeeded', result: { outcome: 'updated' } })), 'Update complete')
  assert.equal(headline(status({ state: 'succeeded', result: { outcome: 'up-to-date' } })), 'Already up to date')
  assert.equal(headline(status({ state: 'refused', result: { manualUpdateRequired: true } })), 'Manual update required')
  assert.equal(headline(status({ state: 'refused', result: { code: 'dirty-tree' } })), 'Update refused')
  assert.equal(headline(status({ state: 'failed', result: {} })), 'Update failed')
})

test('describeVersion shows the version and short commit', async () => {
  const { describeVersion } = await load()
  assert.equal(describeVersion({ version: '0.19.0', commit: 'b'.repeat(40) }), 'v0.19.0 (bbbbbbb)')
  assert.equal(describeVersion({ version: '0.19.0', commit: null }), 'v0.19.0')
  assert.equal(describeVersion(null), '')
})

test('reload once: only after a successful update to a new server version', async () => {
  const { shouldReload, markReloaded, reloadedRun } = await load()
  const done = status({ state: 'succeeded', result: { outcome: 'updated' } })
  assert.equal(shouldReload({ status: done, serverVersion: '0.19.0', reloadedId: null }), true)
  assert.equal(shouldReload({ status: done, serverVersion: '0.18.0', reloadedId: null }), false)
  assert.equal(shouldReload({ status: done, serverVersion: null, reloadedId: null }), false)
  assert.equal(shouldReload({ status: status({ state: 'failed', result: { outcome: 'failed' } }), serverVersion: '0.19.0', reloadedId: null }), false)
  assert.equal(shouldReload({ status: status({ state: 'succeeded', result: { outcome: 'up-to-date' } }), serverVersion: '0.19.0', reloadedId: null }), false)

  const storage = memoryStorage()
  assert.equal(reloadedRun(storage), null)
  markReloaded('run-1', storage)
  assert.equal(reloadedRun(storage), 'run-1')
  assert.equal(shouldReload({ status: done, serverVersion: '0.19.0', reloadedId: reloadedRun(storage) }), false)
})
