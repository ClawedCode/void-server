// With the real Blender, when this machine has one (every test skips cleanly otherwise: CI has none):
// the bundled Python validator agrees with the JS one on the shared cases, the studio script refuses bad job
// files before building anything, and each scene renders headless through the plugin's routes, the real
// runner and the real quality gates (plus a short MP4 when ffmpeg is installed).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
require('./support/core-lib')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const ffmpegService = require('../../../server/services/ffmpeg-service')
const cases = require('./support/job-cases.json')
const { createBlender, createRunner, buildArgs, blenderEnv } = require('../server/blender')
const { validateJob } = require('../server/schema')
const plugin = require('../server')

const STUDIO = path.join(__dirname, '..', 'blender', 'studio.py')
const CASES_SCRIPT = path.join(__dirname, 'support', 'validate_cases.py')
const run = createRunner()

let found = null
const blenderFound = async () => {
  found = found || await createBlender({ getSettings: async () => ({ blenderPath: null }), run }).detect()
  return found
}
const skipWithout = async (t) => {
  const status = await blenderFound()
  if (!status.available) t.skip(`Blender is not available here: ${status.reason}`)
  return status.available
}

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-real-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const runPython = async (dir, script, extra) => {
  const result = await run(found.path, ['-b', '--factory-startup', '-noaudio', '--disable-autoexec', '--python-exit-code', '1', '--python', script, '--', ...extra], { timeout: 120000, env: blenderEnv(dir) }).done
  assert.equal(result.ok, true, result.stderr)
}

// Job-file bodies JSON values cannot express, refused by the Python reader
const RAW = [
  { name: 'NaN', text: '{"version": 1, "scene": "bounce", "params": {"width": NaN}}' },
  { name: 'Infinity', text: '{"version": 1, "scene": "bounce", "params": {"durationSec": Infinity}}' },
  { name: 'duplicate key', text: '{"version": 1, "scene": "bounce", "scene": "title"}' },
  { name: 'truncated', text: '{"version": 1, "scene": "bou' },
  { name: 'huge number', text: '{"version": 1, "scene": "bounce", "params": {"width": 1e400}}' }
]

test('the Python validator decides every shared case like the JS validator', async (t) => {
  if (!(await skipWithout(t))) return
  const dir = tmpDir(t)
  const rawFile = path.join(dir, 'raw.json')
  const outFile = path.join(dir, 'out.json')
  fs.writeFileSync(rawFile, JSON.stringify(RAW))
  await runPython(dir, CASES_SCRIPT, [path.join(__dirname, 'support', 'job-cases.json'), rawFile, outFile])
  const out = JSON.parse(fs.readFileSync(outFile, 'utf8'))

  cases.valid.forEach((c, i) => {
    assert.equal(out.valid[i].ok, true, `${c.name}: ${out.valid[i].error}`)
    assert.deepEqual(out.valid[i].value.params, validateJob(c.job).params, c.name)
  })
  cases.invalid.forEach((c, i) => assert.equal(out.invalid[i].ok, false, `${c.name} must be refused`))
  RAW.forEach((r, i) => assert.equal(out.raw[i].ok, false, `${r.name} must be refused`))
})

test('the studio script refuses a bad job file before building anything', async (t) => {
  if (!(await skipWithout(t))) return
  const bad = {
    'not-json': '{"version": 1, "scene": ',
    'nan-width': '{"version": 1, "scene": "bounce", "params": {"width": NaN}}',
    'code-field': '{"version": 1, "scene": "title", "code": "import os; os.system(\'touch PWNED\')"}',
    'unknown-scene': '{"version": 1, "scene": "../../etc/passwd"}',
    'text-newline': '{"version": 1, "scene": "title", "params": {"text": "a\\nimport os"}}'
  }
  for (const [name, text] of Object.entries(bad)) {
    const dir = tmpDir(t)
    const jobFile = path.join(dir, 'job.json')
    fs.writeFileSync(jobFile, text)
    const result = await run(found.path, buildArgs({ script: STUDIO, jobFile }), { timeout: 120000, env: blenderEnv(dir) }).done
    assert.equal(result.ok, false, name)
    assert.equal(result.code, 3, `${name}: ${result.stderr}`)
    assert.match(result.stderr, /^STUDIO_ERROR /m, name)
    assert.deepEqual(fs.readdirSync(dir), ['job.json'], `${name}: nothing was rendered or written`)
  }
})

// ---- end to end through the plugin ----

let call = null

const startPlugin = async (t) => {
  const dataRoot = tmpDir(t)
  const context = buildPluginContext({
    manifest: JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8')),
    pluginName: 'void-plugin-blender',
    mountPath: '/blender',
    core: {
      dataRoot,
      express,
      ffmpegService,
      mediaRender: { get: async () => null },
      features: { isEnabled: () => true, subscribe: () => () => {} },
      audit: { record: () => {} }
    }
  })
  context.guards.requireOwner = (req, res, next) => next()
  context.services.broadcast = () => {}
  const app = express()
  app.use(express.json())
  await plugin(app, context)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/blender${route}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    return { status: res.status, body: (res.headers.get('content-type') || '').includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) }
  }
}

const renderThrough = async (input) => {
  const created = await call('POST', '/renders', input)
  assert.equal(created.status, 202, JSON.stringify(created.body))
  const { id } = created.body.render
  for (let i = 0; i < 1200; i++) {
    const { body } = await call('GET', `/renders/${id}`)
    if (!['queued', 'rendering', 'encoding', 'checking'].includes(body.render.status)) return body.render
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`render ${id} did not finish`)
}

test('each scene renders a small PNG still headless and goes through the frame check', async (t) => {
  if (!(await skipWithout(t))) return
  await startPlugin(t)
  const stills = [
    { scene: 'character', params: { width: 160, height: 90, atSec: 0.5 } },
    { scene: 'bounce', params: { width: 160, height: 90, shape: 'torus', look: 'flat' } },
    { scene: 'title', params: { width: 160, height: 90, text: 'Hi $(id)', motion: 'spin', atSec: 0 } }
  ]
  for (const input of stills) {
    const render = await renderThrough(input)
    assert.equal(render.status, 'done', `${input.scene}: ${render.error}`)
    assert.equal(render.quality.kind, 'image')
    const issues = render.quality.issues.join(' ') || 'none'
    t.diagnostic(`${input.scene} ${render.params.look} still: ${render.renderMs} ms (${render.engine}), frame check issues: ${issues}`)
    const file = await call('GET', `/renders/${render.id}/file`)
    assert.equal(file.body.subarray(1, 4).toString(), 'PNG')
  }
})

test('a short MP4 renders, encodes and passes flash safety', async (t) => {
  if (!(await skipWithout(t))) return
  if (!(await ffmpegService.ffmpegToolsAvailable())) return t.skip('ffmpeg is not installed')
  await startPlugin(t)
  const render = await renderThrough({ scene: 'character', params: { output: 'mp4', width: 160, height: 90, fps: 8, durationSec: 1, atSec: 0 } })
  assert.equal(render.status, 'done', render.error)
  assert.equal(render.quality.flashSafe, true)
  assert.equal(render.contentType, 'video/mp4')
  t.diagnostic(`character mp4 (8 frames): ${render.renderMs} ms`)
})
