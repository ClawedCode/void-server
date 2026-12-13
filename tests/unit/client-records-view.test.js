// client/src/components/federation/recordsView.js: pure helpers behind the Federation Records tab.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/federation/recordsView.js')

const MIB = 1024 * 1024
const GIB = 1024 * MIB
const ok = { mode: 'trusted', maxBytes: 256 * MIB, maxPerPeer: 500, fetchTimeoutMs: 30000, autoPropose: false }

test('formatBytes uses binary units and drops a trailing .0', async () => {
  const { formatBytes } = await load()
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1023), '1023 B')
  assert.equal(formatBytes(1024), '1 KiB')
  assert.equal(formatBytes(1536), '1.5 KiB')
  assert.equal(formatBytes(256 * MIB), '256 MiB')
  assert.equal(formatBytes(16 * GIB), '16 GiB')
  assert.equal(formatBytes(-5), '0 B')
  assert.equal(formatBytes(undefined), '0 B')
  assert.equal(formatBytes(NaN), '0 B')
})

test('budgetUse clamps the fraction and words the label', async () => {
  const { budgetUse } = await load()
  assert.deepEqual(budgetUse({ bytes: 0 }, 256 * MIB), { fraction: 0, label: '0 B of 256 MiB used' })
  assert.deepEqual(budgetUse({ bytes: 128 * MIB }, 256 * MIB), { fraction: 0.5, label: '128 MiB of 256 MiB used' })
  assert.equal(budgetUse({ bytes: 300 * MIB }, 256 * MIB).fraction, 1)
  assert.equal(budgetUse({ bytes: -1 }, 256 * MIB).fraction, 0)
  assert.equal(budgetUse({ bytes: 10 }, 0).fraction, 0)
  assert.equal(budgetUse(null, 256 * MIB).fraction, 0)
})

test('peerRunLine says what the last run did', async () => {
  const { peerRunLine } = await load()
  const lastRun = '2026-12-13T10:00:00.000Z'
  const date = new Date(lastRun).toLocaleString()
  assert.equal(peerRunLine({ lastRun: null, result: null }), 'Never run')
  assert.equal(peerRunLine({}), 'Never run')
  assert.equal(peerRunLine({ lastRun, result: 'ok', stored: 12 }), `OK · 12 stored · ${date}`)
  assert.equal(peerRunLine({ lastRun, result: 'error', error: 'HTTP 500' }), `Error: HTTP 500 · ${date}`)
  assert.equal(peerRunLine({ lastRun, result: 'skipped', error: 'not trusted' }), 'Skipped: not trusted')
  assert.equal(peerRunLine({ lastRun, result: 'skipped' }), 'Skipped')
  assert.equal(peerRunLine({ lastRun, result: 'error' }), `Error: unknown · ${date}`)
})

test('settingsProblem accepts the bounds and rejects one past them', async () => {
  const { settingsProblem } = await load()
  assert.equal(settingsProblem(ok), null)
  for (const mode of ['trusted', 'verified', 'off']) assert.equal(settingsProblem({ ...ok, mode }), null)
  assert.match(settingsProblem({ ...ok, mode: 'all' }), /peers/i)

  const edges = [
    ['maxBytes', MIB, 16 * GIB],
    ['maxPerPeer', 1, 5000],
    ['fetchTimeoutMs', 1000, 120000],
  ]
  for (const [key, min, max] of edges) {
    assert.equal(settingsProblem({ ...ok, [key]: min }), null, `${key} min`)
    assert.equal(settingsProblem({ ...ok, [key]: max }), null, `${key} max`)
    assert.equal(typeof settingsProblem({ ...ok, [key]: min - 1 }), 'string', `${key} below`)
    assert.equal(typeof settingsProblem({ ...ok, [key]: max + 1 }), 'string', `${key} above`)
    assert.equal(typeof settingsProblem({ ...ok, [key]: min + 0.5 }), 'string', `${key} fraction`)
    assert.equal(typeof settingsProblem({ ...ok, [key]: NaN }), 'string', `${key} NaN`)
    assert.equal(typeof settingsProblem({ ...ok, [key]: '5' }), 'string', `${key} string`)
  }
  assert.equal(typeof settingsProblem(null), 'string')
  assert.equal(settingsProblem({ ...ok, autoPropose: true }), null)
  for (const autoPropose of [undefined, 'true', 1]) assert.equal(typeof settingsProblem({ ...ok, autoPropose }), 'string', `autoPropose ${autoPropose}`)
})

test('formatBytes rolls over to the next unit when rounding reaches 1024', async () => {
  const { formatBytes } = await load()
  assert.equal(formatBytes(1048575), '1 MiB')
  assert.equal(formatBytes(GIB - 1), '1 GiB')
  assert.equal(formatBytes(1024 * 1023.94), '1023.9 KiB')
  assert.equal(formatBytes(1024 * 1023.96), '1 MiB')
  assert.equal(formatBytes(1023.6), '1 KiB')
})

test('runNowState disables Run now while starting or running, and says why when the job is not registered', async () => {
  const { runNowState } = await load()
  assert.deepEqual(runNowState({ job: { id: 'federation-record-mirror', running: false }, starting: false }), { disabled: false, label: 'Run now', reason: null })
  assert.deepEqual(runNowState({ job: { id: 'federation-record-mirror', running: true }, starting: false }), { disabled: true, label: 'Running...', reason: null })
  assert.deepEqual(runNowState({ job: { id: 'federation-record-mirror' }, starting: true }), { disabled: true, label: 'Running...', reason: null })
  for (const job of [undefined, null]) {
    assert.deepEqual(runNowState({ job, starting: false }), { disabled: true, label: 'Run now', reason: 'Mirroring runs once federation has started.' })
  }
})
