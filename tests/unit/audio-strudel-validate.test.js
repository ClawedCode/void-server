// Static checks of Strudel code (server/lib/audio-render/strudel/validate.js): the table in docs/MEDIA.md
const test = require('node:test')
const assert = require('node:assert/strict')
const { checkStrudelCode } = require('../../server/lib/audio-render/strudel/validate')

const HERE = new Set(['kick.wav', 'snare-1.ogg'])
const check = (code) => checkStrudelCode(code, { sampleExists: async (name) => HERE.has(name) })
const codes = async (code) => (await check(code)).errors.map(e => e.code)

const PATTERN = `setcps(0.5)
$: note("c3 e3 g3 b3").s("sawtooth").lpf(800)
$: s("sine*4").note("c5").gain(.3).room(.5)
`

test('a plain pattern passes: $: blocks, setcps, mini-notation, synths', async () => {
  const result = await check(PATTERN)
  assert.deepEqual(result, { ok: true, errors: [], warnings: [], samples: [] })
  assert.equal((await check('note("c e g").s("triangle").play()')).ok, true)
  assert.equal((await check('stack(s("white*8").decay(.05), n("0 2 4").scale("C:minor"))')).ok, true)
})

test('sample files: inline data: URLs and files in data/audio/samples, in single quotes', async () => {
  const local = await check("samples({ kick: 'samples/kick.wav', snare: ['samples/snare-1.ogg'] })\ns(\"kick snare\")")
  assert.equal(local.ok, true)
  assert.deepEqual(local.samples.sort(), ['kick.wav', 'snare-1.ogg'])
  assert.equal((await check("samples({ blip: 'data:audio/wav;base64,UklGRg==' })\ns(\"blip\")")).ok, true)

  assert.deepEqual(await codes("samples({ hat: 'samples/hat.wav' })"), ['sample-missing'])
  assert.deepEqual(await codes('samples({ kick: "samples/kick.wav" })'), ['sample-quotes'])
  assert.deepEqual(await codes("samples({ kick: 'drums/kick.wav' })"), ['sample-file'])
  assert.deepEqual(await codes("samples({ kick: 'samples/../kick.wav' })"), ['sample-file'])
})

test('anything that would reach the network is refused, with its line', async () => {
  const result = await check(`note("c3").s("sine")
samples('github:tidalcycles/dirt-samples')
samples({ bd: 'https://example.com/bd.wav' })
fetch('/x')`)
  assert.equal(result.ok, false)
  assert.deepEqual(result.errors.map(e => [e.line, e.code]), [[2, 'sample-bank'], [2, 'remote-url'], [3, 'remote-url'], [4, 'network']])

  assert.deepEqual(await codes("const map = { bd: 'samples/kick.wav' }\nsamples(map)"), ['sample-bank'])
  assert.deepEqual(await codes("fetchSampleMap('x.json')"), ['sample-bank'])
  assert.deepEqual(await codes("s('shabda:hello')"), ['remote-url'])
  assert.deepEqual(await codes("registerWorklet('data:text/javascript,')"), ['worklet'])
  assert.deepEqual(await codes('new WebSocket("ws://x")'), ['network', 'remote-url'])
  assert.deepEqual(await codes('import("x")'), ['dynamic-import'])
})

test('outputs and sounds that never reach the rendered audio are refused', async () => {
  assert.deepEqual(await codes('note("c").midi()'), ['output'])
  assert.deepEqual(await codes('note("c").osc()'), ['output'])
  assert.deepEqual(await codes('note("c").csound("x")'), ['csound'])
  assert.deepEqual(await codes('note("c").s("gm_acoustic_grand_piano")'), ['soundfont'])
  assert.deepEqual(await codes('speak("hello")'), ['speech'])
})

test('warnings: wall-clock timers and interactive input', async () => {
  const result = await check('setTimeout(() => {}, 10)\nnote("c").lpf(mouseX.range(200, 2000))')
  assert.equal(result.ok, true)
  assert.deepEqual(result.warnings.map(w => w.code), ['wall-clock-timer', 'interactive'])
})

test('syntax errors are reported first, alone; comments and plain strings are not code', async () => {
  const result = await check('note("c3"\n')
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, 'syntax')
  assert.equal((await check('// fetch("https://x") samples("github:y")\nnote("c3")')).ok, true)
})

test('bad input is a 400', async () => {
  await assert.rejects(check(''), { status: 400 })
  await assert.rejects(check(`//${'x'.repeat(210 * 1024)}`), { status: 400 })
})
