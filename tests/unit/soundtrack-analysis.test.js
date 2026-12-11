// server/lib/audio/soundtrack-analysis.js: per-frame level, peak, waveform and six-band energy for
// audio-reactive visuals, plus the base64 JSON form and its decoder.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { analyzeSamples, serialize, decode, analyzeWavFile, BANDS } = require('../../server/lib/audio/soundtrack-analysis')
const { encodeWav } = require('../../server/lib/audio/wav')

const sine = (hz, seconds, sampleRate, amp = 1) => {
  const out = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sampleRate)
  return out
}

// Mean of a plane over its middle frames (the first and last see the zero padding at the edges)
const middleMean = (plane) => {
  const from = Math.floor(plane.length / 4)
  const to = Math.ceil((plane.length * 3) / 4)
  let sum = 0
  for (let i = from; i < to; i++) sum += plane[i]
  return sum / (to - from)
}

test('describes the format: kind, version, bands and floor', () => {
  const a = analyzeSamples(new Float32Array(4410), 44100)
  assert.equal(a.kind, 'void.soundtrack-analysis')
  assert.equal(a.version, 1)
  assert.equal(a.levelFloorDb, -60)
  assert.equal(a.fftSize, 2048)
  assert.deepEqual(BANDS.map(b => b.id), ['sub', 'bass', 'lowMid', 'mid', 'presence', 'air'])
  assert.deepEqual(a.bands.map(b => [b.lowHz, b.highHz]), [[20, 80], [80, 250], [250, 800], [800, 2500], [2500, 6000], [6000, 16000]])
  assert.deepEqual(Object.keys(a.planes).sort(), ['air', 'bass', 'level', 'lowMid', 'mid', 'peak', 'presence', 'sub', 'waveform'])
})

test('silence reads zero everywhere and a centred waveform', () => {
  const a = analyzeSamples(new Float32Array(44100), 44100)
  for (const id of ['level', 'peak', 'sub', 'bass', 'lowMid', 'mid', 'presence', 'air']) {
    assert.ok(a.planes[id].every(v => v === 0), `${id} should be all zero`)
  }
  assert.ok(a.planes.waveform.every(v => v === 127))
})

test('a full-scale 1 kHz sine is loud in the mid band and quiet at the extremes', () => {
  const a = analyzeSamples(sine(1000, 1, 44100), 44100)
  const level = middleMean(a.planes.level)
  // -3 dB RMS on a -60..0 dB scale
  assert.ok(Math.abs(level - Math.round((57 / 60) * 255)) <= 2, `level ${level}`)
  assert.ok(middleMean(a.planes.peak) >= 253)
  const mid = middleMean(a.planes.mid)
  assert.ok(Math.abs(mid - level) <= 6, `mid ${mid} should read about the level ${level}`)
  assert.ok(middleMean(a.planes.sub) < 20, 'sub near 0')
  assert.ok(middleMean(a.planes.air) < 20, 'air near 0')
  assert.ok(middleMean(a.planes.bass) < 40)
})

test('a 50 Hz sine lands in the sub band', () => {
  const a = analyzeSamples(sine(50, 1, 48000), 48000)
  const sub = middleMean(a.planes.sub)
  assert.ok(sub > 200, `sub ${sub}`)
  assert.ok(sub > middleMean(a.planes.bass))
  assert.ok(middleMean(a.planes.mid) < 20)
  assert.ok(middleMean(a.planes.air) < 20)
})

test('a quieter sine reads lower by its gain in dB', () => {
  const full = middleMean(analyzeSamples(sine(1000, 0.5, 44100), 44100).planes.mid)
  const quiet = middleMean(analyzeSamples(sine(1000, 0.5, 44100, 0.1), 44100).planes.mid)
  // -20 dB is a third of the 60 dB range
  assert.ok(Math.abs(full - quiet - 85) <= 4, `full ${full} quiet ${quiet}`)
})

test('frame count and duration follow the frame boundaries at 44.1 and 48 kHz', () => {
  const at441 = analyzeSamples(new Float32Array(44100 * 2), 44100)
  assert.equal(at441.frameRate, 30)
  assert.equal(at441.frameCount, 60)
  assert.equal(at441.durationSec, 2)
  assert.equal(at441.planes.level.length, 60)
  assert.equal(at441.planes.waveform.length, 60 * 32)

  const partial = analyzeSamples(new Float32Array(1471), 44100) // one frame of 1470 + one sample
  assert.equal(partial.frameCount, 2)

  const at48 = analyzeSamples(new Float32Array(48000 + 800), 48000, { frameRate: 24, waveformPoints: 8 })
  assert.equal(at48.frameCount, 25) // 2000 samples per frame: 24 full + one partial
  assert.equal(at48.durationSec, 1.0166666666666666)
  assert.equal(at48.planes.waveform.length, 25 * 8)
  assert.equal(at48.fftSize, 2048)

  assert.equal(analyzeSamples(new Float32Array(0), 48000).frameCount, 0)
  assert.equal(analyzeSamples(new Float32Array(8000), 8000).fftSize, 512)
})

test('frames cover [round(i*sr/fps), round((i+1)*sr/fps))', () => {
  // 44100 / 29.97 is not an integer: a single click lands in exactly the frame that owns its sample
  const samples = new Float32Array(44100)
  const fps = 29.97
  const target = 17
  const start = Math.round((target * 44100) / fps)
  samples[start] = 1
  const a = analyzeSamples(samples, 44100, { frameRate: fps })
  assert.equal(a.planes.peak[target], 255)
  assert.equal(a.planes.peak[target - 1], 0)
  assert.equal(a.planes.peak[target + 1], 0)
})

test('waveform keeps the sign and magnitude of the strongest sample in each slice', () => {
  const samples = new Float32Array(1470 * 2)
  samples[10] = -0.9 // slice 0 of frame 0: negative transient
  samples[12] = 0.3
  samples[50] = 0.8 // slice 1 of frame 0: positive transient
  samples[1470 + 5] = -1
  const a = analyzeSamples(samples, 44100)
  const wf = a.planes.waveform
  assert.equal(wf[0], 127 + Math.round(-0.9 * 127))
  assert.equal(wf[1], 127 + Math.round(0.8 * 127))
  assert.equal(wf[2], 127)
  assert.equal(wf[32], 0) // frame 1, slice 0
})

test('caps the analysed audio at maxSeconds', () => {
  const a = analyzeSamples(new Float32Array(8000 * 10), 8000, { maxSeconds: 2 })
  assert.equal(a.durationSec, 2)
  assert.equal(a.frameCount, 60)
  assert.equal(a.truncated, true)
  assert.equal(analyzeSamples(new Float32Array(8000), 8000).truncated, false)
})

test('validates its inputs', () => {
  assert.throws(() => analyzeSamples(new Float32Array(10), 0), /sampleRate/)
  assert.throws(() => analyzeSamples(new Float32Array(10), 44100.5), /sampleRate/)
  assert.throws(() => analyzeSamples(new Float32Array(10), -8000), /sampleRate/)
  assert.throws(() => analyzeSamples(new Float32Array(10), 8000, { frameRate: 0 }), /frameRate/)
  assert.throws(() => analyzeSamples(new Float32Array(10), 8000, { waveformPoints: 0 }), /waveformPoints/)
  assert.throws(() => analyzeSamples(new Float32Array(10), 8000, { maxSeconds: -1 }), /maxSeconds/)
  assert.throws(() => analyzeSamples('nope', 8000), /samples/)
})

test('a band above Nyquist reads zero', () => {
  // 8 kHz audio tops out at 4 kHz: the air band (6-16 kHz) has no bins
  const noise = new Float32Array(8000)
  let seed = 1
  for (let i = 0; i < noise.length; i++) { seed = (seed * 16807) % 2147483647; noise[i] = (seed / 2147483647) * 2 - 1 }
  const a = analyzeSamples(noise, 8000)
  assert.ok(a.planes.air.every(v => v === 0))
  assert.ok(middleMean(a.planes.mid) > 100)
})

test('serialize gives JSON with base64 planes and decode restores the typed arrays', () => {
  const a = analyzeSamples(sine(440, 0.5, 22050, 0.5), 22050, { waveformPoints: 16 })
  const json = JSON.parse(JSON.stringify(serialize(a)))
  assert.equal(json.encoding, 'base64')
  assert.equal(typeof json.planes.level, 'string')
  assert.equal(json.waveformPoints, 16)
  const back = decode(json)
  assert.equal(back.frameCount, a.frameCount)
  for (const [id, plane] of Object.entries(a.planes)) {
    assert.ok(back.planes[id] instanceof Uint8Array)
    assert.deepEqual(Array.from(back.planes[id]), Array.from(plane), id)
  }
  assert.throws(() => decode({ kind: 'other', version: 1, planes: {} }), /soundtrack analysis/)
  assert.throws(() => decode({ ...json, version: 99 }), /version/)
  assert.throws(() => decode({ ...json, planes: { ...json.planes, level: 'AAAA' } }), /level/)
})

test('analyzeWavFile reads and analyses a WAV on disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundtrack-analysis-'))
  const file = path.join(dir, 'tone.wav')
  fs.writeFileSync(file, encodeWav({ sampleRate: 44100, samples: sine(1000, 0.5, 44100, 0.5) }))
  const a = await analyzeWavFile(file)
  assert.equal(a.sampleRate, 44100)
  assert.equal(a.frameCount, 15)
  assert.ok(middleMean(a.planes.mid) > 180)
  fs.rmSync(dir, { recursive: true, force: true })
})
