// client/src/lib/renders.js: request body from the form, live-event merging and the quality summary.
const test = require('node:test')
const assert = require('node:assert/strict')
const { validateRenderInput } = require('../../server/lib/media-render/validate')

const load = () => import('../../client/src/lib/renders.js')

test('the default form builds a request the server accepts', async () => {
  const { DEFAULT_FORM, buildRenderRequest } = await load()
  const body = buildRenderRequest({ ...DEFAULT_FORM, code: 'function render() {}' })
  assert.deepEqual(body, { kind: 'canvas', code: 'function render() {}', width: 480, height: 270, fps: 30, format: 'mp4', seed: 1, durationSec: 4 })
  assert.equal(validateRenderInput(body).frames, 120)
})

test('png sends atSec instead of a duration; audio only goes with mp4 and webm', async () => {
  const { DEFAULT_FORM, buildRenderRequest } = await load()
  const png = buildRenderRequest({ ...DEFAULT_FORM, code: 'x', format: 'png', atSec: '1.5', audio: 'audio/a.wav' })
  assert.equal(png.atSec, 1.5)
  assert.equal(png.durationSec, undefined)
  assert.equal(png.audio, undefined)
  assert.ok(validateRenderInput(png))
  assert.equal(buildRenderRequest({ ...DEFAULT_FORM, code: 'x', audio: ' audio/a.wav ' }).audio, 'audio/a.wav')
  assert.equal(buildRenderRequest({ ...DEFAULT_FORM, code: 'x', format: 'gif', audio: 'a.wav' }).audio, undefined)
  // An empty seed is left to the server default
  assert.equal('seed' in buildRenderRequest({ ...DEFAULT_FORM, code: 'x', seed: '' }), false)
})

test('progress events add, update and remove renders', async () => {
  const { mergeRenderEvent } = await load()
  let list = [{ id: 'a', status: 'done' }]
  list = mergeRenderEvent(list, { id: 'b', status: 'queued', progress: 0 })
  assert.deepEqual(list.map(r => r.id), ['b', 'a'])
  list = mergeRenderEvent(list, { id: 'b', status: 'rendering', progress: 0.5 })
  assert.deepEqual(list[0], { id: 'b', status: 'rendering', progress: 0.5 })
  list = mergeRenderEvent(list, { id: 'a', deleted: true })
  assert.deepEqual(list.map(r => r.id), ['b'])
  assert.equal(mergeRenderEvent(list, null), list)
})

test('the quality summary lists flashing first, then sequence and score issues', async () => {
  const { qualitySummary } = await load()
  assert.equal(qualitySummary({ format: 'png', quality: null }), null)
  const summary = qualitySummary({
    flashSafe: false,
    quality: {
      flash: { passed: false, maxFlashesPerSecond: 10, worstWindow: { startSec: 0, endSec: 1 } },
      score: { score: 35, issues: ['Nearly greyscale: colours are washed out'] },
      sequence: { passed: false, issues: [{ code: 'black_screen', message: 'The first frame is black' }] }
    }
  })
  assert.equal(summary.score, 35)
  assert.equal(summary.flashSafe, false)
  assert.equal(summary.issues.length, 3)
  assert.match(summary.issues[0], /10 times a second between 0s and 1s/)
  assert.equal(summary.issues[1], 'The first frame is black')
})
