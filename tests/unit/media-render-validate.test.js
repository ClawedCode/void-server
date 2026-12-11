// Render input validation: strict types, bounds and per-format rules.
const test = require('node:test')
const assert = require('node:assert/strict')
const { validateRenderInput, LIMITS } = require('../../server/lib/media-render/validate')

const base = { kind: 'canvas', code: 'function render(ctx) {}', width: 32, height: 32, fps: 10, durationSec: 1, format: 'mp4' }

const rejects = (input, pattern) => {
  assert.throws(() => validateRenderInput(input), (err) => {
    assert.equal(err.status, 400)
    if (pattern) assert.match(err.message, pattern)
    return true
  })
}

test('a valid request is normalized with its frame count and defaults', () => {
  const out = validateRenderInput(base)
  assert.deepEqual(out, {
    kind: 'canvas', code: base.code, width: 32, height: 32, fps: 10, durationSec: 1,
    format: 'mp4', frames: 10, seed: 1, audio: null, atSec: null
  })
  assert.equal(validateRenderInput({ ...base, seed: 42 }).seed, 42)
  assert.equal(validateRenderInput({ ...base, durationSec: 0.5, fps: 30 }).frames, 15)
})

test('kind, format and code are required and checked', () => {
  rejects({ ...base, kind: 'svg' }, /kind/)
  rejects({ ...base, kind: undefined }, /kind/)
  rejects({ ...base, format: 'avi' }, /format/)
  rejects({ ...base, code: '' }, /code/)
  rejects({ ...base, code: '   ' }, /code/)
  rejects({ ...base, code: 42 }, /code/)
  rejects({ ...base, code: 'x'.repeat(LIMITS.maxCodeBytes + 1) }, /code/)
  assert.ok(validateRenderInput({ ...base, code: 'x'.repeat(LIMITS.maxCodeBytes) }))
  // Bytes, not characters
  rejects({ ...base, code: 'é'.repeat(LIMITS.maxCodeBytes / 2 + 1) }, /code/)
})

test('size, frame rate, duration and frame count stay inside the bounds', () => {
  for (const width of [15, 1921, 32.5, '32', null, Number.NaN]) rejects({ ...base, width }, /width/)
  for (const height of [15, 1921]) rejects({ ...base, height }, /height/)
  assert.equal(validateRenderInput({ ...base, width: 16, height: 1920 }).height, 1920)
  for (const fps of [0, 61, 2.5]) rejects({ ...base, fps }, /fps/)
  for (const durationSec of [0, -1, 60.5, '1', Infinity]) rejects({ ...base, durationSec }, /duration/)
  // 60 s at 60 fps is exactly the frame cap
  assert.equal(validateRenderInput({ ...base, fps: 60, durationSec: 60 }).frames, LIMITS.maxFrames)
  // A video needs at least 2 frames for the quality checks
  rejects({ ...base, fps: 1, durationSec: 1 }, /at least 2 frames/)
})

test('unknown fields are refused', () => {
  rejects({ ...base, widht: 64 }, /widht/)
  rejects(null, /object/)
  rejects([base], /object/)
})

test('seed is a 32-bit unsigned integer', () => {
  for (const seed of [-1, 2 ** 32, 1.5, '7']) rejects({ ...base, seed }, /seed/)
  assert.equal(validateRenderInput({ ...base, seed: 0 }).seed, 0)
})

test('png renders one frame at atSec and needs no duration', () => {
  const png = validateRenderInput({ kind: 'glsl', code: 'void main() {}', width: 64, height: 48, fps: 30, format: 'png', atSec: 1.5 })
  assert.equal(png.frames, 1)
  assert.equal(png.atSec, 1.5)
  assert.equal(png.durationSec, null)
  assert.equal(validateRenderInput({ ...base, format: 'png', durationSec: undefined }).atSec, 0)
  for (const atSec of [-0.1, 61, '1']) rejects({ ...base, format: 'png', atSec }, /atSec/)
  rejects({ ...base, atSec: 1 }, /atSec.*png/)
})

test('audio is a path string and only for mp4 and webm', () => {
  assert.equal(validateRenderInput({ ...base, audio: 'audio/library/a.wav' }).audio, 'audio/library/a.wav')
  assert.equal(validateRenderInput({ ...base, format: 'webm', audio: 'a.wav' }).audio, 'a.wav')
  rejects({ ...base, format: 'gif', audio: 'a.wav' }, /audio/)
  rejects({ ...base, format: 'png', audio: 'a.wav' }, /audio/)
  rejects({ ...base, audio: '' }, /audio/)
  rejects({ ...base, audio: 5 }, /audio/)
})

test('gif frame rate is capped where browsers still honour the frame delay', () => {
  rejects({ ...base, format: 'gif', fps: 60 }, /gif/i)
  assert.equal(validateRenderInput({ ...base, format: 'gif', fps: 50 }).fps, 50)
})
