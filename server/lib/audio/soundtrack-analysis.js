// Soundtrack analysis for audio-reactive visuals: per video frame, the loudness, peak, a short waveform
// and the energy in six frequency bands, each quantised to one byte. The format is documented in
// docs/DATA.md (Soundtrack analysis).
const fs = require('fs')
const { parseWav } = require('./wav')

const KIND = 'void.soundtrack-analysis'
const VERSION = 1
const LEVEL_FLOOR_DB = -60

const BANDS = Object.freeze([
  { id: 'sub', label: 'Sub', lowHz: 20, highHz: 80 },
  { id: 'bass', label: 'Bass', lowHz: 80, highHz: 250 },
  { id: 'lowMid', label: 'Low mid', lowHz: 250, highHz: 800 },
  { id: 'mid', label: 'Mid', lowHz: 800, highHz: 2500 },
  { id: 'presence', label: 'Presence', lowHz: 2500, highHz: 6000 },
  { id: 'air', label: 'Air', lowHz: 6000, highHz: 16000 }
])
const PLANE_IDS = ['level', 'peak', 'waveform', ...BANDS.map(b => b.id)]

// Mean power (1 = a full-scale square wave) -> 0..255 on the [-60 dB, 0 dB] scale
const quantisePower = (power) => {
  if (!(power > 0)) return 0
  const db = 10 * Math.log10(power)
  const unit = (db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB
  return Math.round(Math.max(0, Math.min(1, unit)) * 255)
}

// Iterative in-place radix-2 FFT over a power-of-two size, with precomputed bit reversal and twiddles.
const createFft = (size) => {
  const bits = Math.log2(size)
  const reversed = new Uint32Array(size)
  for (let i = 0; i < size; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    reversed[i] = r
  }
  const cos = new Float64Array(size / 2)
  const sin = new Float64Array(size / 2)
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size)
    sin[i] = -Math.sin((2 * Math.PI * i) / size)
  }
  return (re, im) => {
    for (let i = 0; i < size; i++) {
      const j = reversed[i]
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr
        const ti = im[i]; im[i] = im[j]; im[j] = ti
      }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1
      const step = size / len
      for (let start = 0; start < size; start += len) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step]
          const wi = sin[k * step]
          const a = start + k
          const b = a + half
          const xr = re[b] * wr - im[b] * wi
          const xi = re[b] * wi + im[b] * wr
          re[b] = re[a] - xr
          im[b] = im[a] - xi
          re[a] += xr
          im[a] += xi
        }
      }
    }
  }
}

const fftSizeFor = (sampleRate) => {
  let size = 256
  while (size < sampleRate / 24) size <<= 1
  return size
}

const validate = (samples, sampleRate, { frameRate, waveformPoints, maxSeconds }) => {
  if (!(samples instanceof Float32Array || samples instanceof Float64Array || Array.isArray(samples))) {
    throw new TypeError('samples must be a Float32Array, Float64Array or array of numbers')
  }
  if (!Number.isInteger(sampleRate) || sampleRate < 1) throw new RangeError('sampleRate must be a positive integer')
  if (!(Number.isFinite(frameRate) && frameRate > 0)) throw new RangeError('frameRate must be a positive number')
  if (!Number.isInteger(waveformPoints) || waveformPoints < 1) throw new RangeError('waveformPoints must be a positive integer')
  if (!(maxSeconds > 0)) throw new RangeError('maxSeconds must be a positive number')
}

const analyzeSamples = (samples, sampleRate, { frameRate = 30, waveformPoints = 32, maxSeconds = 330 } = {}) => {
  validate(samples, sampleRate, { frameRate, waveformPoints, maxSeconds })
  const cap = Math.floor(maxSeconds * sampleRate)
  const n = Math.min(samples.length, cap)
  const frameStart = (i) => Math.round((i * sampleRate) / frameRate)
  let frameCount = Math.ceil((n * frameRate) / sampleRate)
  while (frameCount > 0 && frameStart(frameCount - 1) >= n) frameCount--

  const fftSize = fftSizeFor(sampleRate)
  const fft = createFft(fftSize)
  const window = new Float64Array(fftSize)
  let windowPower = 0
  for (let k = 0; k < fftSize; k++) {
    window[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / fftSize)
    windowPower += window[k] * window[k]
  }
  // Parseval: mean power of the frame ~ sum over both spectrum halves of |X|^2 / (N * sum(w^2))
  const powerScale = 1 / (fftSize * windowPower)
  const nyquistBin = fftSize / 2
  const binHz = sampleRate / fftSize
  const bandBins = BANDS.map(({ lowHz, highHz }) => [
    Math.max(1, Math.ceil(lowHz / binHz)),
    Math.min(nyquistBin, Math.ceil(highHz / binHz) - 1)
  ])

  const planes = Object.fromEntries(PLANE_IDS.map(id => [id, new Uint8Array(frameCount * (id === 'waveform' ? waveformPoints : 1))]))
  const re = new Float64Array(fftSize)
  const im = new Float64Array(fftSize)

  for (let f = 0; f < frameCount; f++) {
    const start = frameStart(f)
    const end = Math.min(n, frameStart(f + 1))
    const length = end - start

    let sumSquares = 0
    let peak = 0
    for (let i = start; i < end; i++) {
      const v = samples[i]
      sumSquares += v * v
      const mag = Math.abs(v)
      if (mag > peak) peak = mag
    }
    planes.level[f] = quantisePower(sumSquares / length)
    planes.peak[f] = Math.round(Math.min(1, peak) * 255)

    for (let p = 0; p < waveformPoints; p++) {
      const from = start + Math.floor((p * length) / waveformPoints)
      const to = Math.min(end, Math.max(from + 1, start + Math.floor(((p + 1) * length) / waveformPoints)))
      let strongest = 0
      for (let i = from; i < to; i++) if (Math.abs(samples[i]) > Math.abs(strongest)) strongest = samples[i]
      planes.waveform[f * waveformPoints + p] = 127 + Math.round(Math.max(-1, Math.min(1, strongest)) * 127)
    }

    // Window centred on the frame; outside the (capped) signal reads as silence
    const offset = Math.floor((start + end) / 2 - fftSize / 2)
    for (let k = 0; k < fftSize; k++) {
      const i = offset + k
      re[k] = i >= 0 && i < n ? samples[i] * window[k] : 0
      im[k] = 0
    }
    fft(re, im)
    BANDS.forEach(({ id }, b) => {
      const [lo, hi] = bandBins[b]
      let power = 0
      for (let k = lo; k <= hi; k++) power += (k === nyquistBin ? 1 : 2) * (re[k] * re[k] + im[k] * im[k])
      planes[id][f] = quantisePower(power * powerScale)
    })
  }

  return {
    kind: KIND,
    version: VERSION,
    sampleRate,
    durationSec: n / sampleRate,
    truncated: samples.length > cap,
    frameRate,
    frameCount,
    fftSize,
    waveformPoints,
    bands: BANDS.map(b => ({ ...b })),
    levelFloorDb: LEVEL_FLOOR_DB,
    planes
  }
}

// JSON-friendly copy: each plane as a base64 string
const serialize = (analysis) => ({
  ...analysis,
  encoding: 'base64',
  planes: Object.fromEntries(PLANE_IDS.map(id => [id, Buffer.from(analysis.planes[id].buffer, analysis.planes[id].byteOffset, analysis.planes[id].byteLength).toString('base64')]))
})

// Inverse of serialize: base64 planes back to Uint8Arrays, checked against the declared frame count
const decode = (json) => {
  if (json?.kind !== KIND) throw new Error('Not a soundtrack analysis')
  if (json.version !== VERSION) throw new Error(`Unsupported soundtrack analysis version ${json.version}`)
  const planes = {}
  for (const id of PLANE_IDS) {
    const bytes = Buffer.from(String(json.planes?.[id] ?? ''), 'base64')
    const expected = json.frameCount * (id === 'waveform' ? json.waveformPoints : 1)
    if (bytes.length !== expected) throw new Error(`Plane ${id} has ${bytes.length} bytes, expected ${expected}`)
    planes[id] = new Uint8Array(bytes)
  }
  const { encoding: _encoding, ...rest } = json
  return { ...rest, planes }
}

const analyzeWavFile = async (file, options) => {
  const { samples, sampleRate } = parseWav(await fs.promises.readFile(file))
  return analyzeSamples(samples, sampleRate, options)
}

module.exports = { analyzeSamples, serialize, decode, analyzeWavFile, BANDS, KIND, VERSION }
