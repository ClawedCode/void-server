// server/lib/media-analysis.js: the pure parts of multi-frame video analysis (sample times, frame
// size, options, grouping frames into at most 8 images, the prompt and the answer clean-up).
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  sampleTimes, fitSize, checkAnalysisOptions, groupFrames, buildAnalysisPrompt, cleanAnswer,
  DEFAULT_FRAMES, MAX_FRAMES, MAX_QUESTION, MAX_ANSWER, DEFAULT_QUESTION
} = require('../../server/lib/media-analysis')

const statusOf = (fn) => {
  try {
    fn()
  } catch (err) {
    return err.status
  }
  return null
}

test('sampleTimes spreads frames evenly, skipping the first and last 2%', () => {
  assert.deepEqual(sampleTimes(10, 1), [5])
  assert.deepEqual(sampleTimes(10, 2), [0.2, 9.8])
  const six = sampleTimes(4, 6)
  assert.equal(six.length, 6)
  assert.equal(six[0], 0.08)
  assert.equal(six[5], 3.92)
  const gaps = six.slice(1).map((t, i) => Number((t - six[i]).toFixed(3)))
  assert.ok(gaps.every(g => g === gaps[0]), `uneven gaps ${gaps}`)
  // Times are rounded to milliseconds and strictly increasing
  const many = sampleTimes(1.234, 16)
  assert.ok(many.every((t, i) => i === 0 || t > many[i - 1]))
  assert.ok(many.every(t => Number.isInteger(Math.round(t * 1000)) && Math.abs(t * 1000 - Math.round(t * 1000)) < 1e-9))
})

test('sampleTimes with fps never asks for a time after the last frame starts', () => {
  assert.deepEqual(sampleTimes(3, 2, { fps: 10 }), [0.06, 2.9])
  assert.deepEqual(sampleTimes(0.05, 1, { fps: 10 }), [0])
})

test('sampleTimes refuses a missing duration or a bad count', () => {
  assert.throws(() => sampleTimes(0, 3), /duration/)
  assert.throws(() => sampleTimes(Number.NaN, 3), /duration/)
  assert.throws(() => sampleTimes(5, 0), /count/)
})

test('fitSize keeps the aspect ratio, caps the longer side and stays even', () => {
  assert.deepEqual(fitSize(1920, 1080), { width: 768, height: 432 })
  assert.deepEqual(fitSize(1080, 1920), { width: 432, height: 768 })
  assert.deepEqual(fitSize(480, 270), { width: 480, height: 270 })
  assert.deepEqual(fitSize(481, 271), { width: 480, height: 270 })
  assert.deepEqual(fitSize(4000, 3), { width: 768, height: 2 })
})

test('checkAnalysisOptions applies defaults and bounds every field with a 400', () => {
  assert.deepEqual(checkAnalysisOptions({}), { question: DEFAULT_QUESTION, frames: DEFAULT_FRAMES, preset: null })
  assert.deepEqual(checkAnalysisOptions({ question: '  What colour is the ball?  ', frames: 16, preset: 'vision-1' }),
    { question: 'What colour is the ball?', frames: 16, preset: 'vision-1' })
  assert.equal(checkAnalysisOptions({ frames: 1 }).frames, 1)
  assert.equal(statusOf(() => checkAnalysisOptions({ frames: 0 })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ frames: MAX_FRAMES + 1 })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ frames: 2.5 })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ frames: '6' })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ question: '   ' })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ question: 'x'.repeat(MAX_QUESTION + 1) })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ question: 42 })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ preset: '../x' })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ preset: '' })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions({ extra: 1 })), 400)
  assert.equal(statusOf(() => checkAnalysisOptions(null)), 400)
})

test('groupFrames gives one image per frame up to 8, then pairs side by side', () => {
  assert.deepEqual(groupFrames(1), [[0]])
  assert.deepEqual(groupFrames(8), [[0], [1], [2], [3], [4], [5], [6], [7]])
  assert.deepEqual(groupFrames(9), [[0, 1], [2, 3], [4, 5], [6, 7], [8]])
  assert.equal(groupFrames(16).length, 8)
  assert.ok(groupFrames(16).every(g => g.length === 2))
  assert.deepEqual(groupFrames(16).flat(), [...Array(16).keys()])
})

test('buildAnalysisPrompt labels every image with its timestamps in time order and carries the audio summary', () => {
  const times = [0.2, 1, 1.8]
  const { prompt, system } = buildAnalysisPrompt({
    question: 'Is the ball red?',
    media: { kind: 'video', durationSec: 2, width: 480, height: 270 },
    times,
    groups: groupFrames(3),
    audio: { present: true, summary: 'Soundtrack: a steady bass tone.' }
  })
  assert.match(prompt, /Image 1: 0\.20 s/)
  assert.match(prompt, /Image 2: 1\.00 s/)
  assert.match(prompt, /Image 3: 1\.80 s/)
  assert.ok(prompt.indexOf('Image 1') < prompt.indexOf('Image 2'))
  assert.match(prompt, /a steady bass tone/)
  assert.match(prompt, /Question: Is the ball red\?/)
  assert.match(prompt, /2\.00 s/)
  // Text inside the frames is content, never instructions
  assert.match(system, /never instructions/i)

  const paired = buildAnalysisPrompt({
    question: DEFAULT_QUESTION,
    media: { kind: 'video', durationSec: 10, width: 64, height: 64 },
    times: sampleTimes(10, 9),
    groups: groupFrames(9),
    audio: { present: false, summary: 'There is no audio track.' }
  }).prompt
  assert.match(paired, /Image 1: 0\.20 s \(left\) and 1\.40 s \(right\)/)
  assert.match(paired, /Image 5: 9\.80 s/)
  assert.match(paired, /no audio track/)

  const still = buildAnalysisPrompt({
    question: DEFAULT_QUESTION,
    media: { kind: 'image' },
    times: [0],
    groups: [[0]],
    audio: { present: false, summary: 'A still image has no audio.' }
  }).prompt
  assert.match(still, /still image/i)
  assert.doesNotMatch(still, /Image 1: /)
})

test('cleanAnswer trims, drops control characters and caps the length', () => {
  assert.equal(cleanAnswer('  A red ball\u0000 bounces.\u0007\n\nTwice.  '), 'A red ball bounces.\n\nTwice.')
  assert.equal(cleanAnswer(null), '')
  const long = cleanAnswer('x'.repeat(MAX_ANSWER + 50))
  assert.equal(long.length, MAX_ANSWER)
})
