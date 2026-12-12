// Pure helpers of the Animation page.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/view.js')

test('statusView labels every creation status', async () => {
  const { statusView } = await load()
  for (const status of ['rendering', 'rendered', 'failed', 'approved', 'rejected', 'exported']) {
    assert.ok(statusView(status).label)
    assert.match(statusView(status).badge, /^badge-/)
  }
  assert.equal(statusView('odd').label, 'odd')
})

test('paramStep and defaultParams', async () => {
  const { paramStep, defaultParams } = await load()
  assert.equal(paramStep({ type: 'float', min: 0, max: 1, step: 0.05 }), 0.05)
  assert.equal(paramStep({ type: 'int', min: 2, max: 9, step: null }), 1)
  assert.equal(paramStep({ type: 'float', min: 0, max: 360, step: null }), 4)
  assert.deepEqual(defaultParams({ params: [{ name: 'a', default: 1 }, { name: 'b', default: 0.5 }] }), { a: 1, b: 0.5 })
  assert.deepEqual(defaultParams(null), {})
})

test('request bodies carry only what applies to the source and the action', async () => {
  const { previewBody, createBody, randomSeed } = await load()
  const settings = { width: '320', height: '180', fps: '24', durationSec: '2', format: 'webm' }
  const skill = { mode: 'skill', skillId: 'risograph', params: { cell: 6 }, seed: '12', profile: '', html: '<canvas>' }
  assert.deepEqual(previewBody(skill, settings), { skillId: 'risograph', params: { cell: 6 }, seed: 12, width: 320, height: 180, fps: 24 })
  assert.deepEqual(createBody({ ...skill, profile: 'calm' }, settings, '  Dusk  '), {
    skillId: 'risograph', params: { cell: 6 }, seed: 12, profile: 'calm', width: 320, height: 180, fps: 24, durationSec: 2, format: 'webm', title: 'Dusk'
  })
  const imported = { mode: 'import', skillId: 'risograph', params: { cell: 6 }, seed: '3', html: '<canvas></canvas>' }
  assert.deepEqual(createBody(imported, { ...settings, width: '' }, ''), { html: '<canvas></canvas>', seed: 3, height: 180, fps: 24, durationSec: 2, format: 'webm' })
  assert.equal(randomSeed(() => 0.5), 50000)
})

test('approve and export buttons say why they are off', async () => {
  const { approveView, exportView, anyRendering } = await load()
  assert.equal(approveView({ status: 'rendered', quality: { flashSafe: true } }).enabled, true)
  assert.match(approveView({ status: 'rendered', quality: { flashSafe: false } }).reason, /flash/)
  assert.match(approveView({ status: 'rendering' }).reason, /rendering/)
  assert.match(exportView({ status: 'rendered' }, { available: true }).reason, /Approve/)
  assert.match(exportView({ status: 'approved' }, { available: false, reason: 'IPFS is turned off' }).reason, /turned off/)
  assert.equal(exportView({ status: 'approved' }, { available: true }).enabled, true)
  assert.match(exportView({ status: 'exported', cid: 'bafy' }, { available: true }).reason, /bafy/)
  assert.equal(anyRendering([{ status: 'approved' }, { status: 'rendering' }]), true)
})

test('requestError keeps the server message and the HTML check details for the page', async () => {
  const { requestError } = await load()
  const err = Object.assign(new Error('Import failed'), { status: 422, data: { error: 'Import failed', reasons: ['r'], line: 4, origin: 'x' } })
  assert.deepEqual(requestError(err), { error: { message: 'Import failed', reasons: ['r'], line: 4, origin: 'x' } })
  assert.deepEqual(requestError(new TypeError('Failed to fetch')), {
    error: { message: 'Failed to fetch', reasons: undefined, line: undefined, origin: undefined }
  })
})
