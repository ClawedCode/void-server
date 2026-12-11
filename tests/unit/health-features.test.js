// System Health and optional features: a subsystem whose feature is turned off reports 'disabled'
// (its probe is not run) and never counts against the overall status.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createHealthService } = require('../../server/services/health-service')
const { createHealthProbes } = require('../../server/services/health-probes')

const make = (t, probes, features) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-features-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return createHealthService({
    probes,
    features,
    timeoutMs: 100,
    dismissedFile: path.join(dir, 'health', 'dismissed.json'),
    getVersion: () => ({ version: '1.0.0' })
  })
}

const features = (off = []) => ({ isEnabled: (id) => !off.includes(id) })

test('a probe whose feature is off reports disabled without running', async (t) => {
  let ran = 0
  const probes = [
    { id: 'store', label: 'Store', feature: 'store', run: () => { ran++; return { status: 'fail', message: 'down' } } },
    { id: 'disk', label: 'Disk', run: () => ({ status: 'ok', message: 'fine' }) }
  ]
  const report = await make(t, probes, features(['store'])).check()
  assert.equal(ran, 0)
  const store = report.subsystems.find(s => s.id === 'store')
  assert.equal(store.status, 'disabled')
  assert.match(store.message, /turned off in Settings › Features/)
  assert.equal(store.dismissed, false)
  assert.equal(report.status, 'ok', 'a disabled subsystem is not a failure')
})

test('the same probe runs normally while its feature is on', async (t) => {
  const probes = [{ id: 'store', label: 'Store', feature: 'store', run: () => ({ status: 'fail', message: 'down', hint: 'start it' }) }]
  const report = await make(t, probes, features()).check()
  assert.equal(report.subsystems[0].status, 'fail')
  assert.equal(report.status, 'fail')
})

test('without a feature registry every probe runs', async (t) => {
  const probes = [{ id: 'store', label: 'Store', feature: 'store', run: () => ({ status: 'warn', message: 'slow' }) }]
  const report = await make(t, probes, undefined).check()
  assert.equal(report.subsystems[0].status, 'warn')
})

test('a disabled row cannot be dismissed', async (t) => {
  const probes = [{ id: 'store', label: 'Store', feature: 'store', run: () => ({ status: 'warn', message: 'slow' }) }]
  const health = make(t, probes, features(['store']))
  await health.check()
  await assert.rejects(health.dismiss('store'), { status: 404 })
})

test('the IPFS probe belongs to the ipfs feature', () => {
  const probes = createHealthProbes({ ipfs: () => assert.fail('not run here') })
  assert.equal(probes.find(p => p.id === 'ipfs').feature, 'ipfs')
})
