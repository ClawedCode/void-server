// GET /api/audio/library/:trackId/analysis: owner only; analyses the track's audio file (WAV, or another
// format through ffmpeg when it is installed), caches the result by the file's sha256.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

// The audio services resolve data/ when loaded: point them at a fresh directory first
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'soundtrack-routes-'))
process.env.VOID_DATA_DIR = DATA

require('../../server/lib/async-routes')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const ffmpegService = require('../../server/services/ffmpeg-service')
const audioRoutes = require('../../server/routes/audio')
const { encodeWav } = require('../../server/lib/audio/wav')
const { decode } = require('../../server/lib/audio/soundtrack-analysis')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'soundtrack-routes-key-')))

const LIBRARY = path.join(DATA, 'audio', 'library')
const CACHE = path.join(DATA, 'audio', 'analysis')

const tone = (hz, seconds = 0.5, sampleRate = 22050) => {
  const samples = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / sampleRate)
  return encodeWav({ sampleRate, samples })
}

const TRACKS = ['wav-track', 'mp3-track', 'silent-track', 'broken-track']
fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({
  version: 2,
  moods: {},
  tracks: TRACKS.map(id => ({ id, mood: 'ambient' }))
}))
for (const id of TRACKS) fs.writeFileSync(path.join(LIBRARY, `${id}.json`), JSON.stringify({ id, mood: 'ambient' }))
const WAV = tone(1000)
fs.writeFileSync(path.join(LIBRARY, 'wav-track.wav'), WAV)
fs.writeFileSync(path.join(LIBRARY, 'mp3-track.mp3'), Buffer.from('ID3\u0004 pretend mpeg audio'))
fs.writeFileSync(path.join(LIBRARY, 'broken-track.wav'), Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEjunk'))

const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/audio', audioRoutes)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const base = `http://127.0.0.1:${server.address().port}/api/audio/library`
  return async (trackId, { owner = true } = {}) => {
    const res = await fetch(`${base}/${trackId}/analysis`, { headers: owner ? { authorization: `Bearer ${getKey()}` } : {} })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
}

test('analysis needs the owner', async (t) => {
  const call = await startApp(t)
  assert.equal((await call('wav-track', { owner: false })).status, 401)
})

test('analyses a WAV track and caches it by the file hash', async (t) => {
  const call = await startApp(t)
  const first = await call('wav-track')
  assert.equal(first.status, 200)
  assert.equal(first.body.success, true)
  assert.equal(first.body.cached, false)
  const analysis = decode(first.body.analysis)
  assert.equal(analysis.sampleRate, 22050)
  assert.equal(analysis.frameCount, 15)
  assert.ok(analysis.planes.mid[7] > 200)

  const hash = crypto.createHash('sha256').update(WAV).digest('hex')
  const cacheFile = path.join(CACHE, `${hash}.json`)
  assert.ok(fs.existsSync(cacheFile))
  const second = await call('wav-track')
  assert.equal(second.body.cached, true)
  assert.deepEqual(second.body.analysis, first.body.analysis)

  // A stale cache entry (older format version) is replaced
  fs.writeFileSync(cacheFile, JSON.stringify({ ...first.body.analysis, version: 0 }))
  const third = await call('wav-track')
  assert.equal(third.body.cached, false)
  assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).version, 1)
})

test('other formats answer 415 without ffmpeg', async (t) => {
  const call = await startApp(t)
  t.mock.method(ffmpegService, 'isFfmpegAvailable', async () => false)
  const runs = t.mock.method(ffmpegService, 'runFfmpeg', async () => { throw new Error('must not run') })
  const res = await call('mp3-track')
  assert.equal(res.status, 415)
  assert.match(res.body.error, /WAV/)
  assert.equal(runs.mock.callCount(), 0)
})

test('other formats are transcoded to a temporary WAV when ffmpeg is installed', async (t) => {
  const call = await startApp(t)
  t.mock.method(ffmpegService, 'isFfmpegAvailable', async () => true)
  let outFile = null
  const runs = t.mock.method(ffmpegService, 'runFfmpeg', async (args) => {
    outFile = args[args.length - 1]
    fs.writeFileSync(outFile, tone(50, 0.5, 8000))
    return { code: 0, stderr: '' }
  })
  const res = await call('mp3-track')
  assert.equal(res.status, 200)
  const args = runs.mock.calls[0].arguments[0]
  assert.ok(Array.isArray(args))
  assert.equal(args[args.indexOf('-i') + 1], path.join(LIBRARY, 'mp3-track.mp3'))
  assert.equal(decode(res.body.analysis).sampleRate, 8000)
  assert.equal(fs.existsSync(path.dirname(outFile)), false, 'temporary directory removed')
})

test('audio ffmpeg cannot decode answers 415 and leaves no temporary files', async (t) => {
  const call = await startApp(t)
  fs.rmSync(CACHE, { recursive: true, force: true }) // an earlier test cached this file
  t.mock.method(ffmpegService, 'isFfmpegAvailable', async () => true)
  let outFile = null
  t.mock.method(ffmpegService, 'runFfmpeg', async (args) => {
    outFile = args[args.length - 1]
    throw new Error('ffmpeg exited with code 1: Invalid data found when processing input')
  })
  const res = await call('mp3-track')
  assert.equal(res.status, 415)
  assert.match(res.body.error, /could not decode/)
  assert.equal(fs.existsSync(path.dirname(outFile)), false)
})

test('missing tracks, missing audio, bad ids and unreadable WAVs are refused', async (t) => {
  const call = await startApp(t)
  t.mock.method(ffmpegService, 'isFfmpegAvailable', async () => false)
  assert.equal((await call('no-such-track')).status, 404)
  const silent = await call('silent-track')
  assert.equal(silent.status, 404)
  assert.match(silent.body.error, /no audio file/)
  assert.equal((await call('bad.id')).status, 400)
  assert.equal((await call('..%2F..%2Fetc')).status, 400)
  const broken = await call('broken-track')
  assert.equal(broken.status, 415)
  assert.match(broken.body.error, /fmt/)
})
