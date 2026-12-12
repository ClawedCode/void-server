// Pure helpers of the vocals page (client/lib/view.js).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/view.js')

test('statusBadge gives every status a badge class and a label', async () => {
  const { statusBadge } = await load()
  assert.deepEqual(statusBadge('done'), { className: 'badge badge-success', label: 'done' })
  assert.deepEqual(statusBadge('failed'), { className: 'badge badge-danger', label: 'failed' })
  assert.equal(statusBadge('queued').className, 'badge badge-info')
  assert.equal(statusBadge('rendering').className, 'badge badge-warning')
  assert.deepEqual(statusBadge('odd'), { className: 'badge badge-secondary', label: 'odd' })
})

test('carrierSummary describes the carrier in words', async () => {
  const { carrierSummary } = await load()
  assert.equal(carrierSummary({ type: 'none' }), 'Spoken')
  assert.equal(carrierSummary({ type: 'synth', notes: 'C3 E3 G3', waveform: 'saw', bpm: 120 }), 'Saw chord C3 E3 G3')
  assert.equal(carrierSummary({ type: 'synth', notes: 'C3:1 G3:1', waveform: 'pulse', bpm: 90 }), 'Pulse sequence C3:1 G3:1 at 90 bpm')
  assert.equal(carrierSummary({ type: 'library', trackId: 'pad-1' }), 'Library track pad-1')
  assert.equal(carrierSummary(undefined), 'Spoken')
})

test('formatSeconds', async () => {
  const { formatSeconds } = await load()
  assert.equal(formatSeconds(0.5), '0.5 s')
  assert.equal(formatSeconds(12.345), '12.3 s')
  assert.equal(formatSeconds(75), '1:15')
  assert.equal(formatSeconds(null), '')
})

test('buildTakeRequest sends only what the chosen mode uses, as numbers', async () => {
  const { buildTakeRequest, DEFAULT_FORM } = await load()
  const base = { ...DEFAULT_FORM, text: '  hi  ', engine: 'say', voice: 'Albert' }
  assert.deepEqual(buildTakeRequest({ ...base, mode: 'spoken', peakDb: '-3' }), {
    text: 'hi', engine: 'say', voice: 'Albert', carrier: { type: 'none' }, vocoder: { peakDb: -3 }
  })
  assert.deepEqual(buildTakeRequest({ ...base, mode: 'synth', notes: ' C3 E3 ', waveform: 'pulse', bpm: '90', bands: '24', formantShift: '-2', mix: '0.8', peakDb: '-1' }), {
    text: 'hi',
    engine: 'say',
    voice: 'Albert',
    carrier: { type: 'synth', notes: 'C3 E3', waveform: 'pulse', bpm: 90 },
    vocoder: { bands: 24, formantShift: -2, mix: 0.8, peakDb: -1 }
  })
  assert.deepEqual(buildTakeRequest({ ...base, mode: 'library', trackId: 'pad-1' }).carrier, { type: 'library', trackId: 'pad-1' })
})

test('the default form is a sung take on a held chord', async () => {
  const { DEFAULT_FORM, NOTE_PRESETS } = await load()
  assert.equal(DEFAULT_FORM.mode, 'synth')
  assert.equal(DEFAULT_FORM.notes, NOTE_PRESETS[0].notes)
  assert.ok(NOTE_PRESETS.every(p => p.label && p.notes))
})

test('pickVoice keeps a still-listed voice, else prefers English, else the first', async () => {
  const { pickVoice } = await load()
  const voices = [{ id: 'Anna', language: 'de_DE' }, { id: 'Albert', language: 'en_US' }, { id: 'Eddy', language: 'en_GB' }]
  assert.equal(pickVoice(voices, 'Eddy'), 'Eddy')
  assert.equal(pickVoice(voices, 'Gone'), 'Albert')
  assert.equal(pickVoice([{ id: 'af', language: 'af' }], ''), 'af')
  assert.equal(pickVoice([], 'x'), '')
})
