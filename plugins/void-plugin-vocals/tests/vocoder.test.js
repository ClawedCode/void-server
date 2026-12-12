// The channel vocoder on synthetic signals: band layout, a sine modulator lighting up only its own band, silence
// staying silent, the peak limit, determinism, dry/wet mix, formant shift and option bounds.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const { parseVocoderOptions, bandCenters, filterBank, filterBand, vocode, normalize, LIMITS } = require('../server/vocoder')

const SR = 16000

const sine = (freq, seconds, amp = 0.5) => {
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR)
  return out
}

// Deterministic white noise in [-amp, amp]
const noise = (seconds, amp = 0.5, seed = 7) => {
  let state = seed
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0
    out[i] = amp * ((state / 4294967296) * 2 - 1)
  }
  return out
}

const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)

// Energy of each band of the same filter bank (the first 0.1 s skipped: filters settling)
const bandEnergies = (signal, bands) => filterBank(bands, SR).map((coeffs) => {
  const filtered = filterBand(signal, coeffs)
  let sum = 0
  for (let i = Math.round(0.1 * SR); i < filtered.length; i++) sum += filtered[i] * filtered[i]
  return sum
})

const argmax = (values) => values.indexOf(Math.max(...values))

test('band centres are log-spaced, ascending and below Nyquist', () => {
  const centers = bandCenters(16, SR)
  assert.equal(centers.length, 16)
  for (let i = 1; i < centers.length; i++) assert.ok(centers[i] > centers[i - 1])
  assert.ok(centers[0] >= 80)
  assert.ok(centers[15] < SR / 2)
  const ratio = centers[1] / centers[0]
  assert.ok(Math.abs(centers[9] / centers[8] - ratio) < 1e-9, 'constant ratio between neighbours')
  // A low sample rate pulls the top band down under Nyquist
  assert.ok(bandCenters(16, 8000)[15] < 4000)
})

test('a sine modulator puts energy only in its own band', async () => {
  const bands = 16
  const centers = bandCenters(bands, SR)
  for (const k of [3, 8, 12]) {
    const out = await vocode({ modulator: sine(centers[k], 0.6), carrier: noise(0.6), sampleRate: SR, bands, mix: 1 })
    const energy = bandEnergies(out, bands)
    assert.equal(argmax(energy), k, `band ${k} is the loudest`)
    energy.forEach((e, i) => {
      if (Math.abs(i - k) >= 3) assert.ok(e < energy[k] * 0.01, `band ${i} holds ${(100 * e / energy[k]).toFixed(2)}% of band ${k}`)
    })
  }
})

test('silence in is silence out, whatever the carrier', async () => {
  const out = await vocode({ modulator: new Float32Array(SR / 2), carrier: noise(0.5, 1), sampleRate: SR, mix: 0.5 })
  assert.equal(out.length, SR / 2)
  assert.ok(out.every(v => v === 0))
})

test('the output never clips: it is normalised to the peak limit', async () => {
  const square = new Float32Array(SR).map((_, i) => (Math.sin((2 * Math.PI * 300 * i) / SR) >= 0 ? 1 : -1))
  const loudCarrier = noise(1, 4)
  for (const peakDb of [-0.1, -1, -6]) {
    const out = await vocode({ modulator: square, carrier: loudCarrier, sampleRate: SR, mix: 0.5, peakDb })
    const limit = 10 ** (peakDb / 20)
    assert.ok(peak(out) <= limit + 1e-6, `peak ${peak(out)} within ${limit}`)
    assert.ok(peak(out) > limit * 0.99, 'normalised up to the limit')
    assert.ok(out.every(Number.isFinite))
  }
})

test('the vocoder is deterministic', async () => {
  const input = { modulator: sine(440, 0.3), carrier: noise(0.3), sampleRate: SR, bands: 24, formantShift: 3, mix: 0.8 }
  const a = await vocode(input)
  const b = await vocode(input)
  assert.deepEqual(a, b)
})

test('mix 0 is the dry modulator, normalised', async () => {
  const modulator = sine(523, 0.3, 0.2)
  const out = await vocode({ modulator, carrier: noise(0.3), sampleRate: SR, mix: 0, peakDb: -1 })
  const expected = normalize(modulator, -1)
  for (let i = 0; i < out.length; i += 97) assert.ok(Math.abs(out[i] - expected[i]) < 1e-6)
})

test('formant shift moves the energy up or down the bands', async () => {
  const bands = 16
  const centers = bandCenters(bands, SR)
  const k = 6
  const up = bandEnergies(await vocode({ modulator: sine(centers[k], 0.6), carrier: noise(0.6), sampleRate: SR, bands, mix: 1, formantShift: 12 }), bands)
  const down = bandEnergies(await vocode({ modulator: sine(centers[k], 0.6), carrier: noise(0.6), sampleRate: SR, bands, mix: 1, formantShift: -12 }), bands)
  assert.ok(argmax(up) >= k + 2, `shift up lands in band ${argmax(up)}`)
  assert.ok(argmax(down) <= k - 2, `shift down lands in band ${argmax(down)}`)
})

test('non-finite input samples count as silence', async () => {
  const modulator = sine(440, 0.2)
  modulator[10] = NaN
  modulator[20] = Infinity
  const out = await vocode({ modulator, carrier: noise(0.2), sampleRate: SR })
  assert.ok(out.every(Number.isFinite))
})

test('normalize leaves silence alone and never boosts past the limit', () => {
  assert.deepEqual(normalize(new Float32Array(4), -1), new Float32Array(4))
  const out = normalize(new Float32Array([0.1, -0.4, 0.2]), -6)
  assert.ok(Math.abs(Math.abs(out[1]) - 10 ** (-6 / 20)) < 1e-6)
})

test('vocoder options: defaults, bounds and unknown keys', () => {
  assert.deepEqual(parseVocoderOptions(undefined), { bands: 16, formantShift: 0, mix: 1, peakDb: -1 })
  assert.deepEqual(parseVocoderOptions({ bands: 32, formantShift: -12, mix: 0, peakDb: -24 }), { bands: 32, formantShift: -12, mix: 0, peakDb: -24 })
  for (const bad of [{ bands: LIMITS.bands.max + 1 }, { bands: 7 }, { bands: 12.5 }, { formantShift: 13 }, { mix: 1.5 }, { peakDb: 0 }, { peakDb: -30 }, { bands: '16' }, { extra: 1 }, []]) {
    assert.throws(() => parseVocoderOptions(bad), { status: 400 }, JSON.stringify(bad))
  }
})

test('vocode refuses a carrier of another length', async () => {
  await assert.rejects(vocode({ modulator: new Float32Array(10), carrier: new Float32Array(9), sampleRate: SR }), /same length/)
})
