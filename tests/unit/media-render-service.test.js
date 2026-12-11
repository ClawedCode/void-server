// Render jobs with a fake harness runner: queueing, statuses, metadata, quality flags and cleanup.
// The video case encodes for real and is skipped without ffmpeg (never downloads it).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const realFfmpeg = require('../../server/services/ffmpeg-service')
const quality = require('../../server/lib/media-quality')
const { createMediaRenderService } = require('../../server/services/media-render-service')
const { RenderCodeError, createHarnessRunner } = require('../../server/lib/media-render/runner')
const { solid, rainbow } = require('./helpers/frames')

const PNG = quality.encodePng(rainbow(32, 32))
const canvasInput = (extra = {}) => ({ kind: 'canvas', code: 'function render() {}', width: 32, height: 32, fps: 10, durationSec: 1, format: 'png', ...extra })

// A runner whose frames come from `frameFor(n)`. With `gate` (a promise), the render job (not the
// preflight) for input seed `gateSeed` waits for it before its first frame.
const fakeRunner = ({ frameFor = () => PNG, gate = null, gateSeed = null, failOpen = null } = {}) => {
  const calls = []
  return {
    calls,
    open: async (params, fn) => {
      calls.push(params)
      if (failOpen) throw failOpen
      const opensForSeed = calls.filter(p => p.seed === params.seed).length
      return fn({
        frame: async (n) => {
          if (gate && params.seed === gateSeed && opensForSeed === 2) await gate
          return frameFor(n)
        }
      })
    }
  }
}

const setup = (t, options = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-render-'))
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  t.mock.method(console, 'log', () => {})
  const events = []
  const service = createMediaRenderService({
    dataDir,
    runner: options.runner || fakeRunner(),
    ffmpeg: options.ffmpeg || realFfmpeg,
    broadcast: (event, payload) => events.push({ event, payload }),
    maxPending: options.maxPending
  })
  return { service, dataDir, root, events, rendersDir: path.join(dataDir, 'media', 'renders') }
}

const rejectsWith = async (promise, status, pattern) => {
  await assert.rejects(promise, (err) => {
    assert.equal(err.status, status, err.message)
    if (pattern) assert.match(err.message, pattern)
    return true
  })
}

const tempLeftovers = (rendersDir) => {
  const tmp = path.join(rendersDir, '.tmp')
  return fs.existsSync(tmp) ? fs.readdirSync(tmp) : []
}

test('a png render is written with its metadata and no temp files', async (t) => {
  const { service, rendersDir, events } = setup(t)
  const input = canvasInput({ atSec: 0.5, seed: 9 })
  const { id } = await service.start(input)
  assert.match(id, /^[A-Za-z0-9_-]+$/)
  await service.idle()

  const record = await service.get(id)
  assert.equal(record.status, 'done')
  assert.equal(record.progress, 1)
  assert.equal(record.file, `${id}.png`)
  assert.equal(record.contentType, 'image/png')
  assert.equal(record.codeSha256, crypto.createHash('sha256').update(input.code).digest('hex'))
  assert.equal(record.code, undefined)
  assert.equal(record.atSec, 0.5)
  assert.equal(record.seed, 9)
  assert.equal(record.size, PNG.length)
  assert.equal(record.quality, null)

  assert.deepEqual(fs.readFileSync(path.join(rendersDir, `${id}.png`)), PNG)
  const stored = JSON.parse(fs.readFileSync(path.join(rendersDir, `${id}.json`), 'utf8'))
  assert.equal(stored.code, undefined)
  assert.equal(stored.id, id)
  assert.ok(stored.createdAt)
  assert.deepEqual(tempLeftovers(rendersDir), [])

  const file = await service.file(id)
  assert.equal(file.path, path.join(rendersDir, `${id}.png`))
  assert.equal(file.contentType, 'image/png')

  const statuses = events.filter(e => e.event === 'media-render:progress' && e.payload.id === id).map(e => e.payload.status)
  assert.deepEqual([...new Set(statuses)], ['queued', 'rendering', 'encoding', 'done'])
  assert.deepEqual((await service.list()).map(r => r.id), [id])
})

test('input is validated before anything runs', async (t) => {
  const runner = fakeRunner()
  const { service } = setup(t, { runner })
  await rejectsWith(service.start({ ...canvasInput(), width: 4 }), 400, /width/)
  assert.equal(runner.calls.length, 0)
})

test('a code error found by the preflight is a 422 and nothing is queued', async (t) => {
  const runner = fakeRunner({ failOpen: new RenderCodeError('render is not defined', { line: 3, column: 7 }) })
  const { service } = setup(t, { runner })
  await assert.rejects(service.start(canvasInput()), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 3)
    return true
  })
  assert.deepEqual(await service.list(), [])
})

test('one render runs at a time and the queue is bounded', async (t) => {
  let release = null
  const gate = new Promise(resolve => { release = resolve })
  const { service } = setup(t, { runner: fakeRunner({ gate, gateSeed: 77 }), maxPending: 2 })
  const first = await service.start(canvasInput({ seed: 77 }))
  const second = await service.start(canvasInput())
  await rejectsWith(service.start(canvasInput()), 429, /queue/i)

  const listed = await service.list()
  assert.deepEqual(listed.map(r => r.status).sort(), ['queued', 'rendering'])
  assert.equal((await service.get(second.id)).status, 'queued')

  // Deleting a queued job takes it out of the queue
  assert.equal(await service.remove(second.id), true)
  assert.equal(await service.get(second.id), null)

  release()
  await service.idle()
  assert.equal((await service.get(first.id)).status, 'done')
  assert.deepEqual((await service.list()).map(r => r.id), [first.id])
})

test('a job that fails mid-render is marked failed and leaves no files', async (t) => {
  // The preflight (first open) passes; the job itself fails on its first frame
  let opens = 0
  const runner = {
    open: async (params, fn) => {
      opens++
      return fn({ frame: async () => { if (opens > 1) throw new RenderCodeError('boom at frame', { line: 2 }); return PNG } })
    }
  }
  const { service, rendersDir } = setup(t, { runner })
  const { id } = await service.start(canvasInput())
  await service.idle()
  const record = await service.get(id)
  assert.equal(record.status, 'failed')
  assert.match(record.error, /boom at frame/)
  assert.equal(record.line, 2)
  assert.deepEqual(fs.readdirSync(rendersDir).filter(n => n !== '.tmp'), [])
  assert.deepEqual(tempLeftovers(rendersDir), [])
  // A failed job can be dismissed
  assert.equal(await service.remove(id), true)
  assert.equal(await service.get(id), null)
})

test('remove deletes a finished render and its metadata; unknown and invalid ids', async (t) => {
  const { service, rendersDir } = setup(t)
  const { id } = await service.start(canvasInput())
  await service.idle()
  assert.equal(await service.remove(id), true)
  assert.deepEqual(fs.readdirSync(rendersDir).filter(n => n !== '.tmp'), [])
  assert.equal(await service.remove(id), false)
  assert.equal(await service.get('nope'), null)
  await rejectsWith(service.get('../etc'), 400)
  await rejectsWith(service.remove('a/b'), 400)
  await rejectsWith(service.file('..'), 400)
})

test('audio must be a file inside the data dir', async (t) => {
  const { service, root, dataDir } = setup(t)
  fs.writeFileSync(path.join(root, 'outside.wav'), 'x')
  fs.mkdirSync(path.join(dataDir, 'audio'))
  const input = canvasInput({ format: 'mp4' })
  await rejectsWith(service.start({ ...input, audio: '../outside.wav' }), 400)
  await rejectsWith(service.start({ ...input, audio: 'audio/missing.wav' }), 404)
  await rejectsWith(service.start({ ...input, audio: 'audio' }), 400)
})

test('video formats need ffmpeg; png does not', async (t) => {
  const noFfmpeg = { isFfmpegAvailable: async () => false, getFfprobePath: async () => { throw new Error('none') } }
  const { service } = setup(t, { ffmpeg: noFfmpeg })
  await rejectsWith(service.start(canvasInput({ format: 'mp4' })), 503, /ffmpeg/)
  await rejectsWith(service.start(canvasInput({ format: 'gif' })), 503, /ffmpeg/)
  const { id } = await service.start(canvasInput())
  await service.idle()
  assert.equal((await service.get(id)).status, 'done')
})

test('three renders need three.js installed', async (t) => {
  const browser = { withPage: () => assert.fail('no page without three.js'), close: async () => {} }
  const { service } = setup(t, { runner: createHarnessRunner({ browser, loadThree: () => null }) })
  await rejectsWith(service.start(canvasInput({ kind: 'three' })), 503, /three\.js is not installed/)
})

test('a flashing render is kept but flagged, with quality results in its metadata', async (t) => {
  if (!(await realFfmpeg.isFfmpegAvailable())) return t.skip('ffmpeg is not installed')
  const black = quality.encodePng(solid(32, 32, [0, 0, 0]))
  const white = quality.encodePng(solid(32, 32, [255, 255, 255]))
  const { service, rendersDir } = setup(t, { runner: fakeRunner({ frameFor: n => (n % 2 ? white : black) }) })
  const { id } = await service.start(canvasInput({ format: 'mp4', fps: 20, durationSec: 1 }))
  await service.idle()
  const record = await service.get(id)
  assert.equal(record.status, 'done', record.error)
  assert.equal(record.flashSafe, false)
  assert.equal(record.quality.flash.passed, false)
  assert.equal(typeof record.quality.score.score, 'number')
  assert.ok(Array.isArray(record.quality.sequence.issues))
  assert.ok(fs.existsSync(path.join(rendersDir, `${id}.mp4`)))
  assert.ok(Math.abs(record.duration - 1) < 0.15, `duration ${record.duration}`)
  assert.equal(record.frames, 20)
  assert.deepEqual(tempLeftovers(rendersDir), [])
})

test('still renders one png frame in memory: no job, no file, never needs ffmpeg', async (t) => {
  const runner = fakeRunner()
  const noFfmpeg = { isFfmpegAvailable: async () => false, getFfprobePath: async () => { throw new Error('missing') } }
  const { service, rendersDir } = setup(t, { runner, ffmpeg: noFfmpeg })
  const png = await service.still(canvasInput({ atSec: 0.5, fps: 10 }))
  assert.ok(png.equals(PNG))
  assert.equal(runner.calls.length, 1)
  assert.equal(runner.calls[0].atSec, 0.5)
  assert.deepEqual(await service.list(), [])
  assert.equal(fs.existsSync(rendersDir), false)
})

test('still takes png input only, validates it and keeps code errors as 422s', async (t) => {
  const { service } = setup(t, { runner: fakeRunner({ failOpen: new RenderCodeError('ReferenceError: x is not defined', { line: 3 }) }) })
  await rejectsWith(service.still(canvasInput({ format: 'mp4' })), 400, /png/)
  await rejectsWith(service.still(canvasInput({ width: 4 })), 400, /width/)
  await assert.rejects(service.still(canvasInput()), (err) => err.status === 422 && err.line === 3)
  const broken = setup(t, { runner: fakeRunner({ failOpen: new Error('browser crashed') }) })
  await rejectsWith(broken.service.still(canvasInput()), 503, /Renderer unavailable/)
})
