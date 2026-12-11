// Photosensitive flash detection (WCAG 2.3.1 general and red flash thresholds) on synthetic frames.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createFlashAnalyzer } = require('../../server/lib/media-quality')
const { fromFn, solid, greyForLuminance } = require('./helpers/frames')

const W = 64
const H = 64
const BLACK = [0, 0, 0]
const WHITE = [255, 255, 255]
const RED = [255, 0, 0]

const run = (frames, { fps = 30, loop = true } = {}) => {
  const analyzer = createFlashAnalyzer({ width: frames[0].width, height: frames[0].height, fps })
  frames.forEach(f => analyzer.addFrame(f))
  return analyzer.finish({ loop })
}

const sequence = (count, colorAt) => Array.from({ length: count }, (_, i) => solid(W, H, colorAt(i)))

test('full-frame black/white alternation at 30 fps fails', () => {
  const result = run(sequence(60, i => (i % 2 ? WHITE : BLACK)))
  assert.equal(result.passed, false)
  assert.ok(result.maxFlashesPerSecond > 10, `got ${result.maxFlashesPerSecond}`)
  assert.equal(result.flashingAreaRatio, 1)
  assert.equal(result.decodedFrames, 60)
  assert.equal(result.fps, 30)
  assert.ok(Math.abs(result.worstWindow.endSec - result.worstWindow.startSec - 1) < 1e-9)
})

test('slow 2 Hz flashing passes', () => {
  // 2 white/black cycles a second: 4 transitions, 2 flashes per second
  const result = run(sequence(90, i => (Math.floor(i / 7.5) % 2 ? WHITE : BLACK)))
  assert.equal(result.passed, true)
  assert.ok(result.maxFlashesPerSecond > 1 && result.maxFlashesPerSecond <= 3, `got ${result.maxFlashesPerSecond}`)
})

test('steady and smoothly changing frames have no flashes', () => {
  // One slow fade up is a single transition (half a flash)
  const result = run(sequence(60, i => greyForLuminance(i / 59)), { loop: false })
  assert.equal(result.passed, true)
  assert.equal(result.maxFlashesPerSecond, 0.5)
  const still = run(sequence(30, () => [40, 90, 200]))
  assert.equal(still.maxFlashesPerSecond, 0)
  assert.equal(still.worstWindow, null)
})

test('red/black flashing fails as both a general and a red flash', () => {
  const result = run(sequence(60, i => (i % 2 ? RED : BLACK)))
  assert.equal(result.passed, false)
  assert.ok(result.maxRedFlashesPerSecond > 3)
  assert.ok(result.maxFlashesPerSecond > 3)
})

test('red flashing against a grey of equal luminance fails on the red threshold alone', () => {
  const grey = greyForLuminance(0.2126)
  const result = run(sequence(60, i => (i % 2 ? RED : grey)))
  assert.equal(result.maxFlashesPerSecond, 0)
  assert.ok(result.maxRedFlashesPerSecond > 3)
  assert.equal(result.passed, false)
})

test('desaturated red-ish flicker is not a red flash', () => {
  const result = run(sequence(60, i => (i % 2 ? [200, 120, 120] : greyForLuminance(0.3))))
  assert.equal(result.maxRedFlashesPerSecond, 0)
})

test('fast flashing over less than 25% of the frame passes; over half the frame fails', () => {
  // 3x3 of the 8x8 cells (14%) flash at 15 Hz
  const small = Array.from({ length: 60 }, (_, i) =>
    fromFn(W, H, (x, y) => (x < 24 && y < 24 && i % 2 ? WHITE : BLACK)))
  const smallResult = run(small)
  assert.equal(smallResult.passed, true)
  assert.ok(smallResult.maxFlashesPerSecond > 3)
  assert.ok(smallResult.flashingAreaRatio > 0.1 && smallResult.flashingAreaRatio < 0.25)

  const half = Array.from({ length: 60 }, (_, i) => fromFn(W, H, (x) => (x < 32 && i % 2 ? WHITE : BLACK)))
  const halfResult = run(half)
  assert.equal(halfResult.passed, false)
  assert.equal(halfResult.flashingAreaRatio, 0.5)
})

test('slow ramps that cross the threshold over several frames still count', () => {
  // Luminance 0.1 -> 0.4 -> 0.1 in steps of 0.075 (below the 0.1 threshold per frame), period 8 frames
  const level = (i) => { const p = i % 8; return 0.1 + 0.075 * (p <= 4 ? p : 8 - p) }
  const result = run(sequence(90, i => greyForLuminance(level(i))))
  assert.equal(result.passed, false)
  assert.ok(result.maxFlashesPerSecond > 3)
})

test('flicker between bright levels (darker state above 0.8) is not a flash', () => {
  const result = run(sequence(60, i => greyForLuminance(i % 2 ? 1 : 0.82)))
  assert.equal(result.maxFlashesPerSecond, 0)
  assert.equal(result.passed, true)
})

test('the loop seam is checked when the clip loops', () => {
  // 3 s: two short bursts at the start and the end, each safe alone, unsafe together across the seam
  const colorAt = (i) => {
    if (i < 15) return Math.floor(i / 3) % 2 ? WHITE : BLACK
    if (i >= 75) return Math.floor((i - 75) / 3) % 2 ? BLACK : WHITE
    return BLACK
  }
  const frames = sequence(90, colorAt)
  const once = run(frames, { loop: false })
  assert.equal(once.passed, true)
  const looped = run(frames, { loop: true })
  assert.equal(looped.passed, false)
  assert.ok(looped.worstWindow.endSec > 3, 'the worst window spans the seam')
})

test('bad input is refused with clear errors', () => {
  assert.throws(() => createFlashAnalyzer({ width: 0, height: 64, fps: 30 }), /width/)
  assert.throws(() => createFlashAnalyzer({ width: 64, height: 4, fps: 30 }), /height/)
  assert.throws(() => createFlashAnalyzer({ width: 64, height: 64, fps: 0 }), /fps/)
  assert.throws(() => createFlashAnalyzer({ width: 64, height: 64, fps: NaN }), /fps/)
  const analyzer = createFlashAnalyzer({ width: W, height: H, fps: 30 })
  assert.throws(() => analyzer.addFrame(solid(32, 32, BLACK)), /64x64/)
  analyzer.addFrame(solid(W, H, BLACK))
  assert.throws(() => analyzer.finish(), /at least 2 frames/)
})
