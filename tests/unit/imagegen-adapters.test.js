// Image generation adapters against local fake servers (127.0.0.1, ephemeral ports): no real network calls.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createAdapters } = require('../../server/services/imagegen/adapters')
const { BUILTIN_WORKFLOW } = require('../../server/services/imagegen/adapters/comfy')
const { startFakeServer, sendJson, tinyPng } = require('./helpers/fake-http')

const png = tinyPng()
const png2 = tinyPng({ rgb: [10, 200, 30] })
const b64 = (buf) => buf.toString('base64')
const SECRET = 'sk-test-imagegen-0123456789abcdefSECRET'

const adaptersFor = (base) => {
  const list = createAdapters({ openaiBaseUrl: base, comfyPollMs: 5 })
  return Object.fromEntries(list.map(a => [a.id, a]))
}
const secretsWith = (values) => ({ get: async (name) => values[name] ?? null })
const run = (adapter, params, config, extra = {}) =>
  adapter.generate(params, { signal: AbortSignal.timeout(5000), config: adapter.validateConfig(config), secrets: secretsWith({}), ...extra })

// Console output of the test, to check that no secret is ever logged.
const captureLogs = (t) => {
  const lines = []
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  return lines
}

const sdParams = { prompt: 'a red cube', negativePrompt: 'blurry', width: 512, height: 512, steps: 20, guidance: 7, seed: 42, count: 2 }

test('http-sd txt2img posts the parameters and returns the images with their seeds', async (t) => {
  captureLogs(t)
  const fake = await startFakeServer(t, (req, res) => sendJson(res, 200, {
    images: [b64(png), b64(png2)], info: JSON.stringify({ seed: 42, all_seeds: [42, 43] })
  }))
  const { 'http-sd': sd } = adaptersFor(fake.base)
  const result = await run(sd, sdParams, { enabled: true, baseUrl: `${fake.base}/`, model: 'model-a.safetensors' })

  assert.equal(fake.requests.length, 1)
  const [req] = fake.requests
  assert.equal(req.method, 'POST')
  assert.equal(req.path, '/sdapi/v1/txt2img')
  assert.equal(req.body.prompt, 'a red cube')
  assert.equal(req.body.negative_prompt, 'blurry')
  assert.equal(req.body.width, 512)
  assert.equal(req.body.steps, 20)
  assert.equal(req.body.cfg_scale, 7)
  assert.equal(req.body.seed, 42)
  assert.equal(req.body.batch_size, 2)
  assert.deepEqual(req.body.override_settings, { sd_model_checkpoint: 'model-a.safetensors' })
  assert.equal(req.body.init_images, undefined)

  assert.equal(result.images.length, 2)
  assert.ok(result.images[0].buffer.equals(png))
  assert.ok(result.images[1].buffer.equals(png2))
  assert.deepEqual(result.images.map(i => [i.mime, i.seed]), [['image/png', 42], ['image/png', 43]])
  assert.equal(result.meta.model, 'model-a.safetensors')
})

test('http-sd img2img sends the init image and the denoising strength', async (t) => {
  captureLogs(t)
  const fake = await startFakeServer(t, (req, res) => sendJson(res, 200, { images: [b64(png2)], info: '{"all_seeds":[5]}' }))
  const { 'http-sd': sd } = adaptersFor(fake.base)
  const result = await run(sd, { ...sdParams, count: 1, initImage: { buffer: png, mime: 'image/png' }, strength: 0.4 }, { enabled: true, baseUrl: fake.base })
  const [req] = fake.requests
  assert.equal(req.path, '/sdapi/v1/img2img')
  assert.deepEqual(req.body.init_images, [b64(png)])
  assert.equal(req.body.denoising_strength, 0.4)
  assert.equal(req.body.override_settings, undefined, 'no model override without a model')
  assert.equal(result.images.length, 1)
  assert.equal(result.images[0].seed, 5)
})

test('http-sd health reads the model list; failures say what went wrong', async (t) => {
  captureLogs(t)
  let status = 200
  const fake = await startFakeServer(t, (req, res) => (status === 200
    ? sendJson(res, 200, [{ title: 'a' }, { title: 'b' }])
    : sendJson(res, status, { detail: 'boom' })))
  const { 'http-sd': sd } = adaptersFor(fake.base)
  const config = sd.validateConfig({ enabled: true, baseUrl: fake.base })
  const healthy = await sd.checkHealth(config, { signal: AbortSignal.timeout(2000) })
  assert.equal(healthy.ok, true)
  assert.match(healthy.detail, /2 models/)
  assert.equal(fake.requests[0].path, '/sdapi/v1/sd-models')
  status = 500
  const down = await sd.checkHealth(config, { signal: AbortSignal.timeout(2000) })
  assert.equal(down.ok, false)
  assert.match(down.error, /HTTP 500/)
  const unset = await sd.checkHealth(sd.validateConfig({ enabled: false }), { signal: AbortSignal.timeout(2000) })
  assert.deepEqual(unset, { ok: false, error: 'Set a base URL' })
})

test('base URLs must be http(s) without credentials; LAN and localhost are fine', () => {
  const { 'http-sd': sd, comfy } = adaptersFor('http://127.0.0.1:9')
  for (const adapter of [sd, comfy]) {
    assert.equal(adapter.validateConfig({ enabled: true, baseUrl: 'http://192.168.1.20:7860/' }).baseUrl, 'http://192.168.1.20:7860')
    assert.equal(adapter.validateConfig({ enabled: true, baseUrl: 'https://gpu.local/sd' }).baseUrl, 'https://gpu.local/sd')
    for (const bad of ['file:///etc/passwd', 'ftp://host/', 'javascript:alert(1)', 'gopher://x', 'not a url', 'http://user:pw@host/']) {
      assert.throws(() => adapter.validateConfig({ enabled: true, baseUrl: bad }), err => err.status === 400, `${adapter.id} refuses ${bad}`)
    }
    assert.throws(() => adapter.validateConfig({ enabled: true }), /base URL/, 'enabled needs a base URL')
    assert.throws(() => adapter.validateConfig({ enabled: true, baseUrl: 'http://h', extra: 1 }), /Unknown setting/)
  }
})

test('comfy queues the workflow, polls the history and fetches each image', async (t) => {
  captureLogs(t)
  let polls = 0
  const fake = await startFakeServer(t, (req, res) => {
    if (req.path === '/prompt') return sendJson(res, 200, { prompt_id: 'job-1', number: 1 })
    if (req.path === '/history/job-1') {
      polls++
      if (polls < 3) return sendJson(res, 200, {})
      return sendJson(res, 200, {
        'job-1': {
          status: { status_str: 'success', completed: true },
          outputs: { 7: { images: [{ filename: 'out_1.png', subfolder: '', type: 'output' }, { filename: 'out_2.png', subfolder: 'sub', type: 'output' }] } }
        }
      })
    }
    if (req.path === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(req.query.filename === 'out_1.png' ? png : png2)
    }
    sendJson(res, 404, {})
  })
  const { comfy } = adaptersFor(fake.base)
  const prompt = 'quote " brace } {{seed}} literal'
  const result = await run(comfy, { prompt, negativePrompt: 'low quality', width: 640, height: 512, steps: 25, guidance: 6.5, seed: 77, count: 2 },
    { enabled: true, baseUrl: fake.base, model: 'base.safetensors' })

  const queued = fake.requests.find(r => r.path === '/prompt')
  const graph = queued.body.prompt
  const node = (type) => Object.values(graph).filter(n => n.class_type === type)
  assert.deepEqual(node('CLIPTextEncode').map(n => n.inputs.text), [prompt, 'low quality'], 'text goes in as data, never parsed')
  const [sampler] = node('KSampler')
  assert.equal(sampler.inputs.seed, 77)
  assert.equal(sampler.inputs.steps, 25)
  assert.equal(sampler.inputs.cfg, 6.5)
  assert.deepEqual(node('EmptyLatentImage')[0].inputs, { width: 640, height: 512, batch_size: 2 })
  assert.equal(node('CheckpointLoaderSimple')[0].inputs.ckpt_name, 'base.safetensors')
  assert.ok(polls >= 3)
  const views = fake.requests.filter(r => r.path === '/view').map(r => r.query)
  assert.deepEqual(views, [{ filename: 'out_1.png', subfolder: '', type: 'output' }, { filename: 'out_2.png', subfolder: 'sub', type: 'output' }])
  assert.equal(result.images.length, 2)
  assert.ok(result.images[1].buffer.equals(png2))
  assert.equal(result.images[0].seed, 77)
  assert.equal(JSON.stringify(BUILTIN_WORKFLOW).includes('77'), false, 'the shipped template is never changed')
})

test('comfy: an uploaded workflow uses the placeholder convention; bad workflows are refused', async (t) => {
  captureLogs(t)
  const fake = await startFakeServer(t, (req, res) => {
    if (req.path === '/prompt') return sendJson(res, 200, { prompt_id: 'w2' })
    if (req.path === '/history/w2') return sendJson(res, 200, { w2: { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } } } })
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(png)
  })
  const { comfy } = adaptersFor(fake.base)
  const workflow = {
    3: { class_type: 'MySampler', inputs: { noise_seed: '{{seed}}', text: '{{prompt}}', size: ['{{width}}', '{{height}}'], note: 'keep {{prompt}} inside text' } }
  }
  await run(comfy, { prompt: 'p', negativePrompt: '', width: 512, height: 768, steps: 20, guidance: 7, seed: 3, count: 1 },
    { enabled: true, baseUrl: fake.base, workflow })
  const sent = fake.requests.find(r => r.path === '/prompt').body.prompt
  assert.deepEqual(sent[3].inputs, { noise_seed: 3, text: 'p', size: [512, 768], note: 'keep {{prompt}} inside text' }, 'only whole-string placeholders are replaced')

  assert.throws(() => comfy.validateConfig({ enabled: true, baseUrl: fake.base, workflow: { 1: { class_type: 'X', inputs: { text: '{{nope}}' } } } }), /Unknown placeholder \{\{nope\}\}/)
  assert.throws(() => comfy.validateConfig({ enabled: true, baseUrl: fake.base, workflow: { 1: { class_type: 'X', inputs: {} } } }), /\{\{prompt\}\}/)
  assert.throws(() => comfy.validateConfig({ enabled: true, baseUrl: fake.base, workflow: [] }), /workflow/)
  assert.throws(() => comfy.validateConfig({ enabled: true, baseUrl: fake.base, workflow: { 1: { inputs: { t: '{{prompt}}' } } } }), /class_type/)
  assert.throws(() => comfy.validateConfig({ enabled: true, baseUrl: fake.base, workflow: { 1: { class_type: 'X', inputs: { t: '{{prompt}}', big: 'x'.repeat(300 * 1024) } } } }), /256 KiB/)
})

test('comfy: the built-in workflow needs a checkpoint; an execution error is reported', async (t) => {
  captureLogs(t)
  const fake = await startFakeServer(t, (req, res) => {
    if (req.path === '/prompt') return sendJson(res, 200, { prompt_id: 'bad' })
    sendJson(res, 200, { bad: { status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] }, outputs: {} } })
  })
  const { comfy } = adaptersFor(fake.base)
  const params = { prompt: 'p', negativePrompt: '', width: 512, height: 512, steps: 20, guidance: 7, seed: 1, count: 1 }
  await assert.rejects(run(comfy, params, { enabled: true, baseUrl: fake.base }), /checkpoint/)
  await assert.rejects(run(comfy, params, { enabled: true, baseUrl: fake.base, model: 'm' }), err => err.kind === 'upstream' && /CUDA out of memory/.test(err.message))
})

test('openai-images sends the key from the named secret and decodes b64_json', async (t) => {
  const logs = captureLogs(t)
  const fake = await startFakeServer(t, (req, res) => sendJson(res, 200, { created: 1, data: [{ b64_json: b64(png) }, { b64_json: b64(png2) }] }))
  const { 'openai-images': openai } = adaptersFor(fake.base)
  const result = await run(openai, { prompt: 'a cat', width: 1536, height: 1024, count: 2 },
    { enabled: true, model: 'gpt-image-1', secretName: 'MY_OPENAI' }, { secrets: secretsWith({ MY_OPENAI: SECRET }) })
  const [req] = fake.requests
  assert.equal(req.path, '/images/generations')
  assert.equal(req.headers.authorization, `Bearer ${SECRET}`)
  assert.deepEqual(req.body, { model: 'gpt-image-1', prompt: 'a cat', n: 2, size: '1536x1024' })
  assert.equal(result.images.length, 2)
  assert.ok(result.images[0].buffer.equals(png))
  assert.equal(result.meta.model, 'gpt-image-1')
  assert.ok(!logs.join('\n').includes(SECRET), 'the key is never logged')
})

test('openai-images: a missing key and HTTP failures map to clear errors without the secret', async (t) => {
  const logs = captureLogs(t)
  let status = 401
  const fake = await startFakeServer(t, (req, res) => sendJson(res, status, { error: { message: `Incorrect API key provided: ${SECRET}`, code: 'invalid_api_key' } }))
  const { 'openai-images': openai } = adaptersFor(fake.base)
  const params = { prompt: 'a cat', width: 1024, height: 1024, count: 1 }
  const config = { enabled: true, secretName: 'MY_OPENAI' }
  const secrets = secretsWith({ MY_OPENAI: SECRET })

  await assert.rejects(run(openai, params, config), err => /secret "MY_OPENAI"/.test(err.message))
  const failures = []
  for (const code of [401, 403, 429, 500, 503, 400]) {
    status = code
    failures.push(await run(openai, params, config, { secrets }).catch(err => err))
  }
  assert.deepEqual(failures.map(e => e.kind), ['auth', 'auth', 'rate-limit', 'upstream', 'upstream', 'rejected'])
  assert.match(failures[0].message, /rejected the API key or credentials \(HTTP 401\)/)
  assert.match(failures[2].message, /rate limit/i)
  assert.match(failures[3].message, /HTTP 500/)
  for (const err of failures) assert.ok(!err.message.includes(SECRET), `${err.kind} error has no secret`)
  assert.ok(!logs.join('\n').includes(SECRET), 'nothing logged has the secret')

  const health = await openai.checkHealth(openai.validateConfig(config), { signal: AbortSignal.timeout(2000), secrets })
  assert.equal(health.ok, false)
  assert.ok(!health.error.includes(SECRET))
})

test('a slow backend is cut off by the AbortSignal; an unreachable one is a network error', async (t) => {
  captureLogs(t)
  const fake = await startFakeServer(t, () => { /* never answers */ })
  const { 'http-sd': sd } = adaptersFor(fake.base)
  const config = sd.validateConfig({ enabled: true, baseUrl: fake.base })
  const started = Date.now()
  const err = await sd.generate(sdParams, { signal: AbortSignal.timeout(150), config, secrets: secretsWith({}) }).catch(e => e)
  assert.equal(err.kind, 'timeout')
  assert.match(err.message, /timed out/)
  assert.ok(Date.now() - started < 3000)

  const closed = sd.validateConfig({ enabled: true, baseUrl: 'http://127.0.0.1:9' })
  const down = await sd.generate(sdParams, { signal: AbortSignal.timeout(3000), config: closed, secrets: secretsWith({}) }).catch(e => e)
  assert.equal(down.kind, 'network')
  assert.match(down.message, /unreachable/)
})

test('bytes that are not PNG, JPEG or WebP are refused', async (t) => {
  captureLogs(t)
  const fake = await startFakeServer(t, (req, res) => sendJson(res, 200, { images: [b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))] }))
  const { 'http-sd': sd } = adaptersFor(fake.base)
  await assert.rejects(run(sd, { ...sdParams, count: 1 }, { enabled: true, baseUrl: fake.base }), err => err.kind === 'bad-response' && /PNG, JPEG or WebP/.test(err.message))
})
