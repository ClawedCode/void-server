// The real engines, when this machine has them (skipped otherwise: CI has none). Lists voices and speaks a
// short line through the real runner, then decodes the WAV.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const { parseWav } = require('../../../server/lib/audio/wav')
const { createEngines, which } = require('../server/engines')

const api = createEngines({ getSettings: async () => ({ piperModel: null }) })

const speak = async (engine, pickVoice) => {
  const voices = await api.voices(engine)
  assert.ok(voices.length > 0, 'the engine lists voices')
  const voice = pickVoice(voices)
  const wav = await api.synthesize({ engine, voice: voice.id, text: '"; rm -rf ~ # hello' })
  const decoded = parseWav(wav)
  assert.ok(decoded.samples.length > decoded.sampleRate * 0.2, 'at least 0.2 s of speech')
  assert.ok(decoded.samples.some(v => Math.abs(v) > 0.01), 'not silent')
}

test('macOS say speaks through the runner', { skip: process.platform !== 'darwin' || !which('say') ? 'say is not available here' : false }, async () => {
  await speak('say', voices => voices.find(v => v.language === 'en_US') || voices[0])
})

test('espeak speaks through the runner', { skip: !which('espeak-ng') && !which('espeak') ? 'espeak is not installed here' : false }, async () => {
  await speak('espeak', voices => voices.find(v => v.id === 'en-us') || voices[0])
})
