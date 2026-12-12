// The vocoder's carrier: none (plain speech), a synthesized saw or pulse wave playing notes, or a track from the
// audio library. Notes are names (C3, F#4, Bb2) or MIDI numbers (24-96). A plain list ("C3 E3 G3") is one
// chord held for the whole take; once any step has a duration in beats ("C3+E3:2 G3:1"), the steps play in
// order at the tempo and loop. Oscillators are band-limited with PolyBLEP, so high notes do not alias.
const { bad, unprocessable, safeId } = require('./errors')

const LIMITS = Object.freeze({
  text: 400,
  steps: 64,
  notesPerStep: 8,
  midi: { min: 24, max: 96 },
  beats: { min: 0.125, max: 16 },
  bpm: { min: 40, max: 240 }
})
const WAVEFORMS = ['saw', 'pulse']
const PULSE_WIDTH = 0.25
const LEVEL = 0.9

const NOTE = /^([A-Ga-g])([#b]?)(-?\d)$/
const MIDI = /^\d{1,3}$/
const BEATS = /^\d{1,2}(\.\d{1,3})?$/
const PITCH = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }

const clip = (token) => (token.length > 20 ? `${token.slice(0, 20)}…` : token)

const parseNote = (token) => {
  let midi = null
  if (MIDI.test(token)) {
    midi = Number(token)
  } else {
    const match = NOTE.exec(token)
    if (!match) throw bad(`"${clip(token)}" is not a note: use names like C3, F#4 or Bb2, or MIDI numbers`)
    midi = 12 * (Number(match[3]) + 1) + PITCH[match[1].toLowerCase()] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0)
  }
  if (midi < LIMITS.midi.min || midi > LIMITS.midi.max) throw bad(`Note ${clip(token)} is out of range: use notes between C1 and C7 (MIDI ${LIMITS.midi.min}-${LIMITS.midi.max})`)
  return midi
}

const parseChord = (text) => {
  const midi = text.split('+').map(parseNote)
  if (midi.length > LIMITS.notesPerStep) throw bad(`A chord has at most ${LIMITS.notesPerStep} notes`)
  return midi
}

const parseBeats = (token, text) => {
  const beats = BEATS.test(text) ? Number(text) : NaN
  if (!(beats >= LIMITS.beats.min && beats <= LIMITS.beats.max)) throw bad(`Step "${clip(token)}": beats must be a number from ${LIMITS.beats.min} to ${LIMITS.beats.max}`)
  return beats
}

// -> { sequence, steps: [{ midi: [..], beats }] }; beats is null for a held chord
const parseNotes = (text) => {
  if (typeof text !== 'string') throw bad('carrier.notes must be a string of notes')
  if (text.length > LIMITS.text) throw bad(`carrier.notes is longer than ${LIMITS.text} characters`)
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) throw bad('carrier.notes needs at least one note')
  if (!tokens.some(token => token.includes(':'))) return { sequence: false, steps: [{ midi: parseChord(tokens.join('+')), beats: null }] }
  if (tokens.length > LIMITS.steps) throw bad(`A sequence has at most ${LIMITS.steps} steps`)
  const steps = tokens.map((token) => {
    const [notes, beats, extra] = token.split(':')
    if (extra !== undefined) throw bad(`Step "${clip(token)}" has more than one duration`)
    return { midi: parseChord(notes), beats: beats === undefined ? 1 : parseBeats(token, beats) }
  })
  return { sequence: true, steps }
}

const checkKeys = (input, allowed) => {
  const unknown = Object.keys(input).filter(key => !allowed.includes(key))
  if (unknown.length) throw bad(`Unknown carrier option for ${input.type}: ${unknown.join(', ')}`)
}

// The request body's `carrier`: { type: 'none' } | { type: 'synth', notes, waveform, bpm } | { type: 'library', trackId }
const parseCarrier = (input) => {
  if (input === undefined || input === null) return { type: 'none' }
  if (typeof input !== 'object' || Array.isArray(input)) throw bad('carrier must be an object')
  if (input.type === 'none') {
    checkKeys(input, ['type'])
    return { type: 'none' }
  }
  if (input.type === 'library') {
    checkKeys(input, ['type', 'trackId'])
    return { type: 'library', trackId: safeId(input.trackId, 'carrier.trackId') }
  }
  if (input.type !== 'synth') throw bad('carrier.type must be none, synth or library')
  checkKeys(input, ['type', 'notes', 'waveform', 'bpm'])
  parseNotes(input.notes)
  const waveform = input.waveform ?? 'saw'
  if (!WAVEFORMS.includes(waveform)) throw bad('carrier.waveform must be saw or pulse')
  const bpm = input.bpm ?? 120
  if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm < LIMITS.bpm.min || bpm > LIMITS.bpm.max) throw bad(`carrier.bpm must be a number from ${LIMITS.bpm.min} to ${LIMITS.bpm.max}`)
  return { type: 'synth', notes: input.notes.trim(), waveform, bpm }
}

// PolyBLEP correction around a discontinuity at phase 0 (t: phase in [0, 1), dt: phase step)
const blep = (t, dt) => {
  if (t < dt) {
    const x = t / dt
    return x + x - x * x - 1
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt
    return x * x + x + x + 1
  }
  return 0
}

const saw = (phase, dt) => 2 * phase - 1 - blep(phase, dt)
const pulse = (phase, dt) => (phase < PULSE_WIDTH ? 1 : -1) + blep(phase, dt) - blep((phase + 1 - PULSE_WIDTH) % 1, dt)

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12)

// { notes, waveform, bpm } -> Float32Array of `length` samples at sampleRate, within [-LEVEL, LEVEL]
const synthCarrier = ({ notes, waveform, bpm }, sampleRate, length) => {
  const { sequence, steps } = parseNotes(notes)
  const oscillator = waveform === 'pulse' ? pulse : saw
  const increments = steps.map(step => step.midi.map(midi => hz(midi) / sampleRate))
  const samplesPerBeat = (sampleRate * 60) / bpm
  const phases = new Float64Array(LIMITS.notesPerStep)
  const out = new Float32Array(length)

  let step = 0
  let beatsDone = 0
  let stepEnd = sequence ? Math.round(steps[0].beats * samplesPerBeat) : Infinity
  for (let i = 0; i < length; i++) {
    while (i >= stepEnd) {
      beatsDone += steps[step].beats
      step = (step + 1) % steps.length
      stepEnd = Math.round((beatsDone + steps[step].beats) * samplesPerBeat)
    }
    const dts = increments[step]
    let sum = 0
    for (let v = 0; v < dts.length; v++) {
      sum += oscillator(phases[v], dts[v])
      phases[v] = (phases[v] + dts[v]) % 1
    }
    out[i] = (LEVEL * sum) / dts.length
  }
  return out
}

// A library track's samples resampled (linear) from fromRate to toRate and looped to `length`
const fitCarrier = (samples, fromRate, toRate, length) => {
  if (!samples.length) throw unprocessable('The carrier track has no audio')
  const n = samples.length
  const step = fromRate / toRate
  const out = new Float32Array(length)
  for (let j = 0; j < length; j++) {
    const pos = (j * step) % n
    const i0 = Math.floor(pos)
    const frac = pos - i0
    out[j] = samples[i0] + (samples[(i0 + 1) % n] - samples[i0]) * frac
  }
  return out
}

module.exports = { LIMITS, parseNotes, parseCarrier, synthCarrier, fitCarrier }
