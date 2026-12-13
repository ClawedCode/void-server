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

test('an edited example is sent as code with a skill, never with imported HTML', async () => {
  const { sourceBody, createBody, exampleEdited } = await load()
  const skill = { mode: 'skill', skillId: 'risograph', params: { cell: 6 }, seed: '12', profile: '', code: 'function render () {}' }
  assert.deepEqual(sourceBody(skill), { skillId: 'risograph', params: { cell: 6 }, seed: 12, code: 'function render () {}' })
  assert.equal(sourceBody({ ...skill, code: null }).code, undefined)
  assert.equal(createBody({ ...skill, mode: 'import', html: '<canvas>' }, { format: 'mp4' }, '').code, undefined)
  assert.equal(exampleEdited({ code: null }, { code: 'a' }), false)
  assert.equal(exampleEdited({ code: 'a' }, { code: 'a' }), false)
  assert.equal(exampleEdited({ code: 'b' }, { code: 'a' }), true)
  assert.equal(exampleEdited({ code: 'b' }, null), false)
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

test('review status, progress and the Review button say what is going on', async () => {
  const { reviewStatusView, reviewProgress, reviewView, approveView, anyRendering } = await load()
  for (const status of ['running', 'passed', 'exhausted', 'failed', 'cancelled', 'interrupted']) {
    assert.ok(reviewStatusView({ status, rounds: 2 }).label)
    assert.match(reviewStatusView({ status, rounds: 2 }).badge, /^badge-/)
  }
  assert.match(reviewStatusView({ status: 'exhausted', rounds: 3 }).label, /3/)
  assert.equal(reviewProgress({ status: 'running', stage: 'revising', round: 1, rounds: 2 }), 'Round 1 of 2: revising the code')
  assert.equal(reviewProgress({ status: 'running', stage: 'reviewing', round: 0, rounds: 2 }), 'Reviewing the frames')
  assert.equal(reviewProgress({ status: 'passed' }), null)

  const presets = { vision: [{ id: 'eyes' }], coder: [] }
  assert.equal(reviewView({ status: 'rendered' }, presets).enabled, true)
  assert.equal(reviewView({ status: 'rejected' }, presets).enabled, true)
  assert.match(reviewView({ status: 'rendering' }, presets).reason, /rendering/)
  assert.match(reviewView({ status: 'approved' }, presets).reason, /approved/)
  assert.match(reviewView({ status: 'rendered', review: { status: 'running' } }, presets).reason, /running/)
  assert.match(reviewView({ status: 'rendered' }, { vision: [], coder: [] }).reason, /vision/)
  assert.match(reviewView({ status: 'rendered' }, null).reason, /Loading/)

  assert.match(approveView({ status: 'rendered', quality: { flashSafe: true }, review: { status: 'running' } }).reason, /review/)
  // A running review keeps the list refreshing like a render does
  assert.equal(anyRendering([{ status: 'rendered', review: { status: 'running' } }]), true)
})

test('reviewBody sends only what the owner set, and versions show newest first with the one offered marked', async () => {
  const { reviewBody, versionsView } = await load()
  assert.deepEqual(reviewBody({ rounds: '3', brief: '  Blue  ', reviewPreset: '', coderPreset: 'coder' }), { rounds: 3, brief: 'Blue', coderPreset: 'coder' })
  assert.deepEqual(reviewBody({ rounds: '2', brief: '', reviewPreset: 'eyes', coderPreset: '' }), { rounds: 2, reviewPreset: 'eyes' })
  assert.deepEqual(versionsView({ versions: undefined }), [])
  const versions = versionsView({ version: 2, versions: [{ n: 1, status: 'rendered' }, { n: 2, status: 'rendered' }, { n: 3, status: 'failed' }] })
  assert.deepEqual(versions.map(v => [v.n, v.current]), [[3, false], [2, true], [1, false]])
  assert.equal(versionsView({ versions: [{ n: 1, status: 'rendered' }] })[0].current, true)
})

test('requestError keeps the server message and the HTML check details for the page', async () => {
  const { requestError } = await load()
  const err = Object.assign(new Error('Import failed'), { status: 422, data: { error: 'Import failed', reasons: ['r'], line: 4, origin: 'x' } })
  assert.deepEqual(requestError(err), { error: { message: 'Import failed', reasons: ['r'], line: 4, origin: 'x' } })
  assert.deepEqual(requestError(new TypeError('Failed to fetch')), {
    error: { message: 'Failed to fetch', reasons: undefined, line: undefined, origin: undefined }
  })
})
