// A channel vocoder in plain JS over mono Float32 samples in [-1, 1]. Both signals are split into the same
// log-spaced bands (two cascaded band-pass biquads per band). Each speech (modulator) band's envelope is
// followed with an attack/release detector and applied to the matching carrier band, which is first levelled by
// its own envelope so a carrier with a falling spectrum (a saw chord) still drives the upper bands. Formant
// shift moves the carrier bands up or down by semitones (bands pushed past the top are dropped). The wet
// signal is matched to the dry speech's RMS, mixed, and normalised to a peak limit below full scale, so the
// result never clips. Deterministic, no dependencies; yields to the event loop between bands.
const { bad } = require('./errors')

const LIMITS = Object.freeze({
  bands: { min: 8, max: 32 },
  formantShift: { min: -12, max: 12 },
  mix: { min: 0, max: 1 },
  peakDb: { min: -24, max: -0.1 }
})
const DEFAULTS = Object.freeze({ bands: 16, formantShift: 0, mix: 1, peakDb: -1 })

const LOW_HZ = 100
const HIGH_HZ = 7000
const NYQUIST_SHARE = 0.45 // the top band stays below this share of the sample rate
const ATTACK_MS = 4
const RELEASE_MS = 30
const CARRIER_FLOOR = 0.01 // carrier levelling never divides by less than this share of the carrier's RMS

// { bands, formantShift, mix, peakDb } from a request body's `vocoder` object (all optional)
const parseVocoderOptions = (input) => {
  if (input === undefined || input === null) return { ...DEFAULTS }
  if (typeof input !== 'object' || Array.isArray(input)) throw bad('vocoder must be an object')
  const unknown = Object.keys(input).filter(key => !Object.hasOwn(DEFAULTS, key))
  if (unknown.length) throw bad(`Unknown vocoder option: ${unknown.join(', ')}`)
  const options = { ...DEFAULTS }
  for (const [key, { min, max }] of Object.entries(LIMITS)) {
    const value = input[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw bad(`vocoder.${key} must be a number from ${min} to ${max}`)
    if (key === 'bands' && !Number.isInteger(value)) throw bad('vocoder.bands must be a whole number')
    options[key] = value
  }
  return options
}

const topHz = (sampleRate) => Math.min(HIGH_HZ, NYQUIST_SHARE * sampleRate)
const bandRatio = (bands, sampleRate) => (topHz(sampleRate) / LOW_HZ) ** (1 / (bands - 1))

// Centre frequencies (Hz), log-spaced from LOW_HZ to the top band
const bandCenters = (bands, sampleRate) => {
  const ratio = bandRatio(bands, sampleRate)
  return Array.from({ length: bands }, (_, i) => LOW_HZ * ratio ** i)
}

// Band-pass biquad, constant 0 dB peak gain (b1 is 0), normalised by a0
const bandpass = (freq, q, sampleRate) => {
  const w0 = (2 * Math.PI * freq) / sampleRate
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  return { b0: alpha / a0, b2: -alpha / a0, a1: (-2 * Math.cos(w0)) / a0, a2: (1 - alpha) / a0 }
}

// One coefficient set per band; with a formant shift the centres move by `shift` semitones and a band pushed
// past the top is null. Q follows the band spacing, so neighbouring bands cross near -3 dB.
const filterBank = (bands, sampleRate, shift = 0) => {
  const ratio = bandRatio(bands, sampleRate)
  const q = Math.sqrt(ratio) / (ratio - 1)
  const scale = 2 ** (shift / 12)
  return bandCenters(bands, sampleRate).map(center => (center * scale <= NYQUIST_SHARE * sampleRate ? bandpass(center * scale, q, sampleRate) : null))
}

// The band of `input` through two cascaded biquads (transposed direct form II), written into `out`
const filterBand = (input, { b0, b2, a1, a2 }, out = new Float32Array(input.length)) => {
  let z1 = 0; let z2 = 0; let y1 = 0; let y2 = 0
  for (let i = 0; i < input.length; i++) {
    const x = input[i]
    const v = b0 * x + z1
    z1 = -a1 * v + z2
    z2 = b2 * x - a2 * v
    const y = b0 * v + y1
    y1 = -a1 * y + y2
    y2 = b2 * v - a2 * y
    out[i] = y
  }
  return out
}

// Attack/release envelope of |signal|, written into `out`; silence stays exactly 0
const follow = (signal, sampleRate, out) => {
  const attack = Math.exp(-1 / ((ATTACK_MS / 1000) * sampleRate))
  const release = Math.exp(-1 / ((RELEASE_MS / 1000) * sampleRate))
  let env = 0
  for (let i = 0; i < signal.length; i++) {
    const x = Math.abs(signal[i])
    const coeff = x > env ? attack : release
    env = coeff * env + (1 - coeff) * x
    out[i] = env
  }
  return out
}

const rms = (x) => {
  let sum = 0
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i]
  return x.length ? Math.sqrt(sum / x.length) : 0
}

const finite = (x) => Float32Array.from(x, v => (Number.isFinite(v) ? v : 0))

// Scaled so the peak sits at peakDb (dBFS); silence (and non-finite samples) stay 0
const normalize = (samples, peakDb) => {
  const out = finite(samples)
  let peak = 0
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]))
  if (peak === 0) return out
  const limit = 10 ** (peakDb / 20)
  const gain = limit / peak
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-limit, Math.min(limit, out[i] * gain))
  return out
}

const tick = () => new Promise(resolve => setImmediate(resolve))

// modulator, carrier: Float32Arrays of the same length at sampleRate. -> Float32Array, peak at peakDb
const vocode = async ({ modulator, carrier, sampleRate, bands = DEFAULTS.bands, formantShift = DEFAULTS.formantShift, mix = DEFAULTS.mix, peakDb = DEFAULTS.peakDb }) => {
  if (modulator.length !== carrier.length) throw new Error('vocode: the modulator and the carrier must have the same length')
  const n = modulator.length
  const speech = finite(modulator)
  const source = finite(carrier)
  const analysis = filterBank(bands, sampleRate)
  const synthesis = filterBank(bands, sampleRate, formantShift)
  const floor = CARRIER_FLOOR * rms(source)

  const wet = new Float32Array(n)
  const band = new Float32Array(n)
  const env = new Float32Array(n)
  const carrierEnv = new Float32Array(n)
  for (let b = 0; b < bands; b++) {
    if (!synthesis[b]) continue
    follow(filterBand(speech, analysis[b], band), sampleRate, env)
    filterBand(source, synthesis[b], band)
    follow(band, sampleRate, carrierEnv)
    for (let i = 0; i < n; i++) {
      if (env[i] !== 0) wet[i] += (band[i] / Math.max(carrierEnv[i], floor || 1)) * env[i]
    }
    await tick()
  }

  const wetRms = rms(wet)
  const gain = wetRms > 0 ? rms(speech) / wetRms : 0
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = mix * wet[i] * gain + (1 - mix) * speech[i]
  return normalize(out, peakDb)
}

module.exports = { LIMITS, parseVocoderOptions, bandCenters, filterBank, filterBand, vocode, normalize }
