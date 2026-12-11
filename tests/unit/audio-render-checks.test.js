// server/lib/audio-render/checks.js: checks of a rendered track on synthetic signals: silence (whole,
// mostly, leading, trailing), clipping, DC offset, invalid samples, and the loudness statistics.
const test = require('node:test')
const assert = require('node:assert/strict')
const { checkRenderedAudio, THRESHOLDS } = require('../../server/lib/audio-render/checks')

const RATE = 8000

const sine = (seconds, { amplitude = 0.5, hz = 440, offset = 0 } = {}) =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => offset + amplitude * Math.sin((2 * Math.PI * hz * i) / RATE))
const silence = (seconds) => new Float32Array(Math.round(seconds * RATE))
const concat = (...parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}
const issueCodes = (result) => result.issues.map(i => i.code).sort()

test('a normal tone passes with sensible statistics', () => {
  const tone = sine(4)
  const result = checkRenderedAudio([tone, tone], RATE)
  assert.equal(result.ok, true)
  assert.deepEqual(result.issues, [])
  const { stats } = result
  assert.equal(stats.channels, 2)
  assert.equal(stats.sampleRate, RATE)
  assert.equal(stats.durationSec, 4)
  assert.ok(Math.abs(stats.peakDbfs - -6.02) < 0.1, `peak ${stats.peakDbfs}`)
  assert.ok(Math.abs(stats.rmsDbfs - -9.03) < 0.1, `rms ${stats.rmsDbfs}`)
  // Gated loudness of a stereo -9 dBFS tone: channel powers add (+3 dB), minus the 0.691 dB offset
  assert.ok(Math.abs(stats.loudnessDb - (-9.03 + 3.01 - 0.691)) < 0.2, `loudness ${stats.loudnessDb}`)
  assert.equal(stats.clippedFraction, 0)
  assert.ok(Math.abs(stats.dcOffset) < 0.001)
  assert.equal(stats.silentFraction, 0)
  assert.equal(stats.leadingSilenceSec, 0)
  assert.equal(stats.trailingSilenceSec, 0)
})

test('a silent render is one issue, with null levels', () => {
  const result = checkRenderedAudio([silence(3)], RATE)
  assert.equal(result.ok, false)
  assert.deepEqual(issueCodes(result), ['silent'])
  assert.equal(result.stats.peakDbfs, null)
  assert.equal(result.stats.loudnessDb, null)
  assert.equal(result.stats.silentFraction, 1)
})

test('mostly silent, and long leading and trailing silence', () => {
  const mostly = checkRenderedAudio([concat(silence(2.5), sine(1), silence(2.5))], RATE)
  assert.deepEqual(issueCodes(mostly), ['leading-silence', 'mostly-silent', 'trailing-silence'])
  assert.ok(Math.abs(mostly.stats.leadingSilenceSec - 2.5) < 0.06)
  assert.ok(Math.abs(mostly.stats.trailingSilenceSec - 2.5) < 0.06)
  assert.match(mostly.issues.find(i => i.code === 'leading-silence').message, /2\.5 s/)

  const short = checkRenderedAudio([concat(silence(1), sine(4), silence(1))], RATE)
  assert.equal(short.ok, true, 'a second of silence either side is fine')

  // Very quiet but not silent (-80 dBFS) counts as silence
  const quiet = checkRenderedAudio([concat(sine(1), sine(3, { amplitude: 0.0001 }))], RATE)
  assert.deepEqual(issueCodes(quiet), ['mostly-silent', 'trailing-silence'])
})

test('clipping: samples at or past full scale', () => {
  const clipped = sine(2, { amplitude: 1.6 })
  const result = checkRenderedAudio([clipped], RATE)
  assert.deepEqual(issueCodes(result), ['clipping'])
  assert.ok(result.stats.clippedFraction > 0.3)
  assert.match(result.issues[0].message, /%/)
  // A handful of full-scale samples stays under the threshold
  const few = sine(2)
  few[100] = 1
  few[200] = -1
  assert.equal(checkRenderedAudio([few], RATE).ok, true)
  assert.ok(THRESHOLDS.clippedFraction > 2 / few.length)
})

test('DC offset', () => {
  const result = checkRenderedAudio([sine(2, { amplitude: 0.3, offset: 0.1 })], RATE)
  assert.deepEqual(issueCodes(result), ['dc-offset'])
  assert.ok(Math.abs(result.stats.dcOffset - 0.1) < 0.005)
})

test('NaN and infinite samples are reported and left out of the statistics', () => {
  const tone = sine(2)
  tone[10] = NaN
  tone[20] = Infinity
  const result = checkRenderedAudio([tone], RATE)
  assert.deepEqual(issueCodes(result), ['invalid-samples'])
  assert.equal(result.stats.nonFiniteSamples, 2)
  assert.ok(Number.isFinite(result.stats.rmsDbfs))
})

test('script errors raised while rendering are reported as issues', () => {
  const result = checkRenderedAudio([sine(2)], RATE, { pageErrors: [{ message: 'boom', line: 3 }] })
  assert.deepEqual(issueCodes(result), ['script-error'])
  assert.match(result.issues[0].message, /line 3: boom/)
})
