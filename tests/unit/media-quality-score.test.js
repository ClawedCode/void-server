// Quality score: metric aggregation over sampled frames and the 0-100 penalty/bonus scale.
const test = require('node:test')
const assert = require('node:assert/strict')
const { scoreFrames, computeQualityScore } = require('../../server/lib/media-quality')
const { fromFn, solid, rainbow, withSquare } = require('./helpers/frames')

const W = 64
const H = 64

// Earns no bonus and no penalty
const NEUTRAL = {
  blackWhiteRatio: 0,
  frozenRatio: 0,
  hueDiversity: 4,
  saturation: 0.3,
  motion: 1.5,
  brightnessRange: 80,
  meanLuminance: 120
}
// Earns every bonus
const GOOD = { ...NEUTRAL, hueDiversity: 12, saturation: 0.6, motion: 8, brightnessRange: 180 }

test('computeQualityScore: healthy metrics score 100 with no issues', () => {
  assert.deepEqual(computeQualityScore(NEUTRAL), { score: 100, issues: [] })
  assert.deepEqual(computeQualityScore(GOOD), { score: 100, issues: [] })
})

test('computeQualityScore: black/white frame penalties scale with the share of frames', () => {
  assert.equal(computeQualityScore({ ...NEUTRAL, blackWhiteRatio: 0.6 }).score, 20)
  assert.equal(computeQualityScore({ ...NEUTRAL, blackWhiteRatio: 0.3 }).score, 60)
  assert.equal(computeQualityScore({ ...NEUTRAL, blackWhiteRatio: 0.1 }).score, 85)
  const { issues } = computeQualityScore({ ...NEUTRAL, blackWhiteRatio: 0.6 })
  assert.equal(issues.length, 1)
  assert.match(issues[0], /black or white/)
})

test('computeQualityScore: frozen, greyscale, dim and subtle-motion penalties; never below 0', () => {
  assert.equal(computeQualityScore({ ...NEUTRAL, frozenRatio: 0.9 }).score, 50)
  assert.equal(computeQualityScore({ ...NEUTRAL, frozenRatio: 0.6 }).score, 75)
  assert.equal(computeQualityScore({ ...NEUTRAL, hueDiversity: 1, saturation: 0.02 }).score, 65)
  assert.equal(computeQualityScore({ ...NEUTRAL, hueDiversity: 3 }).score, 90)
  assert.equal(computeQualityScore({ ...NEUTRAL, motion: 0.4 }).score, 90)
  assert.equal(computeQualityScore({ ...NEUTRAL, meanLuminance: 15 }).score, 90)
  assert.equal(computeQualityScore({ ...NEUTRAL, meanLuminance: 235 }).score, 90)
  // Bonuses offset a small penalty, but the score stays capped at 100
  assert.equal(computeQualityScore({ ...GOOD, meanLuminance: 15 }).score, 100)
  const worst = computeQualityScore({
    blackWhiteRatio: 1, frozenRatio: 1, hueDiversity: 0, saturation: 0, motion: 0, brightnessRange: 0, meanLuminance: 0
  })
  assert.equal(worst.score, 0)
  assert.ok(worst.issues.length >= 4)
})

test('scoreFrames: a colourful moving sequence scores high', () => {
  const frames = Array.from({ length: 12 }, (_, i) => withSquare(rainbow(W, H, i * 3), (i * 5) % W, 20, 14, [255, 255, 255]))
  const result = scoreFrames(frames)
  assert.ok(result.score >= 90, `score ${result.score}: ${result.issues.join('; ')}`)
  assert.equal(result.metrics.blackWhiteRatio, 0)
  assert.ok(result.metrics.hueDiversity > 20)
})

test('scoreFrames: black frames and frozen greyscale frames score low', () => {
  const black = scoreFrames(Array(12).fill(solid(W, H, [0, 0, 0])))
  assert.ok(black.score <= 20, `score ${black.score}`)
  assert.equal(black.metrics.blackWhiteRatio, 1)
  assert.equal(black.metrics.frozenRatio, 1)

  const grey = fromFn(W, H, (x) => [x * 4, x * 4, x * 4])
  const frozen = scoreFrames(Array(12).fill(grey))
  assert.ok(frozen.score <= 50, `score ${frozen.score}`)
  assert.ok(frozen.issues.some(i => /frozen|static/i.test(i)))
})

test('scoreFrames needs at least one frame', () => {
  assert.throws(() => scoreFrames([]), /at least one frame/)
})
