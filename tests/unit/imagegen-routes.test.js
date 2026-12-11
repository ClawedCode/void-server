// /api/imagegen: owner-only config, adapters with health, a one-at-a-time generation queue, the gallery.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createImagegenService } = require('../../server/services/imagegen/service')
const { createImagegenRoutes } = require('../../server/routes/imagegen')
const { createAdapters } = require('../../server/services/imagegen/adapters')
const { startFakeServer, sendJson, tinyPng } = require('./helpers/fake-http')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'imagegen-routes-key-')))

const png = tinyPng()

// A fake http-sd backend; `hold` keeps generation requests open until released.
const startBackend = async (t) => {
  const held = []
  const state = { hold: false }
  const fake = await startFakeServer(t, (req, res) => {
    if (req.path === '/sdapi/v1/sd-models') return sendJson(res, 200, [{ title: 'one' }])
    const answer = () => sendJson(res, 200, { images: Array.from({ length: req.body.batch_size }, () => png.toString('base64')), info: JSON.stringify({ all_seeds: [req.body.seed] }) })
    if (state.hold) return held.push(answer)
    answer()
  })
  return { ...fake, state, release: () => held.splice(0).forEach(fn => fn()) }
}

const startApp = async (t, { backend } = {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagegen-routes-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const audited = []
  const events = []
  const audit = { record: async (req, action, target, detail) => { audited.push({ action, target, detail }) } }
  const service = createImagegenService({
    dataDir,
    adapters: createAdapters({ openaiBaseUrl: 'http://127.0.0.1:9', comfyPollMs: 5 }),
    secrets: { get: async () => null },
    audit,
    broadcast: (event, payload) => events.push([event, payload]),
    isEnabled: () => true,
    maxQueue: 1
  })
  const app = express()
  app.use(express.json({ limit: '16mb' }))
  app.use(ownerGate)
  app.use('/api/imagegen', createImagegenRoutes({ service, audit }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/imagegen`
  const call = async (method, route, { body, owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner && { authorization: `Bearer ${getKey()}` }) }
    const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const type = res.headers.get('content-type') || ''
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) }
  }
  const waitForJob = async (id) => {
    for (let i = 0; i < 200; i++) {
      const { body } = await call('GET', `/jobs/${id}`)
      if (body.job.status === 'done' || body.job.status === 'failed') return body.job
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('job did not finish')
  }
  if (backend) {
    const res = await call('PUT', '/config', { body: { defaultAdapter: 'http-sd', adapters: { 'http-sd': { enabled: true, baseUrl: backend.base, defaults: { steps: 12 } } } } })
    assert.equal(res.status, 200, JSON.stringify(res.body))
    audited.length = 0
  }
  return { dataDir, service, call, audited, events, waitForJob }
}

test('every imagegen route needs the owner', async (t) => {
  const { call } = await startApp(t)
  for (const [method, route] of [['GET', '/config'], ['PUT', '/config'], ['GET', '/adapters'], ['POST', '/generate'], ['GET', '/jobs/x'],
    ['GET', '/images'], ['GET', '/images/x'], ['GET', '/images/x/file'], ['DELETE', '/images/x']]) {
    assert.equal((await call(method, route, { owner: false, body: method === 'GET' || method === 'DELETE' ? undefined : {} })).status, 401, `${method} ${route}`)
  }
})

test('config: starts with nothing enabled; PUT validates, saves and audits without secrets', async (t) => {
  const { call, audited, dataDir } = await startApp(t)
  const empty = await call('GET', '/config')
  assert.equal(empty.status, 200)
  assert.equal(empty.body.config.defaultAdapter, null)
  assert.deepEqual(Object.keys(empty.body.config.adapters), ['http-sd', 'comfy', 'openai-images'])
  assert.ok(Object.values(empty.body.config.adapters).every(a => a.enabled === false))

  const bad = [
    { adapters: { 'http-sd': { enabled: true, baseUrl: 'file:///etc' } } },
    { adapters: { nope: { enabled: true } } },
    { adapters: { 'http-sd': { enabled: false, defaults: { steps: 1000 } } } },
    { defaultAdapter: 'comfy' },
    { adapters: { 'openai-images': { enabled: true, secretName: '../x' } } }
  ]
  for (const body of bad) assert.equal((await call('PUT', '/config', { body })).status, 400, JSON.stringify(body))
  assert.equal(audited.length, 0)

  const saved = await call('PUT', '/config', { body: { defaultAdapter: 'openai-images', adapters: { 'openai-images': { enabled: true, secretName: 'IMAGES_KEY', defaults: { width: 1536 } } } } })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.config.adapters['openai-images'].model, 'gpt-image-1')
  assert.equal(saved.body.config.adapters['http-sd'].enabled, false, 'adapters left out keep their settings')
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'imagegen', 'config.json'), 'utf8'))
  assert.equal(onDisk.adapters['openai-images'].secretName, 'IMAGES_KEY')
  assert.deepEqual(audited, [{ action: 'imagegen.config.update', target: null, detail: { defaultAdapter: 'openai-images', enabled: ['openai-images'], changed: ['openai-images'] } }])
})

test('adapters lists each paramSpec with health for the enabled ones', async (t) => {
  const backend = await startBackend(t)
  const { call } = await startApp(t, { backend })
  const res = await call('GET', '/adapters')
  assert.equal(res.status, 200)
  const byId = Object.fromEntries(res.body.adapters.map(a => [a.id, a]))
  assert.deepEqual(Object.keys(byId), ['http-sd', 'comfy', 'openai-images'])
  assert.equal(byId['http-sd'].enabled, true)
  assert.equal(byId['http-sd'].health.ok, true)
  assert.equal(byId['http-sd'].paramSpec.steps.max, 150)
  assert.equal(byId.comfy.health, null, 'disabled adapters are not probed')
  assert.deepEqual(byId['openai-images'].sizes, ['1024x1024', '1536x1024', '1024x1536'])
  assert.equal(res.body.defaultAdapter, 'http-sd')
})

test('generate runs a job, stores the image with a sidecar, and audits the prompt by length and hash only', async (t) => {
  const backend = await startBackend(t)
  const { call, audited, events, waitForJob, dataDir } = await startApp(t, { backend })
  const prompt = 'a quiet harbour at dawn'
  const res = await call('POST', '/generate', { body: { prompt, width: 256, height: 256, seed: 11 } })
  assert.equal(res.status, 202, JSON.stringify(res.body))
  const job = await waitForJob(res.body.job.id)
  assert.equal(job.status, 'done')
  assert.equal(job.images.length, 1)
  assert.equal(backend.requests.find(r => r.path === '/sdapi/v1/txt2img').body.steps, 12, 'owner defaults apply')

  const [image] = job.images
  const sidecar = JSON.parse(fs.readFileSync(path.join(dataDir, 'imagegen', 'images', `${image.id}.json`), 'utf8'))
  assert.equal(sidecar.adapter, 'http-sd')
  assert.equal(sidecar.prompt, prompt)
  assert.equal(sidecar.seed, 11)
  assert.equal(sidecar.params.width, 256)
  assert.equal(sidecar.source, 'owner')

  const list = await call('GET', '/images')
  assert.deepEqual(list.body.images.map(i => i.id), [image.id])
  const one = await call('GET', `/images/${image.id}`)
  assert.equal(one.body.image.sha256, sidecar.sha256)
  const file = await call('GET', `/images/${image.id}/file`)
  assert.equal(file.status, 200)
  assert.equal(file.headers.get('content-type'), 'image/png')
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff')
  assert.ok(file.body.equals(png))

  const generateAudit = audited.find(a => a.action === 'imagegen.generate')
  assert.deepEqual(generateAudit.detail, {
    adapter: 'http-sd', count: 1, width: 256, height: 256, img2img: false,
    promptLength: prompt.length, promptSha256: crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16)
  })
  assert.ok(!JSON.stringify(audited).includes(prompt))
  const statuses = events.filter(([e]) => e === 'imagegen:job').map(([, p]) => p.status)
  assert.deepEqual(statuses, ['queued', 'running', 'done'])
  assert.ok(!JSON.stringify(events).includes(prompt), 'socket events carry no prompt text')

  assert.equal((await call('DELETE', `/images/${image.id}`)).status, 200)
  assert.equal((await call('DELETE', `/images/${image.id}`)).status, 404)
  assert.equal((await call('GET', `/images/${image.id}/file`)).status, 404)
  assert.deepEqual(audited.at(-1), { action: 'imagegen.image.delete', target: image.id, detail: {} })
  assert.equal((await call('GET', '/images/..%2Fconfig')).status, 400)
})

test('one generation at a time, a small queue, then 429', async (t) => {
  const backend = await startBackend(t)
  backend.state.hold = true
  const { call, waitForJob } = await startApp(t, { backend })
  const first = await call('POST', '/generate', { body: { prompt: 'one' } })
  const second = await call('POST', '/generate', { body: { prompt: 'two' } })
  const third = await call('POST', '/generate', { body: { prompt: 'three' } })
  assert.equal(first.status, 202)
  assert.equal(second.status, 202)
  assert.equal(second.body.job.status, 'queued')
  assert.equal(third.status, 429)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(backend.requests.filter(r => r.path === '/sdapi/v1/txt2img').length, 1, 'the second waits for the first')
  backend.state.hold = false
  backend.release()
  assert.equal((await waitForJob(first.body.job.id)).status, 'done')
  assert.equal((await waitForJob(second.body.job.id)).status, 'done')
})

test('bad requests are 400, a disabled adapter 409, and a failing backend fails the job with a clear error', async (t) => {
  const backend = await startBackend(t)
  const { call, waitForJob } = await startApp(t, { backend })
  assert.equal((await call('POST', '/generate', { body: { prompt: 'x', steps: 9999 } })).status, 400)
  assert.equal((await call('POST', '/generate', { body: { prompt: 'x', bogus: 1 } })).status, 400)
  assert.equal((await call('POST', '/generate', { body: { prompt: 'x', adapter: 'comfy' } })).status, 409)
  assert.equal((await call('POST', '/generate', { body: { prompt: 'x', adapter: 'nope' } })).status, 400)
  assert.equal((await call('GET', '/jobs/unknown')).status, 404)

  await call('PUT', '/config', { body: { adapters: { 'http-sd': { enabled: true, baseUrl: 'http://127.0.0.1:9' } } } })
  const res = await call('POST', '/generate', { body: { prompt: 'x' } })
  const job = await waitForJob(res.body.job.id)
  assert.equal(job.status, 'failed')
  assert.equal(job.kind, 'network')
  assert.match(job.error, /unreachable/)
})

test('adapter health is cached briefly, and a config change checks again', async (t) => {
  let probes = 0
  const fake = await startFakeServer(t, (req, res) => {
    if (req.path === '/sdapi/v1/sd-models') probes++
    sendJson(res, 200, [{ title: 'one' }])
  })
  const { call } = await startApp(t, { backend: fake })
  probes = 0
  await call('GET', '/adapters')
  await call('GET', '/adapters')
  assert.equal(probes, 1, 'second listing reuses the health result')

  await call('PUT', '/config', { body: { adapters: { 'http-sd': { enabled: true, baseUrl: fake.base, defaults: { steps: 14 } } } } })
  await call('GET', '/adapters')
  assert.equal(probes, 2, 'changed settings are checked afresh')
})
