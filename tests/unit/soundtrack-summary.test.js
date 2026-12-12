// server/lib/audio/soundtrack-summary.js: a short text summary of a soundtrack analysis, for a model
// that cannot hear: level, peak, silence, strongest bands, loudest moments and a coarse timeline.
const test = require('node:test')
const assert = require('node:assert/strict')
const { analyzeSamples } = require('../../server/lib/audio/soundtrack-analysis')
const { summarizeSoundtrack } = require('../../server/lib/audio/soundtrack-summary')

const RATE = 22050

const sine = (hz, seconds, amp) => {
  const out = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE)
  return out
}

const concat = (...parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

test('a silent track says so', () => {
  const summary = summarizeSoundtrack(analyzeSamples(new Float32Array(RATE * 2), RATE))
  assert.equal(summary.present, true)
  assert.equal(summary.silentFraction, 1)
  assert.equal(summary.peakDb, null)
  assert.deepEqual(summary.dominantBands, [])
  assert.match(summary.summary, /silent/i)
})

test('silence then a bass tone: half silent, bass dominant, loudest in the second half', () => {
  const samples = concat(new Float32Array(RATE * 2), sine(120, 2, 0.5))
  const summary = summarizeSoundtrack(analyzeSamples(samples, RATE))
  assert.ok(Math.abs(summary.durationSec - 4) < 0.01)
  assert.ok(summary.silentFraction > 0.4 && summary.silentFraction < 0.6, `silent ${summary.silentFraction}`)
  assert.equal(summary.dominantBands[0], 'Bass')
  assert.ok(summary.peakDb > -7 && summary.peakDb < -5, `peak ${summary.peakDb}`)
  assert.ok(summary.loudestAt.length >= 1 && summary.loudestAt.every(t => t >= 2), `loudest ${summary.loudestAt}`)
  // Timeline: quiet segments first, loud ones last
  assert.equal(summary.timeline.length, 8)
  assert.ok(summary.timeline[0].db <= -59)
  assert.ok(summary.timeline[7].db > -15)
  assert.match(summary.summary, /4\.0 s/)
  assert.match(summary.summary, /Bass/)
  assert.match(summary.summary, /silent/i)
})

test('a short loud high tone: no silence, presence or air band', () => {
  const summary = summarizeSoundtrack(analyzeSamples(sine(4000, 1, 0.9), RATE))
  assert.ok(summary.silentFraction < 0.1)
  assert.equal(summary.dominantBands[0], 'Presence')
  assert.ok(summary.meanLevelDb > -10)
})
