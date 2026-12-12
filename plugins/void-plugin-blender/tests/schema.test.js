// The render request and job-file validator (server/schema.js), driven by the same schema.json and the same
// cases (support/job-cases.json) as the Python validator the studio script runs.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const cases = require('./support/job-cases.json')
const { SCHEMA, validateJob, parseRenderRequest, frameCount, publicScenes } = require('../server/schema')

for (const { name, job, expect } of cases.valid) {
  test(`accepts: ${name}`, () => {
    const out = validateJob(job)
    assert.equal(out.scene, job.scene)
    for (const [key, value] of Object.entries(expect)) assert.deepEqual(out.params[key], value, key)
    // Every parameter of the scene is filled in, and nothing else
    const keys = [...Object.keys(SCHEMA.common), ...Object.keys(SCHEMA.scenes[job.scene].params)].sort()
    assert.deepEqual(Object.keys(out.params).sort(), keys)
  })
}

for (const { name, job } of cases.invalid) {
  test(`refuses: ${name}`, () => {
    assert.throws(() => validateJob(job), (err) => err.status === 400 && typeof err.message === 'string')
  })
}

test('refuses numbers JSON cannot carry and values of other types', () => {
  for (const width of [NaN, Infinity, -Infinity, 640n, null, undefined, () => 640, { valueOf: () => 640 }]) {
    assert.throws(() => validateJob({ version: 1, scene: 'bounce', params: { width } }), (err) => err.status === 400, String(width))
  }
})

test('the output holds fresh plain objects, never the input', () => {
  const params = { width: 320 }
  const out = validateJob({ version: 1, scene: 'bounce', params })
  assert.notEqual(out.params, params)
  assert.equal(Object.getPrototypeOf(out.params), Object.prototype)
})

test('parseRenderRequest takes { scene, params } only and adds the schema version', () => {
  assert.deepEqual(parseRenderRequest({ scene: 'title', params: { text: 'Hey' } }).params.text, 'Hey')
  assert.equal(parseRenderRequest({ scene: 'title' }).version, SCHEMA.version)
  assert.throws(() => parseRenderRequest({ scene: 'title', version: 1 }), (err) => err.status === 400)
  assert.throws(() => parseRenderRequest(null), (err) => err.status === 400)
  assert.throws(() => parseRenderRequest('title'), (err) => err.status === 400)
})

test('frameCount rounds fps x duration', () => {
  assert.equal(frameCount({ fps: 24, durationSec: 4 }), 96)
  assert.equal(frameCount({ fps: 30, durationSec: 10 }), 300)
  assert.equal(frameCount({ fps: 7, durationSec: 1.5 }), 11)
})

test('publicScenes lists each scene with its parameters, for the form', () => {
  const view = publicScenes()
  assert.deepEqual(Object.keys(view.scenes).sort(), ['bounce', 'character', 'title'])
  assert.equal(view.common.width.max, 1920)
  assert.equal(view.scenes.title.params.text.type, 'text')
  assert.equal(view.limits.maxPixels, 1920 * 1080)
})
