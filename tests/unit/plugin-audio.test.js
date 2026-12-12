// The "audio" plugin capability: listing library tracks that have audio, the file of one, adding a WAV as an
// audio-only track (checked, audited, tagged with the plugin), the WAV codec, and the Audio feature switch.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')
const { encodeWav } = require('../../server/lib/audio/wav')

const tone = (seconds = 0.5, sampleRate = 8000) => {
  const samples = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)
  return encodeWav({ sampleRate, samples })
}

// An in-memory library with the same surface as server/services/audio-library-service.js
const fakeLibrary = (dir) => {
  const tracks = []
  return {
    tracks,
    getAllTracks: async () => tracks,
    findTrackAudio: async (id) => {
      const file = path.join(dir, `${id}.wav`)
      return fs.existsSync(file) ? { file, ext: 'wav', size: fs.statSync(file).size } : null
    },
    addAudioTrack: async (id, wav, metadata) => {
      fs.writeFileSync(path.join(dir, `${id}.wav`), wav)
      const track = { id, mood: 'content-aware', generatedAt: '2026-12-11T00:00:00.000Z', ...metadata }
      tracks.push(track)
      return track
    }
  }
}

const setup = (t, { feature = true } = {}) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-audio-'))
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }))
  const libDir = path.join(dataRoot, 'audio', 'library')
  fs.mkdirSync(libDir, { recursive: true })
  const audioLibrary = fakeLibrary(libDir)
  const audited = []
  const core = {
    dataRoot,
    express,
    audioLibrary,
    features: { isEnabled: (id) => id !== 'audio' || feature, subscribe: () => () => {} },
    audit: { record: (req, action, target, detail) => audited.push({ actor: req?.auditActor, action, target, detail }) }
  }
  const ctx = (capabilities) => buildPluginContext({ manifest: { name: 'void-plugin-demo', capabilities }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  return { ctx, audioLibrary, audited, libDir }
}

test('audio is a known capability, kept in step with the doctor', () => {
  assert.ok(CAPABILITIES.includes('audio'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('audio'))
})

test('audio is undefined unless declared', (t) => {
  const { ctx } = setup(t)
  assert.equal(ctx([]).services.audio, undefined)
  const audio = ctx(['audio']).services.audio
  for (const fn of ['list', 'file', 'add']) assert.equal(typeof audio[fn], 'function', fn)
  assert.equal(typeof audio.wav.parse, 'function')
  assert.equal(typeof audio.wav.encode, 'function')
})

test('add stores a WAV as an audio-only track with its checks, tagged and audited', async (t) => {
  const { ctx, audioLibrary, audited, libDir } = setup(t)
  const { audio } = ctx(['audio']).services
  const wav = tone()
  const track = await audio.add(wav)

  assert.match(track.id, /^demo-\d{8}-[0-9a-f]{6}$/)
  assert.equal(track.source, 'plugin:void-plugin-demo')
  assert.equal(track.render.format, 'wav')
  assert.equal(track.render.size, wav.length)
  assert.equal(track.render.sampleRate, 8000)
  assert.equal(typeof track.render.check.ok, 'boolean')
  assert.equal(track.render.check.stats.durationSec, 0.5)
  assert.deepEqual(fs.readFileSync(path.join(libDir, `${track.id}.wav`)), wav)
  assert.equal(audioLibrary.tracks.length, 1)
  assert.deepEqual(audited, [{
    actor: { type: 'plugin', label: 'void-plugin-demo' },
    action: 'audio.library.add',
    target: track.id,
    detail: { size: wav.length, durationSec: 0.5 }
  }])
})

test('add refuses anything that is not a non-empty WAV buffer', async (t) => {
  const { ctx, audited } = setup(t)
  const { audio } = ctx(['audio']).services
  await assert.rejects(audio.add('RIFF'), { status: 400 })
  await assert.rejects(audio.add(Buffer.alloc(0)), { status: 400 })
  await assert.rejects(audio.add(Buffer.from('not a wav file at all')), { status: 415 })
  assert.deepEqual(audited, [])
})

test('list returns only tracks that have an audio file; file finds it by safe id', async (t) => {
  const { ctx, audioLibrary } = setup(t)
  const { audio } = ctx(['audio']).services
  audioLibrary.tracks.push({ id: 'code-only', mood: 'calm', source: 'manual', generatedAt: '2026-01-01T00:00:00Z' })
  const added = await audio.add(tone())

  const listed = await audio.list()
  assert.deepEqual(listed.map(x => x.id), [added.id])
  assert.equal(listed[0].format, 'wav')
  assert.equal(listed[0].source, 'plugin:void-plugin-demo')

  const file = await audio.file(added.id)
  assert.equal(file.contentType, 'audio/wav')
  assert.equal(file.format, 'wav')
  assert.equal(path.basename(file.path), `${added.id}.wav`)
  assert.equal(await audio.file('code-only'), null)
  await assert.rejects(audio.file('../index'), { status: 400 })
})

test('the wav codec round-trips 16-bit PCM', (t) => {
  const { ctx } = setup(t)
  const { wav } = ctx(['audio']).services.audio
  const decoded = wav.parse(wav.encode({ sampleRate: 8000, samples: new Float32Array([0, 0.5, -0.5]) }))
  assert.equal(decoded.sampleRate, 8000)
  assert.deepEqual([...decoded.samples].map(v => Math.round(v * 100) / 100), [0, 0.5, -0.5])
})

test('every call answers 503 while the Audio feature is off', async (t) => {
  const { ctx } = setup(t, { feature: false })
  const { audio } = ctx(['audio']).services
  await assert.rejects(audio.list(), { status: 503, message: /Audio is turned off/ })
  await assert.rejects(audio.file('abc'), { status: 503 })
  await assert.rejects(audio.add(tone()), { status: 503 })
})
