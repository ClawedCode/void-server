// The plugin entry and its owner routes end to end (express on loopback) with fake media and IPFS
// services: owner auth, skills and assets, variations, previews with mapped error lines, HTML import,
// and the creations lifecycle with its audit trail.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { encodePng } = require('../../../server/lib/media-quality')
const plugin = require('..')

const ADMIN = 'animation-routes-test-token'
const PNG = encodePng({ width: 2, height: 2, data: Buffer.alloc(12, 128) })

let server = null
let call = null
let root = null
let media = null
let ipfsState = null
const audits = []
const broadcasts = []
const savedAdmin = process.env.ADMIN_TOKEN

// Renders live in memory; finish(id, extra) marks one done with a quality result. With autoFinish, a
// rendering render is finished the first time it is read.
const fakeMediaFor = () => {
  const renders = new Map()
  let n = 0
  let stillError = null
  const self = {
    renders,
    failNextStill: (err) => { stillError = err },
    render: async (input) => {
      const id = `r${++n}`
      renders.set(id, { id, status: 'rendering', progress: 0.25, input })
      return { id, status: 'queued' }
    },
    still: async (input) => {
      if (stillError) {
        const err = stillError
        stillError = null
        throw err
      }
      self.lastStill = input
      return { png: PNG, check: { passed: true, issues: [], metrics: { meanLuminance: 128 } } }
    },
    get: async (id) => {
      const render = renders.get(id)
      if (render && render.status === 'rendering' && self.autoFinish) self.finish(id)
      return render || null
    },
    analyzed: [],
    answers: [],
    visionPresets: () => [{ id: 'eyes', name: 'Eyes', chat: false }],
    analyze: async (request) => {
      self.analyzed.push(request)
      return { frames: [{ t: 0.1 }], audio: { present: false, summary: '' }, answer: self.answers.shift() || '{"pass": true, "summary": "Fine."}', preset: 'eyes' }
    },
    file: async (id) => {
      const render = renders.get(id)
      if (!render || render.status !== 'done') return null
      const file = path.join(root, 'data', 'media', `${id}.mp4`)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'fake video bytes')
      return { path: file, contentType: 'video/mp4', name: `${id}.mp4` }
    },
    remove: async (id) => renders.delete(id),
    checkGlsl: () => ({ ok: true, issues: [] }),
    finish: (id, extra = {}) => Object.assign(renders.get(id), {
      status: 'done',
      progress: 1,
      flashSafe: true,
      quality: { flash: { passed: true }, score: { score: 95, issues: [] }, sequence: { passed: true, issues: [] } },
      ...extra
    })
  }
  return self
}

test.before(async () => {
  process.env.ADMIN_TOKEN = ADMIN
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'animation-routes-'))
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const ctx = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-animation',
    mountPath: '/animation',
    core: { dataRoot: path.join(root, 'data'), express, audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) } }
  })
  media = fakeMediaFor()
  ipfsState = { available: true, reason: null, pinned: [] }
  ctx.services.media = media
  ctx.services.ai = {
    presets: () => [{ id: 'coder', name: 'Coder', vision: false, chat: true }],
    generate: async () => '```js\n// revised\nfunction render (ctx) {}\n```'
  }
  ctx.services.broadcast = (event, payload) => broadcasts.push({ event, ...payload })
  ctx.services.ipfs = {
    status: async () => {
      if (ipfsState.statusError) throw ipfsState.statusError
      return { available: ipfsState.available, reason: ipfsState.reason }
    },
    add: async (input, { name }) => {
      if (!ipfsState.available) throw Object.assign(new Error(`IPFS unavailable: ${ipfsState.reason}`), { status: 503 })
      ipfsState.pinned.push({ path: input.path, name })
      return { cid: 'bafyfakecid', gatewayUrl: 'http://localhost:8080/ipfs/bafyfakecid' }
    }
  }
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }

  const app = express()
  app.use(express.json({ limit: '1mb' }))
  await plugin(app, ctx)
  app.use(errorHandler)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body, { auth = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/animation${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${ADMIN}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await res.text()
    let json = null
    if ((res.headers.get('content-type') || '').includes('json')) json = JSON.parse(text)
    return { status: res.status, body: json, text, type: res.headers.get('content-type') }
  }
})

test.after(async () => {
  if (savedAdmin === undefined) delete process.env.ADMIN_TOKEN
  else process.env.ADMIN_TOKEN = savedAdmin
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(root, { recursive: true, force: true })
})

test('every route needs the owner credential', async () => {
  for (const [method, route] of [['GET', '/status'], ['GET', '/skills'], ['POST', '/preview'], ['POST', '/compose'], ['GET', '/creations'], ['POST', '/creations'], ['DELETE', '/creations/c-1'],
    ['GET', '/review/presets'], ['POST', '/creations/c-1/review'], ['POST', '/creations/c-1/review/cancel']]) {
    const res = await call(method, route, method === 'GET' || method === 'DELETE' ? undefined : {}, { auth: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
})

test('GET /status lists the skills, assets, profiles and IPFS availability', async () => {
  const { status, body } = await call('GET', '/status')
  assert.equal(status, 200)
  assert.equal(body.skills, 4)
  assert.deepEqual(body.invalidSkills, [])
  assert.deepEqual(body.assets.map(a => a.ref).sort(), ['easing@1', 'noise@1', 'palette@1', 'prng@1'])
  assert.equal(body.assets[0].source, undefined)
  assert.deepEqual(body.profiles, ['balanced', 'calm', 'lively', 'dense', 'sparse'])
  assert.deepEqual(body.ipfs, { available: true, reason: null })
})

test('an unexpected error is a 500 that says only "Animation request failed"', async (t) => {
  t.mock.method(console, 'error', () => {})
  ipfsState.statusError = new Error('secret internal detail')
  t.after(() => { ipfsState.statusError = null })
  const { status, body } = await call('GET', '/status')
  assert.equal(status, 500)
  assert.deepEqual(body, { success: false, error: 'Animation request failed' })
})

test('skills list without code; one skill has its guide and example; unknown is 404', async () => {
  const list = await call('GET', '/skills')
  assert.equal(list.body.skills.length, 4)
  assert.equal(list.body.skills[0].code, undefined)
  const one = await call('GET', '/skills/watercolour')
  assert.match(one.body.skill.doc, /# Watercolour/)
  assert.match(one.body.skill.code, /function render/)
  assert.equal((await call('GET', '/skills/nope')).status, 404)
})

test('POST /vary is deterministic and validates the profile', async () => {
  const a = await call('POST', '/vary', { skillId: 'risograph', seed: 5, profile: 'dense' })
  const b = await call('POST', '/vary', { skillId: 'risograph', seed: 5, profile: 'dense' })
  assert.equal(a.status, 200)
  assert.deepEqual(a.body.params, b.body.params)
  assert.equal((await call('POST', '/vary', { skillId: 'risograph', seed: 5, profile: 'loud' })).status, 400)
})

test('POST /preview renders a png still of the composed skill code', async () => {
  const res = await call('POST', '/preview', { skillId: 'shader-flow', seed: 3, params: { speed: 0.3 }, width: 160, height: 90 })
  assert.equal(res.status, 200)
  assert.match(res.body.image, /^data:image\/png;base64,/)
  assert.equal(res.body.check.passed, true)
  assert.equal(res.body.params.speed, 0.3)
  assert.equal(media.lastStill.format, 'png')
  assert.equal(media.lastStill.atSec, 1)
  assert.match(media.lastStill.code, /const float speed = 0\.3;/)
  assert.match(media.lastStill.code, /float fbm\(vec2 p\)/)
  assert.equal((await call('POST', '/preview', { skillId: 'shader-flow', params: { speed: 99 } })).status, 400)
  assert.equal((await call('POST', '/preview', { skillId: 'shader-flow', html: '<canvas>' })).status, 400)
  assert.equal((await call('POST', '/preview', { skillId: 'shader-flow', durationSec: 3 })).status, 400)
})

test('a code error in the preview points at the line of the skill code, not the composed code', async () => {
  const skill = (await call('GET', '/skills/risograph')).body.skill
  await call('POST', '/preview', { skillId: 'risograph' })
  const composed = media.lastStill.code.split('\n')
  const renderLine = composed.indexOf('function render (ctx, { width, height, t, seed }) {') + 1
  const skillLine = skill.code.split('\n').indexOf('function render (ctx, { width, height, t, seed }) {') + 1
  media.failNextStill(Object.assign(new Error(`ReferenceError: x is not defined (line ${renderLine}, column 3)`), { status: 422, line: renderLine }))
  const res = await call('POST', '/preview', { skillId: 'risograph' })
  assert.equal(res.status, 422)
  assert.equal(res.body.line, skillLine)
  assert.equal(res.body.origin, 'code')
  assert.match(res.body.error, new RegExp(`line ${skillLine} of the skill code`))
})

test('POST /compose returns the code the renderer would run, without rendering', async () => {
  const stills = media.lastStill
  const res = await call('POST', '/compose', { skillId: 'shader-flow', seed: 70000, params: { speed: 0.3 } })
  assert.equal(res.status, 200)
  assert.equal(res.body.kind, 'glsl')
  assert.match(res.body.code, /const float speed = 0\.3;/)
  assert.match(res.body.code, /const float SEED = 4464\.0;/)
  assert.match(res.body.code, /float fbm\(vec2 p\)/)
  assert.ok(res.body.assets.includes('noise@1'))
  assert.equal(res.body.params.speed, 0.3)
  assert.equal(media.lastStill, stills)
  const imported = await call('POST', '/compose', { html: '<canvas></canvas><script>function draw (t) {}</script>' })
  assert.equal(imported.body.kind, 'canvas')
  assert.match(imported.body.code, /draw\(info\.t\)/)
  assert.equal((await call('POST', '/compose', { skillId: 'nope' })).status, 404)
  assert.equal((await call('POST', '/compose', { skillId: 'shader-flow', fps: 30 })).status, 400)
})

test('an edited skill example is composed with the skill params and assets, previewed and rendered', async () => {
  const code = '// @use prng@1\nfunction render (ctx, { width, height }) {\n  ctx.fillRect(0, 0, width * PARAMS.shapes / 10, height)\n}\n'
  const composed = await call('POST', '/compose', { skillId: 'hand-drawn', params: { shapes: 5 }, code })
  assert.equal(composed.status, 200)
  assert.match(composed.body.code, /^const PARAMS = Object\.freeze\(\{.*"shapes":5/)
  assert.match(composed.body.code, /function createPrng/)
  assert.match(composed.body.code, /PARAMS\.shapes \/ 10/)
  assert.deepEqual(composed.body.assets, ['prng@1'])

  assert.equal((await call('POST', '/preview', { skillId: 'hand-drawn', code })).status, 200)
  assert.match(media.lastStill.code, /PARAMS\.shapes \/ 10/)

  const edited = (await call('POST', '/creations', { skillId: 'hand-drawn', code, durationSec: 2 })).body.creation
  assert.equal(edited.exampleEdited, true)
  assert.equal(edited.source, 'skill')
  assert.match(media.renders.get(edited.renderId).input.code, /PARAMS\.shapes \/ 10/)
  const skill = (await call('GET', '/skills/hand-drawn')).body.skill
  const unedited = (await call('POST', '/creations', { skillId: 'hand-drawn', code: skill.code, durationSec: 2 })).body.creation
  assert.equal(unedited.exampleEdited, false)
  assert.equal((await call('POST', '/creations', { skillId: 'hand-drawn', durationSec: 2 })).body.creation.exampleEdited, false)

  for (const body of [
    { skillId: 'hand-drawn', code: '   ' },
    { skillId: 'hand-drawn', code: 42 },
    { skillId: 'hand-drawn', code: 'x'.repeat(200 * 1024 + 1) },
    { html: '<canvas></canvas><script>function draw (t) {}</script>', code: 'function render () {}' }
  ]) assert.equal((await call('POST', '/compose', body)).status, 400, JSON.stringify(body).slice(0, 80))
  const unknownAsset = await call('POST', '/compose', { skillId: 'hand-drawn', code: '// @use nope@1\nfunction render () {}' })
  assert.equal(unknownAsset.status, 422)
})

test('HTML import: check explains refusals, and an accepted sketch previews and renders', async () => {
  const bad = await call('POST', '/import/check', { html: '<canvas></canvas><script src="https://x/y.js"></script>' })
  assert.equal(bad.status, 422)
  assert.ok(bad.body.reasons.length >= 2)
  const html = '<canvas width="200" height="100"></canvas><script>function draw (t) {}</script>'
  const ok = await call('POST', '/import/check', { html })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.pattern, 'draw')
  assert.equal(ok.body.width, 200)
  const preview = await call('POST', '/preview', { html })
  assert.equal(preview.status, 200)
  assert.equal(media.lastStill.width, 200)
  const created = await call('POST', '/creations', { html, durationSec: 2 })
  assert.equal(created.status, 202)
  assert.equal(created.body.creation.source, 'import')
  assert.match(created.body.creation.code, /draw\(info\.t\)/)
})

test('a creation renders, is reviewed, exported to IPFS and deleted, with an audit entry for each step', async () => {
  audits.length = 0
  const created = await call('POST', '/creations', { skillId: 'hand-drawn', seed: 9, profile: 'calm', params: { shapes: 5 }, durationSec: 2, width: 320, height: 180 })
  assert.equal(created.status, 202)
  const { creation } = created.body
  assert.equal(creation.status, 'rendering')
  assert.equal(creation.title, 'Hand-drawn #9')
  assert.equal(creation.params.shapes, 5)
  assert.equal(creation.profile, 'calm')
  assert.deepEqual(creation.assets, ['prng@1', 'easing@1'])
  assert.deepEqual(creation.settings, { width: 320, height: 180, fps: 30, durationSec: 2, format: 'mp4' })
  assert.equal(creation.code, undefined)
  assert.equal(media.renders.get(creation.renderId).input.format, 'mp4')

  assert.equal((await call('POST', `/creations/${creation.id}/approve`)).status, 409)
  media.finish(creation.renderId)
  const listed = (await call('GET', '/creations')).body.creations.find(c => c.id === creation.id)
  assert.equal(listed.status, 'rendered')
  assert.deepEqual(listed.quality, { score: 95, flashSafe: true, issues: [] })

  const file = await call('GET', `/creations/${creation.id}/file`)
  assert.equal(file.status, 200)
  assert.equal(file.type, 'video/mp4')
  assert.equal(file.text, 'fake video bytes')

  assert.equal((await call('POST', `/creations/${creation.id}/export`)).status, 409)
  assert.equal((await call('POST', `/creations/${creation.id}/approve`)).body.creation.status, 'approved')

  ipfsState.available = false
  ipfsState.reason = 'The IPFS daemon is not reachable'
  const offline = await call('POST', `/creations/${creation.id}/export`)
  assert.equal(offline.status, 503)
  assert.match(offline.body.error, /daemon/)
  assert.equal((await call('GET', '/status')).body.ipfs.available, false)
  ipfsState.available = true

  const exported = await call('POST', `/creations/${creation.id}/export`)
  assert.equal(exported.status, 200)
  assert.equal(exported.body.creation.status, 'exported')
  assert.equal(exported.body.creation.cid, 'bafyfakecid')
  assert.equal(ipfsState.pinned.at(-1).name, `${creation.id}.mp4`)

  assert.equal((await call('DELETE', `/creations/${creation.id}`)).status, 200)
  assert.equal(media.renders.has(creation.renderId), false)
  assert.equal((await call('GET', `/creations/${creation.id}`)).status, 404)
  assert.deepEqual(audits.map(a => a.action), [
    'plugin.animation.creation.create', 'plugin.animation.creation.approve', 'plugin.animation.creation.export', 'plugin.animation.creation.delete'
  ])
  assert.equal(audits[2].detail.cid, 'bafyfakecid')
})

test('a creation that fails the flash check cannot be approved but can be rejected', async () => {
  const { creation } = (await call('POST', '/creations', { skillId: 'risograph', format: 'webm' })).body
  media.finish(creation.renderId, { flashSafe: false, quality: { flash: { passed: false, maxFlashesPerSecond: 5 }, score: { score: 50, issues: [] }, sequence: { passed: true, issues: [] } } })
  const approve = await call('POST', `/creations/${creation.id}/approve`)
  assert.equal(approve.status, 409)
  assert.match(approve.body.error, /flash/)
  assert.equal((await call('POST', `/creations/${creation.id}/reject`)).body.creation.status, 'rejected')
})

test('a failed render is reported on the creation', async () => {
  const { creation } = (await call('POST', '/creations', { skillId: 'watercolour' })).body
  Object.assign(media.renders.get(creation.renderId), { status: 'failed', error: 'Frame 2: boom' })
  const got = (await call('GET', `/creations/${creation.id}`)).body.creation
  assert.equal(got.status, 'failed')
  assert.equal(got.error, 'Frame 2: boom')
})

test('bad requests: ids, formats, titles and unknown fields', async () => {
  assert.equal((await call('GET', '/creations/..%2Fx')).status, 400)
  assert.equal((await call('POST', '/creations', { skillId: 'risograph', format: 'png' })).status, 400)
  assert.equal((await call('POST', '/creations', { skillId: 'risograph', title: '' })).status, 400)
  assert.equal((await call('POST', '/creations', { skillId: 'risograph', colour: 'red' })).status, 400)
  assert.equal((await call('POST', '/creations', {})).status, 400)
  assert.equal((await call('POST', '/creations/c-missing/approve')).status, 404)
  assert.equal((await call('DELETE', '/creations/c-missing')).status, 404)
})

// Polls the creation until its review is no longer running
const reviewed = async (id) => {
  for (;;) {
    const { creation } = (await call('GET', `/creations/${id}`)).body
    if (creation.review?.status !== 'running') return creation
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('GET /review/presets lists the vision presets and the coder presets', async () => {
  const res = await call('GET', '/review/presets')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.vision, [{ id: 'eyes', name: 'Eyes', chat: false }])
  assert.deepEqual(res.body.coder.map(p => p.id), ['coder'])
  assert.equal((await call('GET', '/status')).body.fakeReview, false)
})

test('an AI review: started by the owner, revised once, every version kept, approval left to the owner', async () => {
  audits.length = 0
  broadcasts.length = 0
  const { creation } = (await call('POST', '/creations', { skillId: 'watercolour', seed: 2, durationSec: 1 })).body
  assert.equal((await call('POST', `/creations/${creation.id}/review`, {})).status, 409)
  media.finish(creation.renderId)
  media.answers.push('```json\n{"pass": false, "summary": "Too red.", "issues": ["Red"], "fixes": ["Blue"]}\n```', '{"pass": true, "summary": "Blue now."}')
  media.autoFinish = true

  const started = await call('POST', `/creations/${creation.id}/review`, { rounds: 2, brief: 'Blue washes', reviewPreset: 'eyes', coderPreset: 'coder' })
  assert.equal(started.status, 202)
  assert.equal(started.body.creation.review.status, 'running')
  const done = await reviewed(creation.id)
  media.autoFinish = false
  assert.equal(done.review.status, 'passed')
  assert.equal(done.status, 'rendered')
  assert.deepEqual(done.versions.map(v => [v.n, v.verdict.pass]), [[1, false], [2, true]])
  assert.equal(done.version, 2)
  assert.equal(done.versions[1].renderId, done.renderId)
  assert.equal(media.analyzed.at(-1).renderId, done.renderId)
  assert.match(media.analyzed[0].question, /Blue washes/)
  assert.ok(broadcasts.some(b => b.event === 'review:progress' && b.creationId === creation.id && b.stage === 'revising'))

  // Earlier rounds stay playable
  const v1 = await call('GET', `/creations/${creation.id}/file?version=1`)
  assert.equal(v1.status, 200)
  assert.equal((await call('GET', `/creations/${creation.id}/file?version=x`)).status, 400)
  assert.equal((await call('GET', `/creations/${creation.id}/file?version=9`)).status, 404)

  assert.equal((await call('POST', `/creations/${creation.id}/review/cancel`)).status, 409)
  assert.equal((await call('POST', `/creations/${creation.id}/approve`)).body.creation.status, 'approved')
  assert.deepEqual(audits.map(a => a.action), ['plugin.animation.creation.create', 'plugin.animation.creation.review.start', 'plugin.animation.creation.approve'])
  assert.deepEqual(audits[1].detail, { rounds: 2, reviewPreset: 'eyes', coderPreset: 'coder' })

  const renderIds = done.versions.map(v => v.renderId)
  assert.equal((await call('DELETE', `/creations/${creation.id}`)).status, 200)
  assert.ok(renderIds.every(id => !media.renders.has(id)))
})

test('approve waits while a review runs; cancel frees it; delete cancels a running review', async () => {
  const { creation } = (await call('POST', '/creations', { skillId: 'risograph', durationSec: 1 })).body
  media.finish(creation.renderId)
  media.answers.push('{"pass": false, "summary": "Not yet.", "issues": [], "fixes": []}', '{"pass": false, "summary": "Not yet.", "issues": [], "fixes": []}')
  assert.equal((await call('POST', `/creations/${creation.id}/review`, { rounds: 1 })).status, 202)
  const blocked = await call('POST', `/creations/${creation.id}/approve`)
  assert.equal(blocked.status, 409)
  assert.match(blocked.body.error, /review is running/)
  // The revision's render never finishes on its own here, so the review waits until cancelled
  let rendering = null
  while (!rendering) {
    rendering = (await call('GET', `/creations/${creation.id}`)).body.creation.versions?.find(v => v.status === 'rendering')
    if (!rendering) await new Promise(resolve => setTimeout(resolve, 5))
  }
  const cancelled = await call('POST', `/creations/${creation.id}/review/cancel`)
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.creation.review.status, 'cancelled')
  assert.equal(media.renders.has(rendering.renderId), false)
  assert.equal(audits.at(-1).action, 'plugin.animation.creation.review.cancel')
  assert.equal((await call('POST', `/creations/${creation.id}/approve`)).status, 200)

  const second = (await call('POST', '/creations', { skillId: 'risograph', durationSec: 1 })).body.creation
  media.finish(second.renderId)
  media.answers.push('{"pass": false, "summary": "Not yet.", "issues": [], "fixes": []}')
  await call('POST', `/creations/${second.id}/review`, { rounds: 1 })
  assert.equal((await call('DELETE', `/creations/${second.id}`)).status, 200)
  assert.equal((await call('GET', `/creations/${second.id}`)).status, 404)
})

test('VOID_ANIMATION_FAKE_REVIEW=1 reviews with the test reviewer and coder, and says so', async (t) => {
  process.env.VOID_ANIMATION_FAKE_REVIEW = '1'
  t.after(() => { delete process.env.VOID_ANIMATION_FAKE_REVIEW })
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const ctx = buildPluginContext({ manifest, pluginName: 'void-plugin-animation', mountPath: '/animation', core: { dataRoot: path.join(root, 'fake-data'), express, audit: { record: () => {} } } })
  const fakeMedia2 = fakeMediaFor()
  ctx.services.media = fakeMedia2
  ctx.services.ipfs = { status: async () => ({ available: false, reason: 'off' }) }
  ctx.services.ai = { presets: () => { throw new Error('the real AI must not be used') }, generate: async () => { throw new Error('the real AI must not be used') } }
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  await plugin(app, ctx)
  const fakeServer = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => fakeServer.close(resolve)))
  const base = `http://127.0.0.1:${fakeServer.address().port}/api/animation`
  const get = async (route, init = {}) => (await fetch(`${base}${route}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` } })).json()

  assert.equal((await get('/status')).fakeReview, true)
  const presets = await get('/review/presets')
  assert.deepEqual([presets.vision[0].id, presets.coder[0].id], ['test-reviewer', 'test-coder'])
  const { creation } = await get('/creations', { method: 'POST', body: JSON.stringify({ skillId: 'hand-drawn', durationSec: 1 }) })
  fakeMedia2.autoFinish = true
  await get(`/creations/${creation.id}/review`, { method: 'POST', body: '{}' })
  let current = null
  do {
    await new Promise(resolve => setTimeout(resolve, 5))
    current = (await get(`/creations/${creation.id}`)).creation
  } while (current.review.status === 'running')
  assert.equal(current.review.status, 'passed')
  assert.equal(current.versions.length, 2)
  assert.match(fakeMedia2.renders.get(current.renderId).input.code, /Revised by the test coder/)
})
