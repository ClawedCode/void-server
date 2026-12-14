// Strudel sample files in data/audio/samples over HTTP (server/routes/audio-samples.js and
// server/services/audio-samples-service.js), with the real owner gate and body parser in front: the name
// rule shared with the Strudel checks, the size cap, audio type sniffing, no overwrites, which tracks use a
// file, and deleting one in use only when asked twice. Tracks come from a stand-in library.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// The audit log and owner key resolve data/ when loaded: point them at a fresh directory first
process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-samples-data-'))

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const { createJsonBodyParser } = require('../../server/middleware/body-parser')
const { createAudioSampleRoutes } = require('../../server/routes/audio-samples')
const { createAudioSamples, sniffAudioType, nameProblem, MAX_SAMPLE_FILE_BYTES } = require('../../server/services/audio-samples-service')
const { checkStrudelCode, sampleNamesIn } = require('../../server/lib/audio-render/strudel/validate')
const { encodeWav } = require('../../server/lib/audio/wav')
const audit = require('../../server/services/audit-log')
const { tmpDir } = require('./helpers/tmp-dir')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'audio-samples-key-')))

const WAV = encodeWav({ sampleRate: 22050, samples: Float32Array.from({ length: 2205 }, (_, i) => 0.5 * Math.sin(i / 3)) })
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(60)])
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(60)])
const AAC = Buffer.concat([Buffer.from([0xff, 0xf1, 0x50, 0x80]), Buffer.alloc(60)])

const TRACKS = {
  'strudel-drums': { engine: 'strudel', mood: 'driving', code: "samples({ kick: 'samples/kick.wav', hat: 'samples/hat.ogg' })\n$: s(\"kick hat\")" },
  'strudel-kick': { engine: 'strudel', mood: 'calm', code: "// 'samples/old.wav' was here\nsamples({ k: \"samples/kick.wav\" })" },
  'tone-one': { engine: 'tone', mood: 'calm', code: "const p = new Tone.Player('samples/kick.wav')" },
  'strudel-empty': { engine: 'strudel', mood: 'calm', code: null }
}

const startApp = async (t) => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const audits = t.mock.method(audit, 'record', async () => null)
  const dir = path.join(tmpDir('audio-samples-', t), 'samples')
  const samples = createAudioSamples({
    dir,
    tracks: async () => Object.entries(TRACKS).map(([id, { engine, mood }]) => ({ id, engine, mood })),
    trackCode: async (id) => TRACKS[id].code
  })
  const app = express()
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use(ownerGate)
  app.use('/api/audio', createAudioSampleRoutes({ samples }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/audio/samples`
  const call = async (method, route = '', { body, owner = true, type = 'application/octet-stream' } = {}) => {
    const headers = { ...(owner ? { authorization: `Bearer ${getKey()}` } : {}), ...(body !== undefined ? { 'content-type': type } : {}) }
    const res = await fetch(`${base}${route}`, { method, headers, body })
    const contentType = res.headers.get('content-type') || ''
    return { status: res.status, headers: res.headers, body: contentType.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) }
  }
  return { call, dir, audits }
}

// An ID3v2 tag of `size` bytes after its 10-byte header (synchsafe size)
const id3 = (size) => Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]), Buffer.alloc(size)])

test('sniffing reads the container from the first bytes only', async () => {
  assert.equal(await sniffAudioType(WAV), 'wav')
  assert.equal(await sniffAudioType(OGG), 'ogg')
  assert.equal(await sniffAudioType(MP3), 'mp3')
  assert.equal(await sniffAudioType(AAC), 'aac')
  assert.equal(await sniffAudioType(Buffer.from('fLaC\x00\x00')), 'flac')
  assert.equal(await sniffAudioType(Buffer.from('\x00\x00\x00\x20ftypM4A \x00\x00')), 'mp4')
  assert.equal(await sniffAudioType(Buffer.from('\x00\x00\x00\x20ftypisom\x00\x00')), 'mp4')
  assert.equal(await sniffAudioType(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01])), 'webm')
  // Images in an MP4 box, other RIFF files, text, nothing
  assert.equal(await sniffAudioType(Buffer.from('\x00\x00\x00\x18ftypheic\x00\x00')), null)
  assert.equal(await sniffAudioType(Buffer.from('\x00\x00\x00\x18ftypavif\x00\x00')), null)
  assert.equal(await sniffAudioType(Buffer.from('RIFF\x00\x00\x00\x00WEBP')), null)
  assert.equal(await sniffAudioType(Buffer.from('<html>')), null)
  assert.equal(await sniffAudioType(Buffer.alloc(0)), null)
})

test('an ID3 tag is skipped: what follows it decides', async () => {
  assert.equal(await sniffAudioType(Buffer.concat([id3(300), MP3])), 'mp3')
  assert.equal(await sniffAudioType(Buffer.concat([id3(300), Buffer.from('fLaC\x00\x00')])), 'flac')
  assert.equal(await sniffAudioType(Buffer.concat([id3(20), AAC])), 'aac')
  assert.equal(await sniffAudioType(Buffer.concat([id3(20), Buffer.from('<html>')])), null)
  assert.equal(await sniffAudioType(id3(20)), null)
})

test('the name rule is the Strudel checks\' rule: every accepted name can be used in a track', async () => {
  for (const name of ['kick.wav', 'Kick_01.WAV', '808-snare.mp3', 'pad.ogg', `${'a'.repeat(123)}.wav`]) {
    assert.equal(nameProblem(name), null, name)
    const check = await checkStrudelCode(`samples({ x: 'samples/${name}' })\n$: s("x")`, { sampleExists: async () => true })
    assert.deepEqual(check.samples, [name], name)
  }
  for (const name of ['kick', 'kick.txt', '.kick.wav', '-kick.wav', 'my kick.wav', 'a/b.wav', '../x.wav', `${'a'.repeat(124)}.wav`, '', null]) {
    assert.match(nameProblem(name), /letters, digits/, String(name))
  }
})

test('sampleNamesIn finds the files a piece of code names, in any quotes, outside comments', () => {
  assert.deepEqual([...sampleNamesIn(TRACKS['strudel-drums'].code)], ['kick.wav', 'hat.ogg'])
  assert.deepEqual([...sampleNamesIn(TRACKS['strudel-kick'].code)], ['kick.wav'])
  assert.deepEqual([...sampleNamesIn("s('samples/a.txt') // 'samples/b.wav'")], [])
})

test('every route needs the owner', async (t) => {
  const { call } = await startApp(t)
  for (const [method, route, body] of [['GET', ''], ['PUT', '/kick.wav', WAV], ['GET', '/kick.wav'], ['DELETE', '/kick.wav']]) {
    assert.equal((await call(method, route, { body, owner: false })).status, 401, `${method} ${route}`)
  }
})

test('upload, list with the tracks that use each file, listen, delete', async (t) => {
  const { call, dir, audits } = await startApp(t)
  const empty = await call('GET')
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body.samples, [])
  assert.equal(empty.body.limits.maxFileBytes, MAX_SAMPLE_FILE_BYTES)
  assert.ok(empty.body.limits.extensions.includes('wav'))

  // The body is the file whatever its declared type: JSON is not parsed on this path
  const up = await call('PUT', '/kick.wav', { body: WAV, type: 'application/json' })
  assert.equal(up.status, 201)
  assert.equal(up.body.sample.name, 'kick.wav')
  assert.equal(up.body.sample.ref, 'samples/kick.wav')
  assert.equal(up.body.sample.type, 'wav')
  assert.equal(up.body.sample.size, WAV.length)
  assert.deepEqual(fs.readFileSync(path.join(dir, 'kick.wav')), WAV)
  assert.deepEqual(audits.mock.calls[0].arguments.slice(1), ['audio.sample.upload', 'kick.wav', { bytes: WAV.length, type: 'wav' }])
  assert.equal((await call('PUT', '/hat.ogg', { body: OGG })).status, 201)
  assert.equal((await call('PUT', '/loop.mp3', { body: MP3 })).status, 201)
  // Nothing is left behind by the uploads
  assert.deepEqual(fs.readdirSync(dir).sort(), ['hat.ogg', 'kick.wav', 'loop.mp3'])

  const listed = await call('GET')
  assert.deepEqual(listed.body.samples.map(s => [s.name, s.type, s.usable, s.usedBy.map(u => u.id)]), [
    ['hat.ogg', 'ogg', true, ['strudel-drums']],
    ['kick.wav', 'wav', true, ['strudel-drums', 'strudel-kick']],
    ['loop.mp3', 'mp3', true, []]
  ])
  assert.deepEqual(listed.body.samples[1].usedBy[1], { id: 'strudel-kick', mood: 'calm' })

  const file = await call('GET', '/kick.wav')
  assert.equal(file.status, 200)
  assert.equal(file.headers.get('content-type'), 'audio/wav')
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(file.body, WAV)

  const gone = await call('DELETE', '/loop.mp3')
  assert.equal(gone.status, 200)
  assert.deepEqual(gone.body, { success: true, name: 'loop.mp3', usedBy: [] })
  assert.equal(fs.existsSync(path.join(dir, 'loop.mp3')), false)
  assert.equal((await call('GET', '/loop.mp3')).status, 404)
  assert.equal((await call('DELETE', '/loop.mp3')).status, 404)
})

test('a file in use is deleted only with force, after saying which tracks use it', async (t) => {
  const { call, dir, audits } = await startApp(t)
  await call('PUT', '/kick.wav', { body: WAV })
  const refused = await call('DELETE', '/kick.wav')
  assert.equal(refused.status, 409)
  assert.match(refused.body.error, /2 tracks use kick\.wav/)
  assert.deepEqual(refused.body.usedBy.map(u => u.id), ['strudel-drums', 'strudel-kick'])
  assert.ok(fs.existsSync(path.join(dir, 'kick.wav')))

  const forced = await call('DELETE', '/kick.wav?force=true')
  assert.equal(forced.status, 200)
  assert.deepEqual(forced.body.usedBy.map(u => u.id), ['strudel-drums', 'strudel-kick'])
  assert.equal(fs.existsSync(path.join(dir, 'kick.wav')), false)
  assert.deepEqual(audits.mock.calls.at(-1).arguments.slice(1), ['audio.sample.delete', 'kick.wav', { usedBy: 2 }])
})

test('uploads are refused for a bad name, a taken name, a wrong or unknown type, an empty or oversized body', async (t) => {
  const { call, dir } = await startApp(t)
  const bad = await call('PUT', '/my%20kick.wav', { body: WAV })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /letters, digits/)
  assert.equal((await call('PUT', '/kick.txt', { body: WAV })).status, 400)
  assert.equal((await call('PUT', '/..%2Fescape.wav', { body: WAV })).status, 400)

  const unknown = await call('PUT', '/page.wav', { body: Buffer.from('<html><script>x</script></html>') })
  assert.equal(unknown.status, 415)
  assert.match(unknown.body.error, /Not an audio file/)
  const mismatch = await call('PUT', '/hat.wav', { body: OGG })
  assert.equal(mismatch.status, 415)
  assert.match(mismatch.body.error, /OGG audio: name it \.ogg or \.oga or \.opus/)
  assert.equal((await call('PUT', '/hat.opus', { body: OGG })).status, 201)
  assert.equal((await call('PUT', '/beat.aac', { body: AAC })).status, 201)

  assert.equal((await call('PUT', '/none.wav', { body: Buffer.alloc(0) })).status, 400)
  const large = await call('PUT', '/large.wav', { body: Buffer.concat([WAV, Buffer.alloc(MAX_SAMPLE_FILE_BYTES)]) })
  assert.equal(large.status, 413)
  assert.match(large.body.error, /at most 16 MiB/)

  assert.equal((await call('PUT', '/kick.wav', { body: WAV })).status, 201)
  const taken = await call('PUT', '/kick.wav', { body: encodeWav({ sampleRate: 8000, samples: new Float32Array(10) }) })
  assert.equal(taken.status, 409)
  assert.match(taken.body.error, /already exists/)
  // The first upload is kept as it was
  assert.deepEqual(fs.readFileSync(path.join(dir, 'kick.wav')), WAV)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['beat.aac', 'hat.opus', 'kick.wav'])
})

test('files copied in by hand are listed with why a track cannot use them, and can be deleted', async (t) => {
  const { call, dir } = await startApp(t)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'My Kick.wav'), WAV)
  fs.writeFileSync(path.join(dir, 'notes.wav'), 'not audio')
  fs.writeFileSync(path.join(dir, 'snare.mp3'), WAV)
  fs.writeFileSync(path.join(dir, '.hidden.wav'), WAV)
  fs.mkdirSync(path.join(dir, 'folder.wav'))
  fs.symlinkSync(path.join(dir, 'snare.mp3'), path.join(dir, 'link.wav'))

  const { samples } = (await call('GET')).body
  assert.deepEqual(samples.map(s => [s.name, s.usable]), [['My Kick.wav', false], ['notes.wav', false], ['snare.mp3', false]])
  assert.match(samples[0].problem, /letters, digits/)
  assert.match(samples[1].problem, /Not an audio file/)
  assert.match(samples[2].problem, /WAV audio but its name ends in \.mp3/)

  assert.equal((await call('GET', '/link.wav')).status, 404)
  assert.equal((await call('GET', '/folder.wav')).status, 404)
  assert.equal((await call('GET', '/.hidden.wav')).status, 404)
  assert.equal((await call('DELETE', '/My%20Kick.wav')).status, 200)
  assert.equal(fs.existsSync(path.join(dir, 'My Kick.wav')), false)
  // A directory or link of that name still takes the name
  assert.equal((await call('PUT', '/folder.wav', { body: WAV })).status, 409)
})

test('names are exact: a delete or listen in other case is a 404, an upload in other case is taken', async (t) => {
  const { call, dir } = await startApp(t)
  fs.mkdirSync(dir, { recursive: true })
  // Copied in by hand; strudel-drums and strudel-kick name 'samples/kick.wav'
  fs.writeFileSync(path.join(dir, 'Kick.wav'), WAV)
  assert.equal((await call('DELETE', '/KICK.wav?force=true')).status, 404)
  assert.equal((await call('DELETE', '/kick.wav?force=true')).status, 404)
  assert.equal((await call('GET', '/kick.wav')).status, 404)
  assert.ok(fs.existsSync(path.join(dir, 'Kick.wav')))
  const taken = await call('PUT', '/KICK.wav', { body: WAV })
  assert.equal(taken.status, 409)
  assert.match(taken.body.error, /^Kick\.wav already exists/)
  assert.deepEqual(fs.readdirSync(dir), ['Kick.wav'])

  // On a case-insensitive disk 'samples/kick.wav' plays Kick.wav, so it counts as used
  const [entry] = (await call('GET')).body.samples
  assert.deepEqual(entry.usedBy.map(u => u.id), ['strudel-drums', 'strudel-kick'])
  const refused = await call('DELETE', '/Kick.wav')
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.body.usedBy.map(u => u.id), ['strudel-drums', 'strudel-kick'])
  assert.equal((await call('DELETE', '/Kick.wav?force=true')).status, 200)
})

test('the atomic writer\'s leftover temp files are not listed', async (t) => {
  const { call, dir } = await startApp(t)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'kick.wav.123.0.tmp'), WAV)
  assert.deepEqual((await call('GET')).body.samples, [])
  assert.equal((await call('GET', '/kick.wav.123.0.tmp')).status, 404)
})
