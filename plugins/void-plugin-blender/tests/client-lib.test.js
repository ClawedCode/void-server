// Pure helpers of the Blender page (client/lib/studio.js), against the real schema the server sends.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const { publicScenes, validateJob } = require('../server/schema')

const load = () => import('../client/lib/studio.js')
const schema = publicScenes()

test('defaultValues fills every common and scene parameter from the schema', async () => {
  const { defaultValues } = await load()
  const values = defaultValues(schema, 'title')
  assert.equal(values.text, 'Hello')
  assert.equal(values.width, 640)
  assert.equal(values.output, 'png')
  assert.equal(values.motion, 'sway')
  assert.equal(values.shape, undefined)
})

test('buildRenderRequest turns form strings into the typed request the server accepts', async () => {
  const { defaultValues, buildRenderRequest } = await load()
  const values = { ...defaultValues(schema, 'bounce'), width: '320', squash: '0.5', bounces: '3', output: 'mp4' }
  const request = buildRenderRequest(schema, 'bounce', values)
  assert.equal(request.scene, 'bounce')
  assert.equal(request.params.width, 320)
  assert.equal(request.params.squash, 0.5)
  assert.equal(request.params.bounces, 3)
  assert.doesNotThrow(() => validateJob({ version: 1, ...request }))
})

test('buildRenderRequest leaves out what the output does not use', async () => {
  const { defaultValues, buildRenderRequest } = await load()
  const still = buildRenderRequest(schema, 'character', { ...defaultValues(schema, 'character'), output: 'png' })
  assert.equal(still.params.fps, undefined)
  assert.equal(typeof still.params.atSec, 'number')
  const video = buildRenderRequest(schema, 'character', { ...defaultValues(schema, 'character'), output: 'mp4' })
  assert.equal(video.params.atSec, undefined)
  assert.equal(video.params.fps, 24)
})

test('visibleFields hides the still time for video, the frame rate for a still, and toon shades for flat', async () => {
  const { visibleFields } = await load()
  const still = visibleFields(schema, 'character', { output: 'png', look: 'toon' })
  assert.ok(still.includes('atSec') && !still.includes('fps') && still.includes('shades'))
  const video = visibleFields(schema, 'character', { output: 'mp4', look: 'flat' })
  assert.ok(!video.includes('atSec') && video.includes('fps') && !video.includes('shades'))
  assert.ok(video.includes('action') && video.includes('turntable'))
})

test('statusBadge and isActive cover every render status', async () => {
  const { statusBadge, isActive } = await load()
  assert.deepEqual(statusBadge('done'), { className: 'badge badge-success', label: 'done' })
  assert.equal(statusBadge('flagged').className, 'badge badge-danger')
  assert.equal(statusBadge('failed').className, 'badge badge-danger')
  assert.equal(statusBadge('rendering').className, 'badge badge-warning')
  assert.equal(statusBadge('odd').className, 'badge badge-secondary')
  for (const status of ['queued', 'rendering', 'encoding', 'checking']) assert.equal(isActive(status), true)
  for (const status of ['done', 'flagged', 'failed', 'cancelled']) assert.equal(isActive(status), false)
})

test('renderSummary describes a render in a line', async () => {
  const { renderSummary } = await load()
  assert.equal(renderSummary({ scene: 'gone', params: { output: 'png', width: 64, height: 64, look: 'flat' } }, null), 'gone · PNG 64×64 · flat')
  assert.equal(renderSummary({ scene: 'title', params: { output: 'png', width: 640, height: 360, look: 'toon', atSec: 1 } }, schema), 'Title · PNG 640×360 · toon')
  assert.equal(renderSummary({ scene: 'bounce', params: { output: 'mp4', width: 320, height: 180, look: 'flat', fps: 24, durationSec: 4 } }, schema), 'Bouncing shape · MP4 320×180 · 4 s at 24 fps · flat', 'scene labels come from the schema')
})

test('applyProgress updates one render\'s progress from a socket event without a refetch', async () => {
  const { applyProgress } = await load()
  const renders = [{ id: 'a', status: 'rendering' }, { id: 'b', status: 'done' }]
  const next = applyProgress(renders, { id: 'a', status: 'rendering', progress: { done: 3, total: 10 } })
  assert.deepEqual(next[0], { id: 'a', status: 'rendering', progress: { done: 3, total: 10 } })
  assert.equal(next[1], renders[1])
  assert.equal(applyProgress(null, { id: 'a', progress: { done: 1, total: 2 } }), null)
})
