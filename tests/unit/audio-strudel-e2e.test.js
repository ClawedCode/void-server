// End to end in real headless Chromium: the Strudel render page (harness, page runtime, CSP, inline
// samples, seeded randomness) with a stand-in Strudel build (fixtures/fake-strudel-build.js), so no AGPL
// code is needed. With VOID_TEST_STRUDEL_BUILD pointing at the real @strudel/web dist/index.js of the pinned
// release (sha256-checked), a real pattern is rendered too. Skipped cleanly when Chrome/Chromium is missing.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { findChrome } = require('../../server/services/chrome-finder')
const { createAudioPageRunner } = require('../../server/lib/audio-render/runner')
const { buildStrudelHarnessHtml, CSP } = require('../../server/lib/audio-render/strudel/harness')
const { createStrudelEngine } = require('../../server/lib/audio-render/strudel/engine')
const { RELEASE } = require('../../server/lib/audio-render/strudel/release')
const { checkRenderedAudio } = require('../../server/lib/audio-render/checks')
const { encodeWav } = require('../../server/lib/audio/wav')
const { FAKE_STRUDEL_SOURCE } = require('./fixtures/fake-strudel-build')
const { tmpDir } = require('./helpers/tmp-dir')

const skip = findChrome() ? false : 'Chrome/Chromium not found'
const REAL_BUILD = process.env.VOID_TEST_STRUDEL_BUILD
const realSource = REAL_BUILD && fs.existsSync(REAL_BUILD) ? fs.readFileSync(REAL_BUILD, 'utf8') : null
const realSkip = skip || (!realSource
  ? 'set VOID_TEST_STRUDEL_BUILD to the pinned @strudel/web dist/index.js to render with real Strudel'
  : crypto.createHash('sha256').update(realSource).digest('hex') !== RELEASE.files['strudel.js'].sha256
    ? 'VOID_TEST_STRUDEL_BUILD is not the pinned release'
    : false)

const BLIP = encodeWav({ sampleRate: 22050, samples: Float32Array.from({ length: 2205 }, (_, i) => 0.8 * Math.sin(i / 3)) })

let pages = null
test.before(() => { if (!skip) pages = createAudioPageRunner() })
test.after(() => pages?.close())

const renderFake = async (code, { durationSec = 2, channels = 2, samples = {} } = {}) => {
  const params = { code, durationSec, sampleRate: 22050, channels }
  const html = buildStrudelHarnessHtml(params, { strudel: { source: FAKE_STRUDEL_SOURCE }, samples })
  const progress = []
  const result = await pages.renderPage({ html, csp: CSP }, { onProgress: p => progress.push(p) })
  return { ...result, progress }
}

const hash = (channelData) => crypto.createHash('sha256').update(encodeWav({ sampleRate: 22050, channelData })).digest('hex')

test('renders the events of the first durationSec seconds; seeded randomness repeats exactly', { skip }, async () => {
  const first = await renderFake('setcps(2)\nreturn note(330).play()')
  assert.deepEqual([first.sampleRate, first.channelData.length, first.channelData[0].length], [22050, 2, 44100])
  const check = checkRenderedAudio(first.channelData, first.sampleRate, { pageErrors: first.pageErrors })
  assert.ok(check.stats.peakDbfs > -20, `peak ${check.stats.peakDbfs}`)
  assert.deepEqual(first.pageErrors, [])
  assert.ok(first.progress.length > 0 && first.progress.every(p => p >= 0 && p <= 1))
  const second = await renderFake('setcps(2)\nreturn note(330).play()')
  assert.equal(hash(second.channelData), hash(first.channelData))
})

test('sample files come from the inline map; every other URL is refused inside the page', { skip }, async () => {
  const samples = { 'samples/blip.wav': BLIP.toString('base64') }
  const code = `samples({ blip: 'samples/blip.wav' })
const refused = await fetch('https://example.com/x.wav').then(() => 'fetched', err => err.message)
if (!/network is off/.test(refused)) throw new Error('remote fetch was not refused: ' + refused)
const relative = await fetch('samples/other.wav').then(() => 'fetched', err => err.message)
if (!/network is off/.test(relative)) throw new Error('unknown sample was not refused')
return sound('blip')`
  const result = await renderFake(code, { samples, channels: 1 })
  assert.deepEqual(result.pageErrors, [])
  const check = checkRenderedAudio(result.channelData, result.sampleRate)
  assert.ok(check.stats.peakDbfs > -30, `peak ${check.stats.peakDbfs}`)
})

test('the CSP keeps the page off the network even past the page fetch', { skip }, async () => {
  const code = `const viaXhr = await new Promise(resolve => {
  const xhr = new XMLHttpRequest()
  xhr.onload = () => resolve('loaded')
  xhr.onerror = () => resolve('blocked')
  xhr.open('GET', 'https://example.com/')
  xhr.send()
})
if (viaXhr !== 'blocked') throw new Error('XHR reached the network')
return note(440)`
  const result = await renderFake(code)
  assert.ok(checkRenderedAudio(result.channelData, result.sampleRate).stats.peakDbfs > -30)
})

test('code problems are 422s; sounds Strudel cannot play are reported with the result', { skip }, async () => {
  await assert.rejects(renderFake('notDefined()'), (err) => {
    assert.equal(err.status, 422)
    assert.match(err.message, /ReferenceError: notDefined is not defined/)
    return true
  })
  await assert.rejects(renderFake('const x = 1'), { status: 422, message: /does not produce a pattern/ })
  const missing = await renderFake("return sound('bd')")
  assert.deepEqual(missing.pageErrors.map(e => e.message), ['sound bd not found! Is it loaded?'])
})

test('real Strudel: a pattern renders through the engine, with the result checks and a stable sound', { skip: realSkip }, async () => {
  const samplesDir = tmpDir('strudel-samples-')
  fs.writeFileSync(path.join(samplesDir, 'blip.wav'), BLIP)
  const installer = { release: RELEASE, loadBuild: async () => ({ version: RELEASE.version, source: realSource }), status: async () => ({ installed: true, state: 'installed' }) }
  const engine = createStrudelEngine({ installer, pageRunner: pages, samplesDir })
  const code = `setcps(1)
samples({ blip: 'samples/blip.wav' })
$: note("c3 e3 g3 b3").s("sawtooth").lpf(1200).gain(.4)
$: s("blip*2").gain(.5)
$: s("white*8").decay(.04).gain(rand.range(.05, .15))`
  const render = () => engine.render({ code, durationSec: 2, sampleRate: 22050, channels: 2, onProgress: () => {} })
  const first = await render()
  const check = checkRenderedAudio(first.channelData, first.sampleRate, { pageErrors: first.pageErrors })
  assert.ok(check.stats.rmsDbfs > -40, `rms ${check.stats.rmsDbfs}`)
  assert.ok(!check.issues.some(i => ['silent', 'script-error', 'non-finite'].includes(i.code)), JSON.stringify(check.issues))
  // The browser mixes voices in no fixed order, so two renders agree to float rounding, not bit for bit
  const second = await render()
  let maxDiff = 0
  for (let i = 0; i < first.channelData[0].length; i++) maxDiff = Math.max(maxDiff, Math.abs(first.channelData[0][i] - second.channelData[0][i]))
  assert.ok(maxDiff < 1e-5, `max difference ${maxDiff}`)
})

// Seconds at which sound starts: 5 ms windows above -26 dBFS after at least 50 ms below -46 dBFS
const onsets = (samples, sampleRate) => {
  const size = Math.round(sampleRate * 0.005)
  const found = []
  let quiet = Infinity
  for (let start = 0; start + size <= samples.length; start += size) {
    let peak = 0
    for (let i = start; i < start + size; i++) peak = Math.max(peak, Math.abs(samples[i]))
    if (peak > 0.05 && quiet * size >= 0.05 * sampleRate) found.push(start / sampleRate)
    quiet = peak < 0.005 ? quiet + 1 : peak > 0.05 ? 0 : quiet
  }
  return found
}

test('real Strudel: a tempo patterned with .cps() is followed through the render', { skip: realSkip }, async () => {
  const samplesDir = tmpDir('strudel-samples-')
  fs.writeFileSync(path.join(samplesDir, 'blip.wav'), BLIP)
  const installer = { release: RELEASE, loadBuild: async () => ({ version: RELEASE.version, source: realSource }), status: async () => ({ installed: true, state: 'installed' }) }
  const engine = createStrudelEngine({ installer, pageRunner: pages, samplesDir })
  // One blip a cycle; cycles alternate 1 s and 0.5 s, as the live player plays them
  const code = `setcps(1)
samples({ blip: 'samples/blip.wav' })
$: s("blip").cps("<1 2>")`
  const result = await engine.render({ code, durationSec: 3.4, sampleRate: 22050, channels: 1, onProgress: () => {} })
  assert.deepEqual(result.pageErrors, [])
  const found = onsets(result.channelData[0], result.sampleRate)
  const expected = [0, 1, 1.5, 2.5, 3]
  assert.equal(found.length, expected.length, `onsets ${found.join(', ')}`)
  found.forEach((t, i) => assert.ok(Math.abs(t - expected[i]) < 0.011, `onset ${i} at ${t} s, expected ${expected[i]} s`))
})
