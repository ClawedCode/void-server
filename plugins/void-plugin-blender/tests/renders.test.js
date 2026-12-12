// Render jobs (server/renders.js): one at a time with a short waiting list, Blender run through the fixed
// argument list with the validated job in a file, progress from Blender's output, MP4 encoding through
// ffmpeg, the quality gates (a video that fails flash safety is flagged, never offered), cancel, delete and
// restart recovery. Blender, ffmpeg and the quality gates are fakes here.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const lib = require('./support/core-lib')
const { createFakeBlender } = require('./support/fake-blender')
const { buildArgs } = require('../server/blender')
const { createRenders, LIMITS } = require('../server/renders')

const SCRIPT = path.join(__dirname, '..', 'blender', 'studio.py')

const setup = (t, { blenderAvailable = true, ffmpegAvailable = true, flashSafe = true, checkFails = false, timeoutMs } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-renders-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const fake = createFakeBlender()
  const events = []
  const checks = []
  const encodes = []
  const ffmpeg = {
    ffmpegToolsAvailable: async () => ffmpegAvailable,
    runFfmpeg: async (args) => {
      encodes.push(args)
      fs.writeFileSync(args.at(-1), 'mp4 bytes')
      return { code: 0, stderr: '' }
    }
  }
  const media = {
    check: async ({ path: file }) => {
      checks.push(file)
      if (checkFails) throw Object.assign(new Error('ffprobe went away'), { status: 503 })
      return file.endsWith('.png')
        ? { kind: 'image', passed: true, issues: [], metrics: { meanLuminance: 120 } }
        : {
            kind: 'video',
            flashSafe,
            flash: { passed: flashSafe, maxFlashesPerSecond: flashSafe ? 0 : 6, worstWindow: flashSafe ? null : { startSec: 0, endSec: 1 } },
            score: { score: 88, issues: [] },
            sequence: { passed: true, issues: [] }
          }
    }
  }
  const blender = { detect: async () => (blenderAvailable ? { available: true, path: '/Applications/Blender.app/Contents/MacOS/Blender', version: '5.3.0' } : { available: false, reason: 'Blender was not found' }) }
  const logs = []
  const renders = createRenders({
    dir: path.join(root, 'renders'),
    workRoot: path.join(root, 'work'),
    lib,
    blender,
    run: fake.run,
    script: SCRIPT,
    ffmpeg,
    media,
    emit: (payload) => events.push(payload),
    log: { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) },
    ...(timeoutMs ? { timeoutMs } : {})
  })
  return { root, fake, events, checks, encodes, renders, logs }
}

// Resolves once Blender (the fake) has been started n times
const blenderStarted = async (fake, n = 1) => {
  for (let i = 0; i < 1000 && fake.runs.length < n; i++) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(fake.runs.length, n)
}

const started = async (setupResult) => {
  await setupResult.renders.init()
  return setupResult
}

test('a PNG still: Blender gets the fixed arguments, the job file holds only validated values, the result is checked', async (t) => {
  const { renders, fake, events, checks, root } = await started(setup(t))
  const text = '"; rm -rf ~ # $(id) __import__(\'os\')'
  const created = await renders.create({ scene: 'title', params: { text, width: 320, height: 180 } })
  assert.equal(created.status, 'queued')
  assert.match(created.id, /^render-\d{8}-[0-9a-f]{6}$/)
  await renders.idle()

  const [run] = fake.runs
  const jobFile = path.join(root, 'work', created.id, 'job.json')
  assert.equal(run.file, '/Applications/Blender.app/Contents/MacOS/Blender')
  assert.deepEqual(run.args, buildArgs({ script: SCRIPT, jobFile }))
  assert.ok(!run.args.some(arg => arg.includes('rm -rf')), 'owner text never becomes an argument')
  assert.equal(run.job.version, 1)
  assert.equal(run.job.params.text, text)
  assert.equal(run.job.params.width, 320)
  assert.equal(run.options.env.OPENAI_API_KEY, undefined)

  const done = await renders.get(created.id)
  assert.equal(done.status, 'done')
  assert.equal(done.contentType, 'image/png')
  assert.equal(done.engine, 'BLENDER_EEVEE')
  assert.equal(done.blenderVersion, '5.3.0')
  assert.equal(done.quality.kind, 'image')
  assert.equal(typeof done.renderMs, 'number')
  assert.ok(fs.existsSync((await renders.fileOf(created.id)).path))
  assert.deepEqual(checks, [(await renders.fileOf(created.id)).path])
  assert.equal(fs.existsSync(path.join(root, 'work', created.id)), false, 'the work directory is removed')
  assert.deepEqual(events.map(e => e.status).filter((s, i, all) => s !== all[i - 1]), ['queued', 'rendering', 'checking', 'done'])
})

test('an MP4: progress from the saved frames, ffmpeg encodes the frame sequence, flash-safe video is done', async (t) => {
  const { renders, events, encodes, checks } = await started(setup(t))
  const { id } = await renders.create({ scene: 'bounce', params: { output: 'mp4', fps: 6, durationSec: 1, width: 128, height: 72 } })
  await renders.idle()
  const progress = events.filter(e => e.status === 'rendering' && e.progress).map(e => e.progress)
  assert.deepEqual(progress.at(-1), { done: 6, total: 6 })
  const [args] = encodes
  assert.deepEqual(args.slice(0, 6), ['-v', 'error', '-y', '-framerate', '6', '-i'])
  assert.match(args[6], /frames[/\\]f_%04d\.png$/)
  assert.ok(args.includes('libx264') && args.includes('yuv420p'))
  const render = await renders.get(id)
  assert.equal(render.status, 'done')
  assert.equal(render.contentType, 'video/mp4')
  assert.equal(render.quality.flashSafe, true)
  assert.match(checks[0], /\.mp4$/)
  assert.deepEqual(events.map(e => e.status).filter((s, i, all) => s !== all[i - 1]), ['queued', 'rendering', 'encoding', 'checking', 'done'])
})

test('a video that fails flash safety is flagged and never served', async (t) => {
  const { renders } = await started(setup(t, { flashSafe: false }))
  const { id } = await renders.create({ scene: 'bounce', params: { output: 'mp4', fps: 6, durationSec: 1 } })
  await renders.idle()
  const render = await renders.get(id)
  assert.equal(render.status, 'flagged')
  assert.equal(render.quality.flashSafe, false)
  assert.deepEqual(render.quality.flash.worstWindow, { startSec: 0, endSec: 1 })
  await assert.rejects(renders.fileOf(id), (err) => err.status === 409)
})

test('a video whose flash check cannot run is flagged too', async (t) => {
  const { renders } = await started(setup(t, { checkFails: true }))
  const { id } = await renders.create({ scene: 'bounce', params: { output: 'mp4', fps: 6, durationSec: 1 } })
  await renders.idle()
  const render = await renders.get(id)
  assert.equal(render.status, 'flagged')
  assert.match(render.error, /flash check could not run/)
})

test('a still whose frame check cannot run is still done, with the reason kept', async (t) => {
  const { renders } = await started(setup(t, { checkFails: true }))
  const { id } = await renders.create({ scene: 'bounce' })
  await renders.idle()
  const render = await renders.get(id)
  assert.equal(render.status, 'done')
  assert.match(render.qualityError, /ffprobe went away/)
})

test('a job the script refuses, a crash and a timeout fail with a plain reason', async (t) => {
  const refused = await started(setup(t))
  refused.fake.set('refuse')
  const a = await refused.renders.create({ scene: 'bounce' })
  await refused.renders.idle()
  assert.equal((await refused.renders.get(a.id)).status, 'failed')
  assert.equal((await refused.renders.get(a.id)).error, 'The studio script refused the job: width must be between 64 and 1920')

  refused.fake.set('crash')
  const b = await refused.renders.create({ scene: 'bounce' })
  await refused.renders.idle()
  assert.match((await refused.renders.get(b.id)).error, /exit 1.*RuntimeError: Error: no GPU/)

  const slow = await started(setup(t, { timeoutMs: 50 }))
  slow.fake.set('hang')
  const c = await slow.renders.create({ scene: 'bounce' })
  await slow.renders.idle()
  assert.match((await slow.renders.get(c.id)).error, /timed out/)
})

test('cancel: a waiting render never runs; a running one is killed and leaves nothing behind', async (t) => {
  const { renders, fake, root } = await started(setup(t))
  fake.set('gate')
  const first = await renders.create({ scene: 'bounce' })
  const second = await renders.create({ scene: 'title' })
  await blenderStarted(fake)
  assert.equal((await renders.get(first.id)).status, 'rendering')

  assert.equal((await renders.cancel(second.id)).status, 'cancelled')
  assert.equal((await renders.cancel(first.id)).status, 'cancelled')
  await renders.idle()
  assert.equal(fake.runs.length, 1, 'the waiting render never started')
  assert.equal(fake.runs[0].killed, true)
  assert.equal((await renders.get(first.id)).status, 'cancelled')
  assert.equal(fs.existsSync(path.join(root, 'work', first.id)), false)
  await assert.rejects(renders.cancel(first.id), (err) => err.status === 409)
})

test('limits: a short waiting list (429) and a cap on kept renders (409)', async (t) => {
  const { renders, fake } = await started(setup(t))
  fake.set('gate')
  await renders.create({ scene: 'bounce' })
  await blenderStarted(fake)
  for (let i = 0; i < LIMITS.waiting; i++) await renders.create({ scene: 'bounce' })
  await assert.rejects(renders.create({ scene: 'bounce' }), (err) => err.status === 429)

  const full = await started(setup(t))
  for (let i = 0; i < LIMITS.kept; i++) {
    const id = `render-20260101-${String(i).padStart(6, '0')}`
    fs.writeFileSync(path.join(full.root, 'renders', `${id}.json`), JSON.stringify({ id, status: 'done', createdAt: '2026-01-01T00:00:00Z' }))
  }
  await assert.rejects(full.renders.create({ scene: 'bounce' }), (err) => err.status === 409)
  fake.set('ok')
  fake.release()
  await renders.idle()
})

test('create refuses bad input, a missing Blender (503) and an MP4 without ffmpeg (503)', async (t) => {
  const ok = await started(setup(t))
  await assert.rejects(ok.renders.create({ scene: 'bounce', params: { width: 99999 } }), (err) => err.status === 400)
  await assert.rejects(ok.renders.create({ scene: 'bounce', code: 'import os' }), (err) => err.status === 400)

  const noBlender = await started(setup(t, { blenderAvailable: false }))
  await assert.rejects(noBlender.renders.create({ scene: 'bounce' }), (err) => err.status === 503 && /not found/.test(err.message))

  const noFfmpeg = await started(setup(t, { ffmpegAvailable: false }))
  await assert.rejects(noFfmpeg.renders.create({ scene: 'bounce', params: { output: 'mp4' } }), (err) => err.status === 503 && /ffmpeg/.test(err.message))
  assert.equal((await noFfmpeg.renders.create({ scene: 'bounce' })).status, 'queued', 'a still needs no ffmpeg')
})

test('remove deletes a finished render, not a running one; bad ids are a 400', async (t) => {
  const { renders, fake } = await started(setup(t))
  const { id } = await renders.create({ scene: 'bounce' })
  await renders.idle()
  const file = (await renders.fileOf(id)).path
  await renders.remove(id)
  assert.equal(fs.existsSync(file), false)
  await assert.rejects(renders.get(id), (err) => err.status === 404)

  fake.set('gate')
  const running = await renders.create({ scene: 'bounce' })
  await blenderStarted(fake, 2)
  await assert.rejects(renders.remove(running.id), (err) => err.status === 409)
  fake.release()
  await renders.idle()

  for (const bad of ['../x', 'render-1', '__proto__']) await assert.rejects(renders.get(bad), (err) => err.status === 400)
})

test('init: renders a restart interrupted are failed and stale work directories removed', async (t) => {
  const s = setup(t)
  fs.mkdirSync(path.join(s.root, 'renders'), { recursive: true })
  fs.mkdirSync(path.join(s.root, 'work', 'render-20260101-abcdef', 'frames'), { recursive: true })
  for (const [id, status] of [['render-20260101-aaaaaa', 'rendering'], ['render-20260101-bbbbbb', 'queued'], ['render-20260101-cccccc', 'done']]) {
    fs.writeFileSync(path.join(s.root, 'renders', `${id}.json`), JSON.stringify({ id, status, createdAt: '2026-01-01T00:00:00Z' }))
  }
  await s.renders.init()
  assert.equal((await s.renders.get('render-20260101-aaaaaa')).status, 'failed')
  assert.equal((await s.renders.get('render-20260101-bbbbbb')).status, 'failed')
  assert.equal((await s.renders.get('render-20260101-cccccc')).status, 'done')
  assert.equal(fs.existsSync(path.join(s.root, 'work', 'render-20260101-abcdef')), false)
  assert.deepEqual((await s.renders.list()).map(r => r.id).length, 3)
})
