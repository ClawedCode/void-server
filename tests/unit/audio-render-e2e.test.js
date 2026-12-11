// End to end: real headless Chromium and the installed Tone.js render a 1 s synth melody offline.
// Skipped cleanly when Chrome/Chromium or the tone package (client/node_modules) is missing.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { findChrome } = require('../../server/services/chrome-finder')
const { createAudioRenderRunner } = require('../../server/lib/audio-render/runner')
const { loadInstalledTone } = require('../../server/lib/audio-render/harness')
const { checkRenderedAudio } = require('../../server/lib/audio-render/checks')
const { validateRenderOptions } = require('../../server/lib/audio-render/validate')
const { encodeWav, parseWav } = require('../../server/lib/audio/wav')

const skip = !findChrome() ? 'Chrome/Chromium not found' : !loadInstalledTone() ? 'tone is not installed' : false

const MELODY = `const synth = new Tone.Synth({ oscillator: { type: 'triangle' } }).toDestination()
const noise = new Tone.NoiseSynth({ volume: -24 }).toDestination()
new Tone.Sequence((time, note) => {
  synth.triggerAttackRelease(note, '16n', time)
  noise.triggerAttackRelease('32n', time)
}, ['C4', 'E4', 'G4', 'C5'], '8n').start(0)
Tone.Transport.bpm.value = 120
`

// Library style: setup in window.initToneJsEngine, Transport started by the renderer, top-level await
const LIBRARY_STYLE = `window.audioDuration = 1
window.initToneJsEngine = async function () {
  const verb = new Tone.Reverb(0.5).toDestination()
  await verb.generate()
  const synth = new Tone.PolySynth(Tone.Synth).connect(verb)
  Tone.Transport.schedule((time) => synth.triggerAttackRelease(['C4', 'G4'], '8n', time), 0.1)
}
await Tone.start()`

let runner = null

test.before(() => {
  if (!skip) runner = createAudioRenderRunner()
})
test.after(() => runner?.close())

const render = async (code, options) => {
  const params = { code, ...validateRenderOptions(options, code) }
  const progress = []
  const result = await runner.render(params, { onProgress: p => progress.push(p) })
  return { ...result, progress }
}

test('renders a 1 s melody: duration, sample rate, channels, sound, and the same WAV every time', { skip }, async () => {
  const first = await render(MELODY, { durationSec: 1, sampleRate: 22050, channels: 2 })
  assert.equal(first.sampleRate, 22050)
  assert.equal(first.channelData.length, 2)
  assert.equal(first.channelData[0].length, 22050)
  const check = checkRenderedAudio(first.channelData, first.sampleRate, { pageErrors: first.pageErrors })
  assert.ok(check.stats.rmsDbfs > -40, `rms ${check.stats.rmsDbfs}`)
  assert.equal(check.stats.silentFraction < 0.2, true)
  assert.ok(!check.issues.some(i => i.code === 'silent' || i.code === 'script-error'), JSON.stringify(check.issues))
  assert.ok(first.progress.length > 0 && first.progress.every(p => p >= 0 && p <= 1))

  const wav = encodeWav({ sampleRate: first.sampleRate, channelData: first.channelData })
  const parsed = parseWav(wav)
  assert.equal(parsed.channels, 2)
  assert.equal(parsed.samples.length / parsed.sampleRate, 1)

  const second = await render(MELODY, { durationSec: 1, sampleRate: 22050, channels: 2 })
  const hash = (channelData) => crypto.createHash('sha256').update(encodeWav({ sampleRate: 22050, channelData })).digest('hex')
  assert.equal(hash(second.channelData), hash(first.channelData))
})

test('library-style code: initToneJsEngine runs inside the offline render and the Transport starts', { skip }, async () => {
  const result = await render(LIBRARY_STYLE, { sampleRate: 22050, channels: 1 })
  assert.equal(result.channelData.length, 1)
  assert.equal(result.channelData[0].length, 22050, 'window.audioDuration = 1')
  const check = checkRenderedAudio(result.channelData, result.sampleRate)
  assert.ok(check.stats.peakDbfs > -30, `peak ${check.stats.peakDbfs}`)
})

test('runtime errors in the code are 422 with the line', { skip }, async () => {
  await assert.rejects(render('new Tone.Synth().toDestination()\n\nnotDefined()', { durationSec: 1, sampleRate: 22050 }), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 3)
    assert.match(err.message, /notDefined/)
    return true
  })
})

test('the page cannot reach the network', { skip }, async () => {
  // Built at run time so the static denylist does not stop it before the page
  const code = `new Tone.Synth().toDestination()
const name = ['fe', 'tch'].join('')
const ok = await window[name]('https://example.com/').then(() => true, () => false)
if (ok) throw new Error('network reachable')`
  const result = await render(code, { durationSec: 0.1, sampleRate: 22050 })
  assert.equal(result.channelData[0].length, 2205)
})
