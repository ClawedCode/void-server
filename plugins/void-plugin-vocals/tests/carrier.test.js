// Carrier parsing and synthesis: note names and MIDI numbers, a held chord versus a timed sequence, bounds, the
// band-limited saw and pulse oscillators (pitch, timing, level) and fitting a library track to the take.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const { parseNotes, parseCarrier, synthCarrier, fitCarrier, LIMITS } = require('../server/carrier')

// Magnitude of one frequency in a slice (Goertzel)
const level = (x, freq, sampleRate, from = 0, to = x.length) => {
  const w = (2 * Math.PI * freq) / sampleRate
  const coeff = 2 * Math.cos(w)
  let s1 = 0
  let s2 = 0
  for (let i = from; i < to; i++) {
    const s0 = x[i] + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / (to - from)
}

test('note names and MIDI numbers', () => {
  assert.deepEqual(parseNotes('C4 A4 60 C#4 Db4 Bb2 c3').steps[0].midi, [60, 69, 60, 61, 61, 46, 48])
})

test('a plain note list is one held chord', () => {
  assert.deepEqual(parseNotes('C3 E3 G3'), { sequence: false, steps: [{ midi: [48, 52, 55], beats: null }] })
})

test('durations make a sequence; + joins a chord step; steps without a duration last one beat', () => {
  assert.deepEqual(parseNotes('C3+E3+G3:2 A3:0.5 60'), {
    sequence: true,
    steps: [{ midi: [48, 52, 55], beats: 2 }, { midi: [57], beats: 0.5 }, { midi: [60], beats: 1 }]
  })
})

test('bad notes and lengths are refused with a reason', () => {
  const cases = {
    '': /at least one note/,
    'H3': /not a note/,
    'C9': /between/,
    '12': /between/,
    'C3:0': /beats/,
    'C3:17': /beats/,
    'C3:x': /beats/,
    'C3+E3+G3+B3+D4+F4+A4+C5+E5': /at most 8 notes/,
    [Array.from({ length: LIMITS.steps + 1 }, () => 'C3:1').join(' ')]: /at most 64 steps/,
    'C3 E3 G3 B3 D4 F4 A4 C5 E5': /at most 8 notes/
  }
  for (const [text, message] of Object.entries(cases)) assert.throws(() => parseNotes(text), { status: 400, message }, text)
  assert.throws(() => parseNotes('C3'.repeat(300)), { status: 400 })
  assert.throws(() => parseNotes(42), { status: 400 })
})

test('carrier options: none, synth and library, with defaults and unknown keys refused', () => {
  assert.deepEqual(parseCarrier(undefined), { type: 'none' })
  assert.deepEqual(parseCarrier({ type: 'synth', notes: 'C3 E3 G3' }), { type: 'synth', notes: 'C3 E3 G3', waveform: 'saw', bpm: 120 })
  assert.deepEqual(parseCarrier({ type: 'synth', notes: 'A2:1 C3:1', waveform: 'pulse', bpm: 90 }), { type: 'synth', notes: 'A2:1 C3:1', waveform: 'pulse', bpm: 90 })
  assert.deepEqual(parseCarrier({ type: 'library', trackId: 'track-1' }), { type: 'library', trackId: 'track-1' })
  for (const bad of [
    { type: 'radio' }, { type: 'synth' }, { type: 'synth', notes: 'C3', waveform: 'sine' }, { type: 'synth', notes: 'C3', bpm: 10 },
    { type: 'synth', notes: 'C3', bpm: 400 }, { type: 'library' }, { type: 'library', trackId: '../x' }, { type: 'none', notes: 'C3' }, 'synth'
  ]) assert.throws(() => parseCarrier(bad), { status: 400 }, JSON.stringify(bad))
})

test('a held saw note sounds at its pitch, stays in range and fills the length exactly', () => {
  const sampleRate = 16000
  const out = synthCarrier({ notes: 'A4', waveform: 'saw', bpm: 120 }, sampleRate, 8000)
  assert.equal(out.length, 8000)
  assert.ok(out.every(v => Number.isFinite(v) && Math.abs(v) <= 1))
  assert.ok(level(out, 440, sampleRate) > 20 * level(out, 330, sampleRate))
  assert.ok(level(out, 880, sampleRate) > 20 * level(out, 660, sampleRate), 'the saw carries its second harmonic')
})

test('a pulse wave carries harmonics too, and the chord carries every note', () => {
  const sampleRate = 16000
  const pulse = synthCarrier({ notes: 'A3', waveform: 'pulse', bpm: 120 }, sampleRate, 8000)
  assert.ok(level(pulse, 220, sampleRate) > 10 * level(pulse, 300, sampleRate))
  const chord = synthCarrier({ notes: 'C4 E4 G4', waveform: 'saw', bpm: 120 }, sampleRate, 8000)
  for (const midi of [60, 64, 67]) {
    const f = 440 * 2 ** ((midi - 69) / 12)
    assert.ok(level(chord, f, sampleRate) > 10 * level(chord, f * 1.03, sampleRate), `note ${midi}`)
  }
  assert.ok(chord.every(v => Math.abs(v) <= 1))
})

test('a sequence follows its timing at the tempo and loops', () => {
  const sampleRate = 8000
  // 120 bpm: one beat is 0.5 s
  const out = synthCarrier({ notes: 'A4:1 A5:1', waveform: 'saw', bpm: 120 }, sampleRate, 3 * sampleRate)
  const half = sampleRate / 2
  const at = (i, f) => level(out, f, sampleRate, i * half + 200, (i + 1) * half - 200)
  // A4 sounds 440 Hz; A5 has nothing there (its partials are 880, 1760, ...)
  assert.ok(at(0, 440) > 20 * at(1, 440), 'beat 1 is A4, beat 2 is not')
  assert.ok(at(1, 880) > 20 * at(1, 600), 'beat 2: A5')
  assert.ok(at(2, 440) > 20 * at(3, 440), 'beat 3 is A4 again, beat 4 is not')
  assert.ok(at(3, 880) > 20 * at(3, 600), 'beat 4: A5 again')
})

test('synthesis is deterministic', () => {
  const a = synthCarrier({ notes: 'C3+G3:1 E3:0.5', waveform: 'pulse', bpm: 100 }, 16000, 4000)
  const b = synthCarrier({ notes: 'C3+G3:1 E3:0.5', waveform: 'pulse', bpm: 100 }, 16000, 4000)
  assert.deepEqual(a, b)
})

test('fitCarrier resamples to the take rate and loops to its length', () => {
  const source = new Float32Array([0, 1, 0, -1])
  const out = fitCarrier(source, 8000, 16000, 20)
  assert.equal(out.length, 20)
  assert.deepEqual([...out.slice(0, 8)], [0, 0.5, 1, 0.5, 0, -0.5, -1, -0.5])
  assert.deepEqual([...out.slice(8, 16)], [...out.slice(0, 8)], 'loops')
  assert.deepEqual([...fitCarrier(source, 8000, 8000, 6)], [0, 1, 0, -1, 0, 1])
  assert.throws(() => fitCarrier(new Float32Array(0), 8000, 8000, 6), { status: 422 })
})
