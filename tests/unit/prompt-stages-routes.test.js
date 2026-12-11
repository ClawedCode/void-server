// Staged prompt and lint routes under /api/prompts, over HTTP, with the AI provider faked and the
// shipped stages plus user stages in a temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-stages-routes-'))
const USER_STAGES = path.join(process.env.VOID_DATA_DIR, 'prompts', 'stages')

// The AI side: resolveProvider is what the stage runner calls; `ai` decides what it returns.
const ai = { calls: [], replies: [], resolveError: null }
const execFile = require.resolve('../../server/services/prompt-executor.js')
require.cache[execFile] = {
  id: execFile,
  filename: execFile,
  loaded: true,
  exports: {
    getAvailableProviders: () => [],
    resolveProvider: async () => (ai.resolveError ? { error: ai.resolveError } : {
      key: 'fake',
      provider: {
        generate: async (prompt, options) => {
          ai.calls.push({ prompt, options })
          return { success: true, content: ai.replies.shift() ?? 'reply' }
        }
      }
    })
  }
}
const router = require('../../server/routes/prompts')

const writeUserStaged = (name, files) => {
  const dir = path.join(USER_STAGES, name)
  fs.mkdirSync(dir, { recursive: true })
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), content)
}
writeUserStaged('mine', {
  'stage-config.json': JSON.stringify({ inputs: ['word'], stages: [{ name: 'echo', tier: 'light', include: ['word'] }] }),
  'echo.md': 'Repeat {{word}}'
})
writeUserStaged('broken', {
  'stage-config.json': JSON.stringify({ stages: [{ name: 'only', tier: 'giant' }] }),
  'only.md': 'x {{#open}}'
})

let base
let server
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/prompts', router)
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}/api/prompts`
})
test.after(() => server.close())

const call = async (method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  return { status: res.status, body: await res.json() }
}

test('POST /lint returns errors with line and column, and the names used', async () => {
  const bad = await call('POST', '/lint', { template: 'ok\na {{#b}}' })
  assert.equal(bad.status, 200)
  assert.deepEqual(bad.body, { success: true, valid: false, errors: [{ line: 2, column: 3, message: 'Section {{#b}} is never closed' }], names: ['b'] })
  const good = await call('POST', '/lint', { template: '{{a.b}}{{#c}}{{d}}{{/c}}' })
  assert.deepEqual(good.body, { success: true, valid: true, errors: [], names: ['a.b', 'c', 'd'] })
  assert.equal((await call('POST', '/lint', {})).status, 400)
})

test('GET /stages lists shipped and user staged prompts', async () => {
  const { status, body } = await call('GET', '/stages')
  assert.equal(status, 200)
  const byName = Object.fromEntries(body.stages.map(s => [s.name, s]))
  assert.equal(byName['short-note'].source, 'shipped')
  assert.deepEqual(byName['short-note'].stages, ['outline', 'draft', 'tighten'])
  assert.equal(byName.mine.source, 'user')
  assert.equal(byName.broken.valid, false)
})

test('GET /stages/:name returns stages with their templates; unknown is 404, a bad name 400', async () => {
  const { status, body } = await call('GET', '/stages/short-note')
  assert.equal(status, 200)
  assert.deepEqual(body.staged.errors, [])
  assert.equal(body.staged.stages[0].name, 'outline')
  assert.match(body.staged.stages[0].template, /Reply with JSON only/)
  assert.equal((await call('GET', '/stages/nope')).status, 404)
  assert.equal((await call('GET', '/stages/Bad.Name')).status, 400)
})

test('POST /stages/:name/lint reports validation errors with file names', async () => {
  const clean = await call('POST', '/stages/short-note/lint')
  assert.deepEqual(clean.body, { success: true, valid: true, errors: [] })
  const broken = await call('POST', '/stages/broken/lint')
  assert.equal(broken.body.valid, false)
  assert.deepEqual(broken.body.errors.map(e => e.file), ['stages/broken/stage-config.json', 'stages/broken/only.md'])
  assert.equal((await call('POST', '/stages/nope/lint')).status, 404)
})

test('POST /stages/:name/run with dryRun renders without calling AI', async () => {
  ai.calls.length = 0
  const { status, body } = await call('POST', '/stages/short-note/run', { inputs: { topic: 'tides' }, dryRun: true })
  assert.equal(status, 200)
  assert.equal(body.success, true)
  assert.equal(ai.calls.length, 0)
  assert.match(body.stages[0].prompt, /Topic: tides/)
  assert.match(body.stages[2].prompt, /\[output of stage "draft"\]/)
})

test('POST /stages/:name/run runs every stage through the provider', async () => {
  ai.calls.length = 0
  ai.replies = ['{"title": "T", "points": ["p1"]}', 'draft', 'tight']
  const { status, body } = await call('POST', '/stages/short-note/run', { inputs: { topic: 'tides', audience: 'sailors' } })
  assert.equal(status, 200)
  assert.equal(body.success, true)
  assert.deepEqual(body.outputs, { outline: { title: 'T', points: ['p1'] }, draft: 'draft', tighten: 'tight' })
  assert.deepEqual(ai.calls.map(c => c.options.feature), Array(3).fill('prompt-stage:short-note'))
  assert.match(ai.calls[1].prompt, /Title: T\n- p1\n/)
})

test('run errors: missing input 400, invalid staged prompt 400, unknown 404, preset not ready 409', async () => {
  assert.equal((await call('POST', '/stages/short-note/run', { inputs: {} })).status, 400)
  assert.equal((await call('POST', '/stages/short-note/run', { inputs: 'nope' })).status, 400)
  const invalid = await call('POST', '/stages/broken/run', {})
  assert.equal(invalid.status, 400)
  assert.equal(invalid.body.code, 'STAGED_INVALID')
  assert.equal((await call('POST', '/stages/nope/run', {})).status, 404)
  ai.resolveError = { code: 'PRESET_NOT_READY', presetId: 'p', reason: 'Not ready', fix: { kind: 'openSettings' } }
  const notReady = await call('POST', '/stages/mine/run', { inputs: { word: 'x' } })
  ai.resolveError = null
  assert.equal(notReady.status, 409)
  assert.equal(notReady.body.failedStage, 'echo')
})

test('POST /stages/:name/run is rate limited', async () => {
  const statuses = []
  for (let i = 0; i < 25; i++) statuses.push((await call('POST', '/stages/mine/run', { inputs: { word: 'x' }, dryRun: true })).status)
  assert.ok(statuses.includes(429), `expected a 429 in ${statuses.join(',')}`)
  const limited = await call('POST', '/stages/mine/run', { dryRun: true })
  assert.equal(limited.status, 429)
  assert.equal(limited.body.success, false)
})
