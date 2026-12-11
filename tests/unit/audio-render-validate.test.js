// server/lib/audio-render/validate.js: static checks of Tone.js code before an offline render (syntax with
// line numbers, the denylist, the required shape) and the render options (duration, sample rate, channels).
const test = require('node:test')
const assert = require('node:assert/strict')
const { checkCode, assertRenderableCode, validateRenderOptions, declaredDuration, scanSource, LIMITS } = require('../../server/lib/audio-render/validate')

const MELODY = `const synth = new Tone.Synth().toDestination()
new Tone.Sequence((time, note) => {
  synth.triggerAttackRelease(note, '8n', time)
}, ['C4', 'E4', 'G4'], '8n').start(0)
`

const codes = (result) => result.errors.map(e => e.code)

test('a simple melody passes', () => {
  const result = checkCode(MELODY)
  assert.equal(result.ok, true)
  assert.deepEqual(result.errors, [])
})

test('library-style code (window.initToneJsEngine) passes, with top-level await', () => {
  const code = `window.audioDuration = 12
window.initToneJsEngine = async function () {
  const verb = new Tone.Reverb(2).toDestination()
  await verb.generate()
  Tone.Transport.bpm.value = 96
}
await Tone.start()`
  assert.equal(checkCode(code).ok, true)
})

test('syntax errors carry the line in the user code', () => {
  const result = checkCode('const synth = new Tone.Synth().toDestination()\n\nsynth.triggerAttackRelease("C4", "8n")\nconst x = = 1')
  assert.equal(result.ok, false)
  assert.deepEqual(codes(result), ['syntax'])
  assert.equal(result.errors[0].line, 4)
  assert.match(result.errors[0].message, /SyntaxError/)
})

test('a syntax error on the first line gets a column in the user code', () => {
  const result = checkCode('const = 1\nnew Tone.Synth().toDestination()')
  assert.equal(result.errors[0].line, 1)
  assert.equal(result.errors[0].column, 7)
})

test('module syntax is refused (the code runs as a function body)', () => {
  const result = checkCode("import * as Tone from 'tone'\nnew Tone.Synth().toDestination()")
  assert.deepEqual(codes(result), ['syntax'])
  assert.equal(result.errors[0].line, 1)
})

test('denylisted APIs are reported with their line', () => {
  const code = `const synth = new Tone.Synth().toDestination()
fetch('/notes.json')
const xhr = new XMLHttpRequest()
const ws = new WebSocket('wss://example.invalid')
import('./more.js')
const w = new Worker('w.js')
const mic = new Tone.UserMedia()
navigator.mediaDevices.getUserMedia({ audio: true })
const p = new Tone.Player('https://example.invalid/loop.mp3').toDestination()`
  const result = checkCode(code)
  assert.equal(result.ok, false)
  const byLine = Object.fromEntries(result.errors.map(e => [`${e.line}:${e.code}`, e.message]))
  for (const key of ['2:network', '3:network', '4:network', '5:dynamic-import', '6:worker', '7:input-device', '8:input-device', '9:remote-url']) {
    assert.ok(byLine[key], `expected ${key}, got ${Object.keys(byLine).join(' ')}`)
  }
  assert.ok(byLine['4:remote-url'], 'the wss:// string is a remote URL too')
})

test('sample files are refused: nothing can be loaded during an offline render', () => {
  const code = `const s = new Tone.Sampler({ urls: { A4: 'A4.mp3' }, baseUrl: '/samples/' }).toDestination()`
  const result = checkCode(code)
  assert.deepEqual(codes(result), ['sample-file'])
  assert.equal(result.errors[0].line, 1)
})

test('names in comments and strings are not flagged', () => {
  const code = `// fetch the notes from the recipe below; see https://example.invalid/docs
/* new WebSocket() would not work here */
const label = 'fetch() and Worker are only words here'
const re = /fetch\\(/
const t = \`template with \${'value'} and import( text\`
new Tone.Synth().toDestination().triggerAttackRelease('C4', '8n', 0)`
  const result = checkCode(code)
  assert.deepEqual(result.errors, [])
})

test('code inside template expressions is still checked', () => {
  const result = checkCode('new Tone.Synth().toDestination()\nconst s = `${fetch("/x")}`')
  assert.deepEqual(codes(result), ['network'])
  assert.equal(result.errors[0].line, 2)
})

test('the required shape: Tone.js is used and something reaches the output', () => {
  assert.deepEqual(codes(checkCode('const x = 1 + 2')), ['no-tone'])
  assert.deepEqual(codes(checkCode('const synth = new Tone.Synth()\nsynth.triggerAttackRelease("C4", "8n")')), ['no-output'])
  for (const out of ['.toDestination()', '.toMaster()', '.connect(Tone.Destination)', '.connect(Tone.getDestination())']) {
    assert.equal(checkCode(`new Tone.Synth()${out}`).ok, true, out)
  }
})

test('wall-clock timers are a warning, not an error', () => {
  const result = checkCode(`${MELODY}setInterval(() => {}, 100)`)
  assert.equal(result.ok, true)
  assert.equal(result.warnings[0].code, 'wall-clock-timer')
  assert.equal(result.warnings[0].line, 5)
})

test('assertRenderableCode throws a 422 with the first error line and every error', () => {
  assert.equal(assertRenderableCode(MELODY).ok, true)
  assert.throws(() => assertRenderableCode('new Tone.Synth().toDestination()\nfetch("/x")'), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 2)
    assert.equal(err.errors.length, 1)
    assert.match(err.message, /line 2/)
    return true
  })
})

test('code must be a non-empty string within the size limit (400)', () => {
  for (const bad of [undefined, 42, '', '   ']) assert.throws(() => assertRenderableCode(bad), { status: 400 })
  assert.throws(() => assertRenderableCode(`new Tone.Synth().toDestination()//${'x'.repeat(LIMITS.maxCodeBytes)}`), { status: 400, message: /200 KB/ })
})

test('declaredDuration reads window.audioDuration from the code', () => {
  assert.equal(declaredDuration('window.audioDuration = 75;'), 75)
  assert.equal(declaredDuration('window.audioDuration=12.5'), 12.5)
  assert.equal(declaredDuration('// window.audioDuration = 9\nconst a = 1'), null)
  assert.equal(declaredDuration(MELODY), null)
})

test('render options: defaults, the declared duration and bounds', () => {
  assert.deepEqual(validateRenderOptions({}, MELODY), { durationSec: 30, sampleRate: 44100, channels: 2 })
  assert.deepEqual(validateRenderOptions(undefined, 'window.audioDuration = 61'), { durationSec: 61, sampleRate: 44100, channels: 2 })
  assert.deepEqual(validateRenderOptions({ durationSec: 1, sampleRate: 22050, channels: 1 }, MELODY), { durationSec: 1, sampleRate: 22050, channels: 1 })
  assert.equal(validateRenderOptions({ durationSec: 330 }, MELODY).durationSec, 330)
  assert.equal(validateRenderOptions({ sampleRate: 48000 }, MELODY).sampleRate, 48000)

  const bad = [
    { durationSec: 0 }, { durationSec: 331 }, { durationSec: '10' }, { durationSec: NaN },
    { sampleRate: 22049 }, { sampleRate: 48001 }, { sampleRate: 44100.5 },
    { channels: 0 }, { channels: 3 }, { channels: 1.5 },
    { extra: true }, []
  ]
  for (const input of bad) assert.throws(() => validateRenderOptions(input, MELODY), { status: 400 }, JSON.stringify(input))
  // A declared duration past the limit is refused unless the request picks a shorter one
  assert.throws(() => validateRenderOptions({}, 'window.audioDuration = 400'), { status: 400, message: /330/ })
  assert.equal(validateRenderOptions({ durationSec: 20 }, 'window.audioDuration = 400').durationSec, 20)
})

test('scanSource masks comments and strings but keeps line structure', () => {
  const { masked, strings } = scanSource("a // c\n'x\\'y' /* b\n*/ `t${q}`")
  assert.equal(masked.split('\n').length, 3)
  assert.ok(!masked.includes('c'))
  assert.ok(masked.includes('q'))
  assert.deepEqual(strings.map(s => [s.value, s.line]), [["x'y", 2], ['t', 3]])
})
