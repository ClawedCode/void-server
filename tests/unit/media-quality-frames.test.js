// Single-frame metrics, frame comparison and frame-sequence checks on synthetic frames.
const test = require('node:test')
const assert = require('node:assert/strict')
const { analyzeFrame, compareFrames, assessFrameSequence } = require('../../server/lib/media-quality')
const { fromFn, solid, rainbow, withSquare } = require('./helpers/frames')

const W = 64
const H = 64
const codes = (result) => result.issues.map(i => i.code)

test('analyzeFrame measures a black, a white and a grey gradient frame', () => {
  const black = analyzeFrame(solid(W, H, [0, 0, 0]))
  assert.equal(black.meanLuminance, 0)
  assert.equal(black.stdDev, 0)
  assert.equal(black.p99, 0)
  assert.equal(black.brightPixelRatio, 0)
  assert.equal(black.saturation, 0)
  assert.equal(black.hueDiversity, 0)
  assert.match(black.hash, /^[0-9a-f]{8}$/)

  const white = analyzeFrame(solid(W, H, [255, 255, 255]))
  assert.equal(white.meanLuminance, 255)
  assert.equal(white.p10, 255)
  assert.equal(white.brightPixelRatio, 1)
  assert.notEqual(white.hash, black.hash)

  const gradient = analyzeFrame(fromFn(256, 4, (x) => [x, x, x]))
  assert.ok(Math.abs(gradient.meanLuminance - 127.5) < 1)
  assert.ok(Math.abs(gradient.p50 - 127) <= 1)
  assert.ok(Math.abs(gradient.p10 - 25) <= 1)
  assert.ok(gradient.p99 >= 252)
  assert.ok(gradient.stdDev > 70 && gradient.stdDev < 76)
  assert.equal(gradient.saturation, 0)
  assert.equal(gradient.hueDiversity, 0)
})

test('analyzeFrame counts hue buckets and saturation', () => {
  const colourful = analyzeFrame(rainbow(180, 20))
  assert.equal(colourful.hueDiversity, 36)
  assert.ok(colourful.saturation > 0.8)
  const red = analyzeFrame(solid(W, H, [220, 20, 20]))
  assert.equal(red.hueDiversity, 1)
})

test('analyzeFrame rejects malformed frames', () => {
  assert.throws(() => analyzeFrame({ width: 4, height: 4, data: Buffer.alloc(10) }), /48 bytes/)
  assert.throws(() => analyzeFrame({ width: 0, height: 4, data: Buffer.alloc(0) }), /width/)
})

test('compareFrames reports mean difference and changed-pixel ratio', () => {
  const black = solid(W, H, [0, 0, 0])
  assert.deepEqual(compareFrames(black, black), { meanAbsoluteDifference: 0, changedPixelRatio: 0, maxDifference: 0 })
  const white = solid(W, H, [255, 255, 255])
  assert.deepEqual(compareFrames(black, white), { meanAbsoluteDifference: 255, changedPixelRatio: 1, maxDifference: 255 })
  const square = withSquare(black, 0, 0, 32, [255, 255, 255])
  const diff = compareFrames(black, square)
  assert.equal(diff.changedPixelRatio, 0.25)
  assert.equal(diff.meanAbsoluteDifference, 63.75)
  assert.throws(() => compareFrames(black, solid(32, 32, [0, 0, 0])), /same size/)
})

// A colourful background with a square moving across it, `count` frames
const moving = (count, step = 4) => {
  const bg = rainbow(W, H)
  return Array.from({ length: count }, (_, i) => withSquare(bg, (i * step) % W, 20, 12, [255, 255, 255]))
}

test('a moving square over a colourful background passes', () => {
  const result = assessFrameSequence(moving(8))
  assert.deepEqual(result, { passed: true, issues: [] })
})

test('black frames are flagged: first frame black, or more than half black', () => {
  const frames = moving(6)
  const firstBlack = assessFrameSequence([solid(W, H, [0, 0, 0]), ...frames])
  assert.ok(codes(firstBlack).includes('black_screen'))
  assert.equal(firstBlack.passed, false)

  const mostlyBlack = assessFrameSequence([...frames.slice(0, 2), ...Array(4).fill(solid(W, H, [2, 2, 2]))])
  assert.ok(codes(mostlyBlack).includes('black_screen'))

  const fewBlack = assessFrameSequence([...frames, solid(W, H, [0, 0, 0])])
  assert.ok(!codes(fewBlack).includes('black_screen'))
})

test('white or flat frames are blank_screen, not black_screen', () => {
  const white = assessFrameSequence(Array(4).fill(solid(W, H, [255, 255, 255])), { requireMotion: false })
  assert.deepEqual(codes(white), ['blank_screen'])
  const flat = assessFrameSequence(Array(4).fill(solid(W, H, [30, 120, 200])), { requireMotion: false })
  assert.deepEqual(codes(flat), ['blank_screen'])
})

test('a washed-out low-contrast sequence is low_contrast', () => {
  const frames = Array.from({ length: 6 }, (_, i) => fromFn(W, H, (x) => {
    const v = 120 + ((x + i * 4) % W) / 4
    return [v, v, v]
  }))
  const result = assessFrameSequence(frames)
  assert.deepEqual(codes(result), ['low_contrast'])
})

test('identical frames are a static_animation unless motion is not required', () => {
  const still = Array(5).fill(rainbow(W, H))
  const result = assessFrameSequence(still)
  assert.deepEqual(codes(result), ['static_animation'])
  assert.match(result.issues[0].message, /\w+ \w+/)
  assert.equal(assessFrameSequence(still, { requireMotion: false }).passed, true)

  // Only one frame differs: a single transition is not an animation
  const oneChange = [...Array(4).fill(rainbow(W, H)), rainbow(W, H, 10)]
  assert.ok(codes(assessFrameSequence(oneChange)).includes('static_animation'))

  // Compression-level noise (at most 2 levels) does not count as motion
  const noisy = Array.from({ length: 5 }, (_, i) => fromFn(W, H, (x, y) => {
    const v = 60 + ((x * 3 + y) % 120) + ((x + y + i) % 3)
    return [v, v, v]
  }))
  assert.ok(codes(assessFrameSequence(noisy)).includes('static_animation'))
})

test('loop closure is checked only when required', () => {
  const open = moving(8, 3)
  assert.equal(assessFrameSequence(open).passed, true)
  assert.deepEqual(codes(assessFrameSequence(open, { requireLoopClosure: true })), ['loop_seam'])

  const closed = [...moving(8, 8), moving(1)[0]]
  assert.equal(assessFrameSequence(closed, { requireLoopClosure: true }).passed, true)
})

test('assessFrameSequence needs at least one frame', () => {
  assert.throws(() => assessFrameSequence([]), /at least one frame/)
})
