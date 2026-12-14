// Dictation in the browser (client/src/lib/dictationAudio.js, lib/voice.js): the recording becomes the WAV the
// server's whisper.cpp takes, and the mic picks the owner's server ahead of the browser's cloud recognition.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseDictationWav } = require('../../server/lib/speech/wav')

const load = (file) => import(`../../client/src/${file}`)

test('a 48 kHz recording becomes a 16 kHz mono 16-bit WAV the server accepts', async () => {
  const { dictationWav, resample, joinChunks } = await load('lib/dictationAudio.js')
  // Two seconds of a 440 Hz tone at 48 kHz, in recorder-sized chunks
  const rate = 48000
  const chunks = []
  for (let start = 0; start < rate * 2; start += 4096) {
    chunks.push(Float32Array.from({ length: Math.min(4096, rate * 2 - start) }, (_, i) => 0.5 * Math.sin(((start + i) * 2 * Math.PI * 440) / rate)))
  }
  assert.equal(joinChunks(chunks).length, rate * 2)
  const wav = Buffer.from(dictationWav(chunks, rate))
  const parsed = parseDictationWav(wav)
  assert.equal(parsed.durationSec, 2)
  assert.ok(parsed.peak > 15000 && parsed.peak <= 16384, `the tone keeps its level (peak ${parsed.peak})`)
  // The same rate passes through; no rate is refused with a reason
  const same = Float32Array.of(0.1, 0.2)
  assert.equal(resample(same, 16000), same)
  assert.throws(() => resample(same, 0), /no sample rate/)
  // Out-of-range samples are clipped, not wrapped
  const loud = Buffer.from(dictationWav([Float32Array.from({ length: 8000 }, () => 3)], 16000))
  assert.equal(loud.readInt16LE(44), 32767)
})

test('a headset recording at 8 kHz is brought up to 16 kHz, not refused', async () => {
  const { dictationWav, resample } = await load('lib/dictationAudio.js')
  const up = resample(Float32Array.of(0, 0.5, 1, 0.5), 8000)
  assert.deepEqual(Array.from(up), [0, 0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.5])
  const rate = 8000
  const tone = Float32Array.from({ length: rate * 1.5 }, (_, i) => 0.5 * Math.sin((i * 2 * Math.PI * 300) / rate))
  const parsed = parseDictationWav(Buffer.from(dictationWav([tone], rate)))
  assert.equal(parsed.durationSec, 1.5)
  assert.ok(parsed.peak > 15000, `the tone keeps its level (peak ${parsed.peak})`)
})

test('the mic uses the owner\'s server when it is ready, unless the owner chose the browser', async () => {
  const { dictationEngine, normalizeVoiceSettings } = await load('lib/voice.js')
  const settings = normalizeVoiceSettings({})
  assert.equal(settings.dictationEngine, 'server')
  assert.equal(normalizeVoiceSettings({ dictationEngine: 'cloud' }).dictationEngine, 'server')
  assert.equal(dictationEngine({ serverReady: true, browserMode: 'cloud', settings }), 'server')
  // Not set up on the server: the browser only where it may listen
  assert.equal(dictationEngine({ serverReady: false, browserMode: 'cloud', settings }), null)
  assert.equal(dictationEngine({ serverReady: false, browserMode: 'local', settings }), 'browser')
  assert.equal(dictationEngine({ serverReady: false, browserMode: 'cloud', settings: { ...settings, allowCloudRecognition: true } }), 'browser')
  // Chose the browser: used when it may listen, else the server
  const browser = normalizeVoiceSettings({ dictationEngine: 'browser' })
  assert.equal(dictationEngine({ serverReady: true, browserMode: 'local', settings: browser }), 'browser')
  assert.equal(dictationEngine({ serverReady: true, browserMode: 'cloud', settings: browser }), 'server')
  assert.equal(dictationEngine({ serverReady: false, browserMode: 'none', settings: browser }), null)
})
