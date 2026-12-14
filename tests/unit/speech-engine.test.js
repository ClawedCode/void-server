// Local dictation with whisper.cpp (server/lib/speech): the recording check, pinned models, settings, the
// sandbox arguments, the engine in Docker and native mode, and the /api/speech routes behind the real owner
// gate and body parser. docker and whisper-cli are played by tests/unit/fixtures/fake-whisper.js, so neither
// Docker nor whisper.cpp is needed; one test runs a real whisper-cli and skips itself when there is none.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn: nodeSpawn, execFileSync } = require('child_process')
process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-data-'))
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const { createJsonBodyParser } = require('../../server/middleware/body-parser')
const audit = require('../../server/services/audit-log')
const wav = require('../../server/lib/speech/wav')
const docker = require('../../server/lib/speech/docker')
const { createModelStore, modelById, urlOf, MODELS, REVISION } = require('../../server/lib/speech/models')
const { createSettingsStore, parseVersion } = require('../../server/lib/speech/settings')
const { createSpeechEngine, cleanTranscript, whisperArgs } = require('../../server/lib/speech/whisper')
const { createSpeechRoutes } = require('../../server/routes/speech')
const { tmpDir } = require('./helpers/tmp-dir')
loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'speech-key-')))

const FAKE = path.join(__dirname, 'fixtures', 'fake-whisper.js')
const flagValues = (args, flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))

// A 16 kHz mono 16-bit recording of `seconds`: a tone, or silence
const recording = (seconds, { amplitude = 8000, rate = 16000 } = {}) => {
  const pcm = Buffer.alloc(Math.round(seconds * rate) * 2)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(amplitude * Math.sin(i / 5)), i * 2)
  return wav.encodeWav(pcm, rate)
}
// The same WAV with one header field changed
const withField = (buf, offset, write) => { const copy = Buffer.from(buf); write(copy, offset); return copy }

test('recordings: 16-bit PCM, mono, 16 kHz, between the shortest and longest length', () => {
  const ok = wav.parseDictationWav(recording(1.5))
  assert.equal(ok.durationSec, 1.5)
  assert.ok(ok.peak > 7000)
  assert.equal(ok.pcm.length, 48000)
  const refused = (buf, status, pattern) => assert.throws(() => wav.parseDictationWav(buf), (err) => err.status === status && pattern.test(err.message))
  refused(Buffer.from('not a wav file at all, but long enough to have a header'), 400, /WAV file/)
  refused(null, 400, /request body/)
  refused(withField(recording(1), 22, (b, o) => b.writeUInt16LE(2, o)), 400, /one channel/)
  refused(withField(recording(1), 24, (b, o) => b.writeUInt32LE(44100, o)), 400, /16000 Hz/)
  refused(withField(recording(1), 34, (b, o) => b.writeUInt16LE(8, o)), 400, /16-bit/)
  refused(withField(recording(1), 20, (b, o) => b.writeUInt16LE(3, o)), 400, /16-bit PCM/)
  refused(recording(0.1), 400, /too short/)
  refused(recording(wav.MAX_SECONDS + 1), 413, /at most 180 seconds/)
  // A streaming recorder's unset data size: the rest of the file is the data
  const streamed = withField(recording(1), 40, (b, o) => b.writeUInt32LE(0, o))
  assert.equal(wav.parseDictationWav(streamed).durationSec, 1)
  // Extra chunks before the data are skipped; the rewritten file has only the canonical header
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')])
  const original = recording(1)
  const extra = Buffer.concat([original.subarray(0, 36), list, original.subarray(36)])
  const parsed = wav.parseDictationWav(extra)
  assert.equal(parsed.durationSec, 1)
  assert.equal(wav.encodeWav(parsed.pcm).length, 44 + 32000)
})

test('models: a pinned catalog, downloaded only when asked and only with its hash', async (t) => {
  const dir = tmpDir('speech-models-', t)
  const downloads = []
  const models = createModelStore({
    dir,
    download: async (url, dest, { sha256, onProgress, maxBytes, allowedHosts }) => {
      downloads.push({ url, dest, sha256, maxBytes, allowedHosts })
      onProgress(MODELS[0].bytes / 2)
      fs.writeFileSync(dest, Buffer.alloc(MODELS[0].bytes))
      return dest
    }
  })
  assert.deepEqual((await models.list()).map(m => [m.id, m.installed]), MODELS.map(m => [m.id, false]))
  for (const m of MODELS) {
    assert.match(m.sha256, /^[0-9a-f]{64}$/)
    assert.equal(urlOf(m), `https://huggingface.co/ggerganov/whisper.cpp/resolve/${REVISION}/ggml-${m.id}.bin`)
  }
  assert.throws(() => modelById('../../etc/passwd'), (err) => err.status === 400)
  const lines = []
  const entry = await models.install('tiny.en', { emit: (line) => lines.push(line) })
  assert.equal(entry.installed, true)
  assert.deepEqual(downloads, [{ url: urlOf(MODELS[0]), dest: path.join(dir, 'ggml-tiny.en.bin'), sha256: MODELS[0].sha256, maxBytes: MODELS[0].bytes, allowedHosts: ['huggingface.co', 'hf.co'] }])
  assert.ok(lines.includes('50%') && lines.includes('SHA-256 verified'))
  assert.equal(await models.fileOf('tiny.en'), path.join(dir, 'ggml-tiny.en.bin'))
  // A file of the wrong size does not count
  fs.writeFileSync(path.join(dir, 'ggml-base.en.bin'), 'short')
  assert.equal(await models.fileOf('base.en'), null)
  await models.remove('tiny.en')
  assert.equal(await models.fileOf('tiny.en'), null)
})

test('pinned downloads: redirects only to the allowed hosts, never more bytes than expected', async (t) => {
  const { downloadVerified } = require('../../server/utils/verified-download')
  const crypto = require('crypto')
  const dir = tmpDir('speech-download-', t)
  const data = Buffer.from('model bytes')
  const sha256 = crypto.createHash('sha256').update(data).digest('hex')
  const START = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/abc/ggml-tiny.en.bin'
  // A server that redirects the start URL to `target` and serves `body` there
  const site = (target, body = data, headers = {}) => {
    const asked = []
    const fetch = async (url, opts) => {
      asked.push([url, opts.redirect])
      if (url === START) return new Response(null, { status: 302, headers: { location: target } })
      return new Response(body, { status: 200, headers })
    }
    return { fetch, asked }
  }
  const hosts = ['huggingface.co', 'hf.co']
  const cdn = site('https://us.aws.cdn.hf.co/xet/blob?sig=1')
  await downloadVerified(START, path.join(dir, 'a.bin'), { sha256, fetch: cdn.fetch, allowedHosts: hosts, maxBytes: data.length })
  assert.deepEqual(fs.readFileSync(path.join(dir, 'a.bin')), data)
  assert.deepEqual(cdn.asked, [[START, 'manual'], ['https://us.aws.cdn.hf.co/xet/blob?sig=1', 'manual']], 'every hop is checked')
  await assert.rejects(downloadVerified(START, path.join(dir, 'b.bin'), { sha256, fetch: site('https://evil.example/hf.co/x').fetch, allowedHosts: hosts }), /unexpected host: evil.example/)
  await assert.rejects(downloadVerified(START, path.join(dir, 'b.bin'), { sha256, fetch: site('https://nothf.co/x').fetch, allowedHosts: hosts }), /unexpected host/)
  await assert.rejects(downloadVerified(START, path.join(dir, 'b.bin'), { sha256, fetch: site('http://cdn.hf.co/x').fetch, allowedHosts: hosts }), /off https/)
  // Too large: by the declared length before reading, or by the bytes as they arrive (no length declared)
  await assert.rejects(downloadVerified(START, path.join(dir, 'c.bin'), { sha256, fetch: site('https://cdn.hf.co/x', data, { 'content-length': '999999' }).fetch, allowedHosts: hosts, maxBytes: data.length }), /larger than the expected/)
  const endless = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(4096)) })
  await assert.rejects(downloadVerified(START, path.join(dir, 'c.bin'), { sha256, fetch: site('https://cdn.hf.co/x', endless).fetch, allowedHosts: hosts, maxBytes: 64 * 1024 }), /larger than the expected/)
  assert.deepEqual(fs.readdirSync(dir), ['a.bin'], 'nothing partial is left')
})

test('settings: modes, model, language and a whisper-cli path that must be whisper.cpp', async (t) => {
  const dir = tmpDir('speech-settings-', t)
  const program = path.join(dir, 'whisper-cli')
  fs.writeFileSync(program, '#!/bin/sh\n', { mode: 0o755 })
  const shell = path.join(dir, 'sh')
  fs.writeFileSync(shell, '#!/bin/sh\n', { mode: 0o755 })
  let printed = 'whisper.cpp version: 1.9.6\n'
  const store = createSettingsStore({ file: path.join(dir, 'settings.json'), now: () => 'then', probe: async () => printed })
  assert.deepEqual(await store.read(), { mode: 'docker', whisper: null, model: 'base.en', language: 'auto', nativeSince: null })
  assert.equal((await store.update({ mode: 'native' })).nativeSince, 'then')
  assert.equal((await store.update({ mode: 'docker' })).nativeSince, null)
  assert.equal((await store.update({ model: 'small', language: 'de' })).language, 'de')
  assert.equal((await store.update({ whisper: program })).whisper, program)
  assert.equal((await store.update({ whisper: '' })).whisper, null)
  const refused = (input, pattern) => assert.rejects(store.update(input), (err) => err.status === 400 && pattern.test(err.message))
  await refused({ mode: 'cloud' }, /mode must be/)
  await refused({ model: 'large' }, /model must be/)
  await refused({ language: 'en; rm -rf' }, /language/)
  await refused({ extra: 1 }, /Unknown field/)
  await refused({ whisper: 'whisper-cli' }, /absolute path/)
  await refused({ whisper: shell }, /must name the whisper-cli/)
  await refused({ whisper: path.join(dir, 'missing', 'whisper-cli') }, /no file/)
  printed = 'sh: unknown option'
  await refused({ whisper: program }, /does not answer --version/)
  assert.equal(parseVersion('whisper.cpp version: 1.9.6'), '1.9.6')
  assert.equal(parseVersion('usage: something'), null)
})

test('docker run: no network, read-only, no capabilities, capped, the recording and model read-only', () => {
  const args = docker.dockerRunArgs({
    name: 'void-stt-abc', instance: 'org.void-server.instance=0123456789ab', inputDir: '/tmp/job/in', modelFile: '/data/speech/models/ggml-base.en.bin', threads: 2,
    whisperArgs: whisperArgs({ modelPath: '/models/model.bin', audioPath: '/work/in/audio.wav', language: 'en', threads: 2 })
  })
  assert.deepEqual(args.slice(0, 4), ['run', '--rm', '--name', 'void-stt-abc'])
  assert.deepEqual(flagValues(args, '--label'), ['org.void-server.role=whisper-transcribe', 'org.void-server.instance=0123456789ab'])
  assert.deepEqual(flagValues(args, '--network'), ['none'])
  assert.ok(args.includes('--read-only'))
  assert.deepEqual(flagValues(args, '--cap-drop'), ['ALL'])
  assert.deepEqual(flagValues(args, '--security-opt'), ['no-new-privileges'])
  assert.deepEqual(flagValues(args, '--user'), ['65534:65534'])
  assert.deepEqual(flagValues(args, '--memory'), flagValues(args, '--memory-swap'))
  assert.deepEqual(flagValues(args, '--cpus'), ['2'])
  assert.deepEqual(flagValues(args, '--mount'), [
    'type=bind,source=/tmp/job/in,target=/work/in,readonly',
    'type=bind,source=/data/speech/models/ggml-base.en.bin,target=/models/model.bin,readonly'
  ])
  for (const flag of ['-v', '--volume', '--privileged', '--cap-add', '-p', '--publish', '--device', '-e', '--env']) {
    assert.ok(!args.includes(flag), `${flag} is never passed`)
  }
  assert.deepEqual(args.slice(args.indexOf('void-whisper:local')), ['void-whisper:local', '-m', '/models/model.bin', '-f', '/work/in/audio.wav', '-l', 'en', '-t', '2', '-nt', '-np'])
  assert.equal(docker.CONTRACT, docker.contextHash())
  assert.match(docker.VERSION, /^\d+\.\d+\.\d+$/)
  const dockerfile = fs.readFileSync(path.join(docker.CONTEXT_DIR, 'Dockerfile'), 'utf8')
  assert.match(dockerfile, /^FROM debian:trixie-slim@sha256:[0-9a-f]{64} AS build$/m)
  assert.match(dockerfile, /^ARG WHISPER_SHA256=[0-9a-f]{64}$/m)
  assert.match(dockerfile, /sha256sum -c/)
})

test('transcripts lose whisper.cpp markers for non-speech and become one line', () => {
  assert.equal(cleanTranscript(' [BLANK_AUDIO]\n Hello there.\n [MUSIC PLAYING] How are you?\n'), 'Hello there. How are you?')
  assert.equal(cleanTranscript(''), '')
})

const CURRENT_IMAGE = { [docker.CONTRACT_LABEL]: docker.CONTRACT, 'org.opencontainers.image.version': '1.9.6' }

// An engine whose docker and whisper-cli are the fake, with the tiny.en model "installed"
const makeEngine = (t, { mode = 'docker', behaviour = 'ok', labels = CURRENT_IMAGE, model = 'tiny.en', installModel = true, exec, ...overrides } = {}) => {
  const dir = tmpDir('speech-engine-', t)
  const settingsFile = path.join(dir, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ mode, model, ...(mode === 'native' ? { whisper: '/opt/whisper/whisper-cli' } : {}) }))
  const modelDir = path.join(dir, 'models')
  fs.mkdirSync(modelDir)
  if (installModel) fs.writeFileSync(path.join(modelDir, `ggml-${model}.bin`), Buffer.alloc(modelById(model).bytes))
  const tmpRoot = path.join(dir, 'tmp')
  fs.mkdirSync(tmpRoot)
  const spawned = []
  const execs = []
  const engine = createSpeechEngine({
    settings: createSettingsStore({ file: settingsFile, probe: async () => 'whisper.cpp version: 1.9.6' }),
    models: createModelStore({ dir: modelDir, download: async () => { throw new Error('no downloads in tests') } }),
    exec: async (file, args) => {
      execs.push([file, ...args])
      if (exec) return exec(file, args)
      if (args[0] === 'image') return { stdout: JSON.stringify([{ Config: { Labels: labels } }]) }
      return { stdout: '' }
    },
    spawn: (command, args, opts) => { spawned.push({ command, args, opts }); return nodeSpawn(process.execPath, [FAKE, behaviour, command, ...args], opts) },
    which: () => null,
    probe: async () => 'whisper.cpp version: 1.9.6',
    isDocker: () => false,
    platform: 'linux',
    tmpRoot,
    threads: 2,
    timeLimit: () => 3000,
    ...overrides
  })
  return { engine, spawned, execs, tmpRoot, modelDir }
}

test('status: what is missing, in the order the owner fixes it', async (t) => {
  const missingDocker = makeEngine(t, { exec: async () => { throw Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) } })
  let status = await missingDocker.engine.status()
  assert.equal(status.available, false)
  assert.match(status.reason, /Needs Docker/)
  status = await makeEngine(t, { labels: {} }).engine.status()
  assert.equal(status.state, 'outdated')
  status = await makeEngine(t, { installModel: false }).engine.status()
  assert.equal(status.state, 'installed')
  assert.equal(status.available, false)
  assert.match(status.reason, /Download the Tiny \(English\) model/)
  status = await makeEngine(t).engine.status()
  assert.equal(status.available, true)
  assert.equal(status.reason, null)
  assert.deepEqual({ mode: status.details.mode, sandboxed: status.details.sandboxed, model: status.details.model, language: status.details.language }, { mode: 'docker', sandboxed: true, model: 'tiny.en', language: 'en' })
  assert.deepEqual(status.limits, { maxSeconds: 180, sampleRate: 16000 })
  assert.equal(JSON.stringify(status).includes(os.tmpdir()), false, 'no host paths in the status')
  status = await makeEngine(t, { isDocker: () => true }).engine.status()
  assert.match(status.reason, /runs in Docker/)
})

test('docker mode: the recording goes in read-only, the text comes back, nothing is left behind', async (t) => {
  const { engine, spawned, tmpRoot } = makeEngine(t)
  const result = await engine.transcribe({ wav: recording(1) })
  assert.deepEqual(result, { text: `Heard ${44 + 32000} bytes in en.`, durationSec: 1, model: 'tiny.en', mode: 'docker', silent: false })
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].command, 'docker')
  assert.deepEqual(flagValues(spawned[0].args, '--network'), ['none'])
  assert.ok(spawned[0].args.some(a => a.endsWith('ggml-tiny.en.bin,target=/models/model.bin,readonly')))
  assert.deepEqual(fs.readdirSync(tmpRoot), [], 'the recording is removed')
})

test('native mode: the configured whisper-cli with a minimal environment', async (t) => {
  const before = process.env.VOID_TEST_SECRET
  process.env.VOID_TEST_SECRET = 'do-not-pass'
  t.after(() => { if (before === undefined) delete process.env.VOID_TEST_SECRET; else process.env.VOID_TEST_SECRET = before })
  const { engine, spawned, tmpRoot } = makeEngine(t, { mode: 'native', model: 'base' })
  const result = await engine.transcribe({ wav: recording(1) })
  assert.equal(result.mode, 'native')
  assert.equal(result.text, `Heard ${44 + 32000} bytes in auto.`)
  assert.equal(spawned[0].command, '/opt/whisper/whisper-cli')
  assert.deepEqual(Object.keys(spawned[0].opts.env).sort(), ['HOME', 'LANG', 'PATH'])
  assert.deepEqual(spawned[0].args.slice(-6), ['-l', 'auto', '-t', '2', '-nt', '-np'])
  assert.deepEqual(fs.readdirSync(tmpRoot), [])
})

test('the recording is readable by no other local user; in Docker mode only its mounted directory is opened up', async (t) => {
  assert.equal((await makeEngine(t, { mode: 'native', behaviour: 'modes' }).engine.transcribe({ wav: recording(1) })).text, 'modes 700 700 600')
  // The container's user (65534) reads in/ and the file; the job directory around it stays closed
  assert.equal((await makeEngine(t, { behaviour: 'modes' }).engine.transcribe({ wav: recording(1) })).text, 'modes 700 755 644')
})

test('silence is not sent to whisper.cpp; refusals before anything runs', async (t) => {
  const { engine, spawned } = makeEngine(t)
  assert.deepEqual(await engine.transcribe({ wav: recording(1, { amplitude: 100 }) }), { text: '', durationSec: 1, model: 'tiny.en', mode: 'docker', silent: true })
  await assert.rejects(engine.transcribe({ wav: recording(1, { rate: 48000 }) }), (err) => err.status === 400)
  await assert.rejects(makeEngine(t, { installModel: false }).engine.transcribe({ wav: recording(1) }), (err) => err.status === 503 && /not set up/.test(err.message))
  assert.equal(spawned.length, 0)
})

test('failures: exit codes, time limit and runaway output; the recording is removed each time', async (t) => {
  const failing = makeEngine(t, { mode: 'native', behaviour: 'fail' })
  await assert.rejects(failing.engine.transcribe({ wav: recording(1) }), (err) => err.status === 502 && /exited with code 3: whisper_init_from_file/.test(err.message))
  const hanging = makeEngine(t, { behaviour: 'hang', timeLimit: () => 300 })
  await assert.rejects(hanging.engine.transcribe({ wav: recording(1) }), (err) => err.status === 504)
  assert.ok(hanging.execs.some(args => args.join(' ').startsWith('docker rm -f void-stt-')), 'the container is removed')
  const flooding = makeEngine(t, { behaviour: 'flood' })
  await assert.rejects(flooding.engine.transcribe({ wav: recording(1) }), (err) => err.status === 502 && /more text/.test(err.message))
  for (const { tmpRoot } of [failing, hanging, flooding]) assert.deepEqual(fs.readdirSync(tmpRoot), [])
})

test('one transcription at a time, one more waits, the rest are told to try again', async (t) => {
  const { engine, spawned } = makeEngine(t, { behaviour: 'slow' })
  const first = engine.transcribe({ wav: recording(1) })
  const second = engine.transcribe({ wav: recording(1) })
  // status() is awaited before queueing: let both reach the queue
  await new Promise(resolve => setTimeout(resolve, 100))
  await assert.rejects(engine.transcribe({ wav: recording(1) }), (err) => err.status === 429)
  const results = await Promise.all([first, second])
  assert.deepEqual(results.map(r => r.silent), [false, false])
  assert.equal(spawned.length, 2)
  assert.equal((await engine.transcribe({ wav: recording(1) })).silent, false, 'the queue frees up')
})

const startApp = async (t, engine) => {
  t.mock.method(console, 'log', () => {})
  const audits = t.mock.method(audit, 'record', async () => null)
  const app = express()
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use(ownerGate)
  app.use('/api/speech', createSpeechRoutes({ engine }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/speech`
  const call = async (method, route = '', { body, owner = true, type } = {}) => {
    const headers = { ...(owner ? { authorization: `Bearer ${getKey()}` } : {}), ...(type ? { 'content-type': type } : {}) }
    const res = await fetch(`${base}${route}`, { method, headers, body })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { call, audits }
}

test('routes: owner only; a recording in, text out; size cap before reading; settings audited', async (t) => {
  const { engine } = makeEngine(t)
  const { call, audits } = await startApp(t, engine)
  assert.equal((await call('GET', '', { owner: false })).status, 401)
  assert.equal((await call('POST', '/transcribe', { owner: false, body: recording(1), type: 'audio/wav' })).status, 401)
  const status = await call('GET')
  assert.equal(status.body.speech.available, true)
  // The JSON parser leaves the body alone, whatever the content type says
  const heard = await call('POST', '/transcribe', { body: recording(1), type: 'application/json' })
  assert.equal(heard.status, 200)
  assert.equal(heard.body.text, `Heard ${44 + 32000} bytes in en.`)
  const tooLong = await call('POST', '/transcribe', { body: Buffer.alloc(wav.MAX_BODY_BYTES + 1), type: 'audio/wav' })
  assert.equal(tooLong.status, 413)
  assert.equal((await call('POST', '/transcribe', { body: Buffer.from('nope'), type: 'audio/wav' })).status, 400)
  const saved = await call('PUT', '/settings', { body: JSON.stringify({ language: 'fr' }), type: 'application/json' })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.settings.language, 'fr')
  assert.equal((await call('POST', '/models/huge')).status, 400)
  assert.equal((await call('DELETE', '/models/tiny.en')).body.speech.available, false)
  assert.deepEqual(audits.mock.calls.map(c => c.arguments[1]), ['speech.settings', 'speech.model.remove'])
})

// A real whisper-cli and model, when this machine has both (VOID_TEST_WHISPER_MODEL names a ggml model file)
const realWhisper = (() => {
  const found = (process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, 'whisper-cli')).find(file => fs.existsSync(file))
  const model = process.env.VOID_TEST_WHISPER_MODEL
  if (!found) return { skip: 'whisper-cli is not installed' }
  if (!model || !fs.existsSync(model)) return { skip: 'set VOID_TEST_WHISPER_MODEL to a ggml model file to run the real whisper.cpp test' }
  return { found, model }
})()

test('a real whisper-cli transcribes a recording natively', { skip: realWhisper.skip || false, timeout: 120000 }, async (t) => {
  const dir = tmpDir('speech-real-', t)
  const id = MODELS.find(m => path.basename(realWhisper.model) === `ggml-${m.id}.bin`)?.id
  if (!id) return t.skip('the model file must be one of the pinned ones (ggml-<id>.bin)')
  const modelDir = path.join(dir, 'models')
  fs.mkdirSync(modelDir)
  fs.symlinkSync(realWhisper.model, path.join(modelDir, `ggml-${id}.bin`))
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ mode: 'native', whisper: realWhisper.found, model: id }))
  const engine = createSpeechEngine({ settings: createSettingsStore({ file: path.join(dir, 'settings.json') }), models: createModelStore({ dir: modelDir }), tmpRoot: dir, isDocker: () => false })
  // macOS can speak a sentence into a WAV file for the test; elsewhere a tone (no words expected)
  let audio = recording(2)
  if (process.platform === 'darwin') {
    const aiff = path.join(dir, 'speech.wav')
    execFileSync('say', ['-o', aiff, '--file-format=WAVE', '--data-format=LEI16@16000', 'The quick brown fox jumps over the lazy dog.'])
    audio = fs.readFileSync(aiff)
  }
  const result = await engine.transcribe({ wav: audio })
  assert.equal(result.mode, 'native')
  if (process.platform === 'darwin') assert.match(result.text.toLowerCase(), /quick brown fox/)
})
