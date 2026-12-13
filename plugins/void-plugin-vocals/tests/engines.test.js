// TTS engines without any engine installed: the execFile runner (no shell, argument arrays, stdin), voice list
// parsing, runtime detection with plain reasons, and synthesis through an injected runner, proving hostile
// text never reaches argv and a voice must come from the engine's own list.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
require('./support/core-lib')
const { createRunner, parseSayVoices, parseEspeakVoices, createEngines, cleanText, LIMITS } = require('../server/engines')

const SAY_LIST = [
  'Albert              en_US    # Hello! My name is Albert.',
  'Amélie              fr_CA    # Bonjour! Je m’appelle Amélie.',
  'Eddy (English (UK)) en_GB    # Hello! My name is Eddy.',
  'Eddy (German (Germany)) de_DE    # Hallo! Ich heiße Eddy.',
  '-o /tmp/evil        en_US    # a name that looks like an option is dropped',
  'not a voice line',
  ''
].join('\n')

const ESPEAK_LIST = [
  'Pty Language       Age/Gender VoiceName          File                 Other Languages',
  ' 5  af              --/M      Afrikaans          gmw/af               ',
  ' 2  en-us           --/M      English_(America)  gmw/en-US            (en 3)',
  ' 5  en-us           --/F      us-mbrola-1        mb/mb-us1            (en 8)',
  ' 5  variant         --/M      Storm              !v/Storm             (en-us 5)',
  ' 2  en-gb           --/M      English_(Great_Britain) gmw/en               (en 2)',
  ' 5  en-gb-scotland  --/M      English_(Scotland) gmw/en-GB-scotland   (en 4)'
].join('\n')

const HOSTILE = [
  '"; rm -rf ~ #',
  '-o /etc/passwd',
  '--output-file=/etc/passwd',
  '$(touch /tmp/pwned) `id` && reboot',
  "'; DROP TABLE takes; --"
]

const tmpRoot = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocals-engines-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// A runner that answers the voice lists and writes a small WAV wherever the engine was told to
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])
const fakeRunner = ({ fail = null } = {}) => {
  const calls = []
  const run = async (file, args, options = {}) => {
    const textFile = args.find(a => a.endsWith('text.txt'))?.replace(/^--input-file=/, '')
    calls.push({ file, args: [...args], options: { ...options }, text: textFile && fs.existsSync(textFile) ? fs.readFileSync(textFile, 'utf8') : null })
    if (args.includes('?')) return { ok: true, code: 0, stdout: SAY_LIST, stderr: '' }
    if (args.includes('--voices')) return { ok: true, code: 0, stdout: ESPEAK_LIST, stderr: '' }
    if (fail) return { ok: false, code: fail, stdout: '', stderr: 'engine said no\nsecond line' }
    const out = args.find(a => a.endsWith('.wav'))?.replace(/^--output-file=/, '')
    fs.writeFileSync(out, WAV)
    return { ok: true, code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

const BINARIES = { say: '/usr/bin/say', 'espeak-ng': '/opt/bin/espeak-ng', piper: '/opt/bin/piper' }

const engines = (t, { platform = 'darwin', installed = ['say', 'espeak-ng', 'piper'], piperModel = '/models/voice-a.onnx', modelExists = true, fail } = {}) => {
  const runner = fakeRunner({ fail })
  const dir = tmpRoot(t)
  const api = createEngines({
    run: runner.run,
    platform,
    which: (name) => (installed.includes(name) ? BINARIES[name] || `/opt/bin/${name}` : null),
    isFile: (file) => modelExists && file === piperModel,
    getSettings: async () => ({ piperModel }),
    tmpRoot: dir
  })
  return { api, ...runner, dir }
}

// ---- runner ----

const fakeExecFile = () => {
  const calls = []
  const execFile = (file, args, options, callback) => {
    const stdin = { written: null, on () { return this }, end (data) { this.written = data ?? '' } }
    calls.push({ file, args, options, stdin })
    setImmediate(() => callback(null, 'out', ''))
    return { stdin }
  }
  return { execFile, calls }
}

test('the runner calls execFile with an argument array, shell off, a timeout and stdin', async () => {
  const { execFile, calls } = fakeExecFile()
  const run = createRunner({ execFile })
  const result = await run('/usr/bin/say', ['-v', '?'], { timeout: 1234, input: 'hello' })
  assert.deepEqual(result, { ok: true, code: 0, stdout: 'out', stderr: '' })
  assert.equal(calls[0].file, '/usr/bin/say')
  assert.deepEqual(calls[0].args, ['-v', '?'])
  assert.equal(calls[0].options.shell, false)
  assert.equal(calls[0].options.timeout, 1234)
  assert.equal(calls[0].stdin.written, 'hello')
  // Without input, stdin is closed at once so an engine never waits on it
  await run('/usr/bin/say', [])
  assert.equal(calls[1].stdin.written, '')
})

test('the runner refuses a command string, a non-absolute program and a shell option', async () => {
  const { execFile, calls } = fakeExecFile()
  const run = createRunner({ execFile })
  await assert.rejects(run('/usr/bin/say', 'hello; rm -rf ~'), /argument array/)
  await assert.rejects(run('/usr/bin/say', ['ok', 42]), /argument array/)
  await assert.rejects(run('say', ['x']), /absolute path/)
  await assert.rejects(run('/usr/bin/say\n', ['x']), /absolute path/)
  // eslint-disable-next-line no-restricted-syntax -- the wrapper must refuse it
  await assert.rejects(run('/usr/bin/say', ['x'], { shell: true }), /never run in a shell/)
  assert.equal(calls.length, 0)
})

test('the runner reports a failing or timed-out command instead of rejecting', async () => {
  const run = createRunner({
    execFile: (file, args, options, callback) => {
      setImmediate(() => callback(Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }), '', 'partial'))
      return { stdin: { on () { return this }, end () {} } }
    }
  })
  const result = await run('/usr/bin/say', [])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'ETIMEDOUT')
  assert.equal(result.stderr, 'partial')
})

// ---- voice lists ----

test('say voices: names with spaces and parentheses, option-like names dropped', () => {
  assert.deepEqual(parseSayVoices(SAY_LIST), [
    { id: 'Albert', name: 'Albert', language: 'en_US' },
    { id: 'Amélie', name: 'Amélie', language: 'fr_CA' },
    { id: 'Eddy (English (UK))', name: 'Eddy (English (UK))', language: 'en_GB' },
    { id: 'Eddy (German (Germany))', name: 'Eddy (German (Germany))', language: 'de_DE' }
  ])
})

test('espeak voices: one per language, variants and mbrola voices left out', () => {
  assert.deepEqual(parseEspeakVoices(ESPEAK_LIST), [
    { id: 'af', name: 'Afrikaans', language: 'af' },
    { id: 'en-us', name: 'English (America)', language: 'en-us' },
    { id: 'en-gb', name: 'English (Great Britain)', language: 'en-gb' },
    { id: 'en-gb-scotland', name: 'English (Scotland)', language: 'en-gb-scotland' }
  ])
})

// ---- detection ----

test('detection reports every engine with a plain reason, and never runs anything', async (t) => {
  const { api, calls } = engines(t)
  const all = await api.detect()
  assert.deepEqual(all.map(e => [e.id, e.available]), [['say', true], ['espeak', true], ['piper', true]])
  assert.equal(calls.length, 0)

  const linux = await engines(t, { platform: 'linux', installed: ['espeak'] }).api.detect()
  assert.deepEqual(linux.map(e => [e.id, e.available]), [['say', false], ['espeak', true], ['piper', false]])
  assert.match(linux[0].reason, /macOS/)
  assert.match(linux[2].reason, /piper is not installed/)

  const bare = await engines(t, { platform: 'linux', installed: [] }).api.detect()
  assert.match(bare[1].reason, /espeak-ng.*not installed/)

  const noModel = await engines(t, { piperModel: null }).api.detect()
  assert.match(noModel[2].reason, /model/)
  const missingModel = await engines(t, { modelExists: false }).api.detect()
  assert.match(missingModel[2].reason, /not found/)
})

test('voices come from the engine\'s own list; piper lists its configured model', async (t) => {
  const { api, calls } = engines(t)
  assert.equal((await api.voices('say')).length, 4)
  assert.deepEqual(calls[0], { file: '/usr/bin/say', args: ['-v', '?'], options: { timeout: LIMITS.listTimeoutMs }, text: null })
  assert.equal((await api.voices('espeak'))[1].id, 'en-us')
  assert.deepEqual(calls[1].args, ['--voices'])
  assert.deepEqual(await api.voices('piper'), [{ id: 'voice-a', name: 'voice-a', language: null }])
  // Cached: a second call runs nothing
  await api.voices('say')
  assert.equal(calls.length, 2)
})

test('an unavailable or unknown engine is a clear error and nothing runs or installs', async (t) => {
  const { api, calls } = engines(t, { platform: 'linux', installed: [] })
  await assert.rejects(api.voices('say'), { status: 503, message: /macOS/ })
  await assert.rejects(api.synthesize({ engine: 'espeak', voice: 'en-us', text: 'hi' }), { status: 503, message: /not installed/ })
  await assert.rejects(api.voices('festival'), { status: 400 })
  assert.equal(calls.length, 0)
})

// ---- synthesis ----

test('say: hostile text only ever reaches a temp file, never argv', async (t) => {
  for (const text of HOSTILE) {
    const { api, calls } = engines(t)
    const wav = await api.synthesize({ engine: 'say', voice: 'Eddy (English (UK))', text })
    assert.deepEqual(wav, WAV)
    const call = calls.at(-1)
    assert.equal(call.file, '/usr/bin/say')
    assert.equal(call.text, text, 'the text file holds the text as is')
    for (const arg of call.args) {
      assert.equal(typeof arg, 'string')
      assert.ok(!arg.includes(text) && !text.includes(arg), `argument ${arg} carries no text`)
    }
    assert.deepEqual(call.args.slice(0, 3), ['--voice=Eddy (English (UK))', '--file-format=WAVE', '--data-format=LEI16@22050'])
    assert.match(call.args[3], /^--output-file=\/.+\/speech\.wav$/)
    assert.match(call.args[4], /^--input-file=\/.+\/text\.txt$/)
    assert.equal(call.options.input, undefined)
    assert.equal(call.options.timeout, LIMITS.synthTimeoutMs)
  }
})

test('espeak: the voice follows -v as its own argument and the text is a file', async (t) => {
  const { api, calls } = engines(t)
  await api.synthesize({ engine: 'espeak', voice: 'en-gb-scotland', text: HOSTILE[1] })
  const { file, args, text } = calls.at(-1)
  assert.equal(file, '/opt/bin/espeak-ng')
  assert.equal(text, HOSTILE[1])
  assert.equal(args.length, 6)
  assert.deepEqual([args[0], args[1], args[2], args[4]], ['-v', 'en-gb-scotland', '-w', '-f'])
  assert.ok(path.isAbsolute(args[3]) && path.isAbsolute(args[5]))
})

test('espeak falls back to the espeak binary when espeak-ng is missing', async (t) => {
  const { api, calls } = engines(t, { platform: 'linux', installed: ['espeak'] })
  await api.synthesize({ engine: 'espeak', voice: 'en-us', text: 'hello' })
  assert.equal(calls.at(-1).file, '/opt/bin/espeak')
})

test('piper: the text goes in on stdin and the model is the configured one', async (t) => {
  const { api, calls } = engines(t)
  await api.synthesize({ engine: 'piper', voice: 'voice-a', text: HOSTILE[0] })
  const { file, args, options } = calls.at(-1)
  assert.equal(file, '/opt/bin/piper')
  assert.equal(options.input, HOSTILE[0])
  assert.deepEqual(args.slice(0, 3), ['--model', '/models/voice-a.onnx', '--output_file'])
  assert.ok(!args.some(a => a.includes('rm -rf')))
})

test('a voice outside the engine\'s list is refused before anything runs', async (t) => {
  const { api, calls } = engines(t)
  for (const voice of ['-o', '--output-file=/etc/passwd', 'Albert; rm -rf ~', 'Nobody', '', 42]) {
    await assert.rejects(api.synthesize({ engine: 'say', voice, text: 'hi' }), { status: 400 }, String(voice))
  }
  await assert.rejects(api.synthesize({ engine: 'espeak', voice: '-w', text: 'hi' }), { status: 400 })
  assert.ok(calls.every(c => c.args.includes('?') || c.args.includes('--voices')), 'only the voice lists ran')
})

test('text is cleaned and capped', () => {
  assert.equal(cleanText('  hello\u0000 there\r\nfriend\t '), 'hello  there\nfriend')
  assert.throws(() => cleanText('   '), { status: 400 })
  assert.throws(() => cleanText(42), { status: 400 })
  assert.throws(() => cleanText('a'.repeat(LIMITS.text + 1)), { status: 400, message: /longer than/ })
  assert.equal(cleanText('a'.repeat(LIMITS.text)).length, LIMITS.text)
})

test('a failing engine is a 502 naming the engine; temp files are removed either way', async (t) => {
  const ok = engines(t)
  await ok.api.synthesize({ engine: 'say', voice: 'Albert', text: 'hi' })
  assert.deepEqual(fs.readdirSync(ok.dir), [])

  const broken = engines(t, { fail: 1 })
  await assert.rejects(broken.api.synthesize({ engine: 'say', voice: 'Albert', text: 'hi' }), { status: 502, message: /macOS say failed \(exit 1\): engine said no/ })
  assert.deepEqual(fs.readdirSync(broken.dir), [])

  const slow = engines(t, { fail: 'ETIMEDOUT' })
  await assert.rejects(slow.api.synthesize({ engine: 'say', voice: 'Albert', text: 'hi' }), { status: 502, message: /timed out/ })
})

// An engine that exits without reading its stdin (say and espeak read a temp file; a crashing piper) closes
// the pipe; writing the input then fails with EPIPE. That must not escape as an uncaught error: the program's
// own exit is the result.
test('the runner reports a program that exits without reading its input instead of crashing on EPIPE', async () => {
  const run = createRunner()
  const result = await run(process.execPath, ['-e', 'process.exit(3)'], { input: 'x'.repeat(4 * 1024 * 1024) })
  assert.equal(result.ok, false)
  assert.equal(result.code, 3)
})
