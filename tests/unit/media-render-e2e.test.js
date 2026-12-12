// End to end: real headless Chromium and ffmpeg on tiny renders (32x32, 10 frames). Skipped
// cleanly when either is missing (ffmpeg is never downloaded).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { findChrome } = require('../../server/services/chrome-finder')
const ffmpeg = require('../../server/services/ffmpeg-service')
const { encodeWav } = require('../../server/lib/audio/wav')
const { createMediaRenderService } = require('../../server/services/media-render-service')
const { createHarnessRunner, createMediaBrowser } = require('../../server/lib/media-render/runner')
const { loadThreeModules } = require('../../server/lib/media-render/harness')
const { validateRenderInput } = require('../../server/lib/media-render/validate')

const chromiumAvailable = !!findChrome()
let ffmpegAvailable = false
let root = null
let dataDir = null
let service = null
let runner = null
let browser = null

// Uses every clock and random source the shim replaces, so any wall-clock leak shows up as a diff
const CANVAS = `
let rafTime = 0
let ticks = 0
requestAnimationFrame(function loop (ts) { rafTime = ts; requestAnimationFrame(loop) })
setInterval(() => { ticks++ }, 50)
function render (ctx, { width, height, t, frame, random }) {
  ctx.fillStyle = 'hsl(' + Math.floor(t * 300) + ', 80%, 50%)'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = 'white'
  ctx.fillRect((Date.now() % 1000) / 1000 * width, random() * height, 6, 6)
  ctx.fillRect(Math.random() * width, (performance.now() / 10) % height, 4, 4)
  ctx.fillRect((rafTime / 20) % width, ticks % height, 3, 3)
}`

const GLSL = `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  fragColor = vec4(uv, 0.5 + 0.5 * sin(iTime * 6.0), 1.0);
}`

const THREE_CODE = `function setup ({ THREE, width, height }) {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x203040)
  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 10)
  camera.position.z = 3
  const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshNormalMaterial())
  scene.add(cube)
  return { scene, camera, update (t) { cube.rotation.y = t * 2 } }
}`

const input = (extra) => ({ kind: 'canvas', code: CANVAS, width: 32, height: 32, fps: 10, durationSec: 1, format: 'mp4', ...extra })

test.before(async () => {
  ffmpegAvailable = await ffmpeg.isFfmpegAvailable()
  if (!chromiumAvailable) return
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-render-e2e-'))
  dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  browser = createMediaBrowser()
  runner = createHarnessRunner({ browser, frameTimeoutMs: 3000, readyTimeoutMs: 15000 })
  service = createMediaRenderService({ dataDir, runner, broadcast: () => {} })
})

test.after(async () => {
  if (browser) await browser.close()
  if (root) fs.rmSync(root, { recursive: true, force: true })
})

const needs = ({ video = true } = {}) => (fn) => async (t) => {
  if (!chromiumAvailable) return t.skip('Chromium is not installed')
  if (video && !ffmpegAvailable) return t.skip('ffmpeg is not installed')
  t.mock.method(console, 'log', () => {})
  return fn(t)
}

const render = async (extra) => {
  const { id } = await service.start(input(extra))
  await service.idle()
  const record = await service.get(id)
  assert.equal(record.status, 'done', record.error)
  return { record, file: path.join(dataDir, 'media', 'renders', record.file) }
}

const probe = async (file, entries = 'stream=codec_type,codec_name,width,height,nb_read_frames:format=duration') => {
  const { stdout } = await ffmpeg.runFfprobe(['-v', 'error', '-count_frames', '-show_entries', entries, '-of', 'json', file])
  return JSON.parse(stdout)
}

const frameHashes = async (params) => {
  const hashes = []
  await runner.open(validateRenderInput(params), async (harness) => {
    for (let n = 0; n < 10; n++) hashes.push(crypto.createHash('sha256').update(await harness.frame(n, n / 10)).digest('hex'))
  })
  return hashes
}

test('the same canvas input renders identical frames, and frames change over time', needs({ video: false })(async () => {
  const first = await frameHashes(input())
  const second = await frameHashes(input())
  assert.deepEqual(first, second)
  assert.ok(new Set(first).size > 5, 'the animation should move')
  assert.notDeepEqual(await frameHashes(input({ seed: 2 })), first)
}))

test('the same GLSL input renders identical frames', needs({ video: false })(async () => {
  const params = input({ kind: 'glsl', code: GLSL })
  assert.deepEqual(await frameHashes(params), await frameHashes(params))
}))

test('canvas to mp4: 10 frames of 32x32 H.264 with quality results', needs()(async () => {
  const { record, file } = await render({})
  const info = await probe(file)
  const video = info.streams.find(s => s.codec_type === 'video')
  assert.equal(video.codec_name, 'h264')
  assert.equal(video.width, 32)
  assert.equal(video.height, 32)
  assert.equal(Number(video.nb_read_frames), 10)
  assert.equal(record.flashSafe, true)
  assert.equal(typeof record.quality.score.score, 'number')
}))

test('canvas to gif: 10 frames', needs()(async () => {
  const { file } = await render({ format: 'gif' })
  const video = (await probe(file)).streams[0]
  assert.equal(video.codec_name, 'gif')
  assert.equal(Number(video.nb_read_frames), 10)
  assert.equal(video.width, 32)
}))

test('canvas to png: one 32x32 frame at atSec', needs({ video: false })(async () => {
  const { record, file } = await render({ format: 'png', atSec: 0.5, durationSec: undefined })
  const png = fs.readFileSync(file)
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47])
  assert.equal(png.readUInt32BE(16), 32)
  assert.equal(png.readUInt32BE(20), 32)
  assert.equal(record.atSec, 0.5)
}))

test('glsl to webm with odd size', needs()(async () => {
  const { file } = await render({ kind: 'glsl', code: GLSL, format: 'webm', width: 33, height: 31 })
  const video = (await probe(file)).streams[0]
  assert.equal(video.codec_name, 'vp9')
  assert.equal(Number(video.nb_read_frames), 10)
}))

test('audio is muxed and cut to the video length', needs()(async () => {
  // 3 s of a 440 Hz tone; the video is 1 s
  const sampleRate = 8000
  const samples = Float32Array.from({ length: sampleRate * 3 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 440 * i / sampleRate))
  fs.mkdirSync(path.join(dataDir, 'audio'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'audio', 'tone.wav'), encodeWav({ sampleRate, samples }))
  const { record, file } = await render({ audio: 'audio/tone.wav' })
  const info = await probe(file)
  const audio = info.streams.find(s => s.codec_type === 'audio')
  assert.equal(audio.codec_name, 'aac')
  assert.ok(Number(info.format.duration) < 1.3, `duration ${info.format.duration}`)
  assert.equal(record.audio, 'audio/tone.wav')
}))

test('a shader compile error is a 422 naming the line', needs({ video: false })(async () => {
  const code = 'void mainImage(out vec4 o, in vec2 p) {\n  o = vec4(1.0);\n  o.x = notDeclared;\n}'
  await assert.rejects(service.start(input({ kind: 'glsl', code })), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 3)
    assert.match(err.message, /notDeclared/)
    return true
  })
}))

test('canvas syntax and runtime errors are 422s naming the line', needs({ video: false })(async () => {
  await assert.rejects(service.start(input({ code: 'function render(ctx) {\n  ctx.fillRect(0, 0, 1, 1\n}' })), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 2)
    assert.match(err.message, /^SyntaxError: missing \) after argument list \(line 2/)
    return true
  })
  await assert.rejects(service.start(input({ code: 'function render(ctx) {\n\n  missingFn()\n}' })), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 3)
    assert.match(err.message, /missingFn/)
    return true
  })
  await assert.rejects(service.start(input({ code: 'const x = 1' })), /render/)
}))

test('code that never returns is stopped', needs({ video: false })(async () => {
  const started = Date.now()
  // A short frame timeout keeps the wait small; code that never returns exceeds any timeout
  const quick = createMediaRenderService({ dataDir, runner: createHarnessRunner({ browser, frameTimeoutMs: 1000, readyTimeoutMs: 15000 }), broadcast: () => {} })
  await assert.rejects(quick.start(input({ code: 'function render() { for (;;) {} }' })), (err) => {
    assert.equal(err.status, 422)
    assert.match(err.message, /took longer/)
    return true
  })
  assert.ok(Date.now() - started < 15000)
  // The browser still works afterwards
  assert.equal((await frameHashes(input())).length, 10)
}))

test('three.js scenes render from the local copy', needs({ video: false })(async (t) => {
  if (!loadThreeModules()) return t.skip('three is not installed')
  const { file } = await render({ kind: 'three', code: THREE_CODE, format: 'png', durationSec: undefined, atSec: 0.25 })
  const png = fs.readFileSync(file)
  assert.equal(png.readUInt32BE(16), 32)
}))
