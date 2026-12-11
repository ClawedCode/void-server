// The plugin entry and its owner routes end to end (express on loopback) with fake chats, memories, AI and
// secrets, and the fake-trainer seam for a local job. Nothing here trains, probes Python or opens a network.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const plugin = require('..')

const alnum = (n) => Array.from({ length: n }, (_, i) => 'aB3dE5gH7jK9mN2pQ4sT6vW8xY'[(i * 7) % 26]).join('')

const CHATS = {
  c1: [
    { role: 'user', content: 'How often should a fern be watered?', timestamp: '2026-04-01T10:00:00Z' },
    { role: 'assistant', content: 'Whenever the top of the soil feels dry, usually twice a week.', timestamp: '2026-04-01T10:00:01Z' }
  ],
  c2: [
    { role: 'user', content: 'Remember this key for me', timestamp: '2026-04-02T10:00:00Z' },
    { role: 'assistant', content: `Noted: ${['sk', alnum(40)].join('-')}`, timestamp: '2026-04-02T10:00:01Z' }
  ],
  c3: [
    { role: 'user', content: 'Which pot drains best for cacti?', timestamp: '2026-04-03T10:00:00Z' },
    { role: 'assistant', content: 'Unglazed terracotta with a drainage hole.', timestamp: '2026-04-03T10:00:01Z' }
  ]
}

const MEMORIES = [
  { id: 'mem_1', content: { text: 'The owner keeps ferns on the north windowsill.' }, category: 'social', scope: 'shared', tags: ['ferns'], source: 'manual' },
  { id: 'mem_2', content: { text: 'A peer says ferns love the desert.' }, category: 'void', scope: 'shared', tags: [], source: 'federation' }
]

let server = null
let call = null
let ctx = null
let worker = null
const audits = [] // actions without the plugin.finetune. prefix the loader adds
const secretValues = new Map()
const notes = []
let aiCalls = 0

test.before(async () => {
  process.env.VOID_FINETUNE_FAKE_TRAINER = '1'
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'finetune-routes-'))
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  ctx = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-finetune',
    mountPath: '/finetune',
    core: {
      dataRoot,
      express,
      audit: { record: (req, action, target, detail) => audits.push({ action: action.replace(/^plugin\.finetune\./, ''), target, detail }) },
      datasets: {
        chats: {
          list: () => Object.keys(CHATS).map((id, i) => ({ id, title: `Chat ${id}`, space: i === 2 ? 'garden' : null, createdAt: '2026-04-01T00:00:00Z', updatedAt: '2026-04-05T00:00:00Z', messageCount: 2 })),
          messages: (id) => CHATS[id] || null
        },
        memory: { all: async () => MEMORIES }
      }
    }
  })
  ctx.guards.requireOwner = (req, res, next) => next()
  ctx.services.ai = {
    generate: async () => { aiCalls += 1; return { question: 'Where do the ferns live?', answer: 'On the north windowsill.' } }
  }
  ctx.services.secrets = {
    get: async (name) => secretValues.get(name) ?? null,
    set: async (name, value) => { secretValues.set(name, value); return { name } },
    delete: async (name) => secretValues.delete(name),
    list: async () => [...secretValues.keys()].map(name => ({ name }))
  }
  ctx.services.notify = async (n) => { notes.push(n); return n }
  const registered = {}
  ctx.services.worker = { register: (def) => Object.assign(registered, def), status: () => ({ state: 'running' }) }

  const app = express()
  app.use(express.json({ limit: '1mb' }))
  await plugin(app, ctx)
  app.use(errorHandler)
  worker = registered
  await worker.start({ signal: new AbortController().signal, fail: () => {}, log: () => {} })

  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/finetune${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* not JSON (a download) */ }
    return { status: res.status, body: json, text, headers: res.headers }
  }
})

test.after(async () => {
  delete process.env.VOID_FINETUNE_FAKE_TRAINER
  await worker.stop()
  await new Promise(resolve => server.close(resolve))
})

test('the plugin registers a worker and reports status with the fake trainer seam', async () => {
  assert.equal(typeof worker.start, 'function')
  assert.equal(typeof worker.stop, 'function')
  const { status, body } = await call('GET', '/status')
  assert.equal(status, 200)
  assert.equal(body.environment.local.ready, true)
  assert.equal(body.environment.local.fake, true)
  assert.equal(body.tokenSet, false)
  assert.deepEqual(body.settings, { ssh: { host: '', remoteDir: 'void-finetune' }, http: { url: '' } })
  assert.ok(Array.isArray(body.sshHosts))
})

test('GET /sources lists chats and memory categories, scopes and untrusted counts', async () => {
  const { body } = await call('GET', '/sources')
  assert.deepEqual(body.chats.map(c => c.id), ['c1', 'c2', 'c3'])
  assert.equal(body.memories.available, true)
  assert.equal(body.memories.total, 2)
  assert.deepEqual(body.memories.categories, { social: 1, void: 1 })
  assert.deepEqual(body.memories.scopes, { shared: 2 })
  assert.equal(body.memories.untrusted, 1)
  assert.deepEqual(body.spaces, ['garden'])
})

test('POST /preview curates items: secret chat dropped, untrusted memory skipped, nothing written', async () => {
  const { status, body } = await call('POST', '/preview', { format: 'chat', split: { validation: 0, seed: 1 } })
  assert.equal(status, 200)
  assert.equal(body.stats.kept, 3)
  assert.equal(body.stats.dropped.secret, 1)
  assert.equal(body.stats.untrustedSkipped, 1)
  const secret = body.items.find(i => i.id === 'chat:c2')
  assert.equal(secret.reason, 'secret')
  assert.equal(secret.turns, undefined)
  assert.ok(!body.text?.includes('sk-'))
  assert.ok(!JSON.stringify(body).includes(['sk', alnum(40)].join('-')))
  const datasetsDir = path.join(ctx.dataDir, 'datasets')
  assert.equal(fs.existsSync(datasetsDir) ? fs.readdirSync(datasetsDir).length : 0, 0)
  const bad = await call('POST', '/preview', { format: 'csv' })
  assert.equal(bad.status, 400)
})

let datasetId = null

test('POST /datasets writes train/val JSONL and a manifest with sha256s, audited without text', async () => {
  const { status, body } = await call('POST', '/datasets', {
    name: 'Ferns', format: 'sharegpt', exclude: ['chat:c3'], split: { validation: 0.5, seed: 3 }, rewrite: true
  })
  assert.equal(status, 200, JSON.stringify(body))
  const manifest = body.dataset
  datasetId = manifest.id
  assert.match(manifest.id, /^ds-\d{8}-[0-9a-f]{6}$/)
  assert.equal(manifest.format, 'sharegpt')
  assert.equal(manifest.axolotlType, 'chat_template')
  assert.equal(manifest.counts.train + manifest.counts.val, 2)
  assert.equal(manifest.counts.excluded, 1)
  assert.equal(manifest.counts.dropped.secret, 1)
  assert.equal(manifest.rewrite.enabled, true)
  assert.equal(manifest.rewrite.rewritten, 1)
  assert.equal(aiCalls, 1, 'only memory items are rewritten')
  const dir = path.join(ctx.dataDir, 'datasets', manifest.id)
  for (const file of ['train.jsonl', 'val.jsonl']) {
    const bytes = fs.readFileSync(path.join(dir, file))
    assert.equal(manifest.files[file].sha256, crypto.createHash('sha256').update(bytes).digest('hex'))
    for (const line of bytes.toString('utf8').trim().split('\n')) assert.ok(Array.isArray(JSON.parse(line).conversations))
  }
  const all = fs.readFileSync(path.join(dir, 'train.jsonl'), 'utf8') + fs.readFileSync(path.join(dir, 'val.jsonl'), 'utf8')
  assert.match(all, /north windowsill/)
  assert.ok(!all.includes('desert'), 'untrusted memory excluded')
  assert.ok(!all.includes('sk-'), 'secret chat dropped')
  const audit = audits.find(a => a.action === 'dataset.export')
  assert.equal(audit.target, manifest.id)
  assert.deepEqual(Object.keys(audit.detail).sort(), ['format', 'rewrite', 'train', 'val'])
})

test('datasets list, show and download; unknown files and ids are refused', async () => {
  const list = await call('GET', '/datasets')
  assert.deepEqual(list.body.datasets.map(d => d.id), [datasetId])
  const one = await call('GET', `/datasets/${datasetId}`)
  assert.equal(one.body.dataset.name, 'Ferns')
  const file = await call('GET', `/datasets/${datasetId}/files/train.jsonl`)
  assert.equal(file.status, 200)
  assert.match(file.headers.get('content-disposition'), /attachment; filename="ferns-train\.jsonl"/)
  assert.ok(file.text.trim().length > 0)
  assert.equal((await call('GET', `/datasets/${datasetId}/files/..%2F..%2F.owner-key`)).status, 400)
  assert.equal((await call('GET', `/datasets/${datasetId}/files/config.yml`)).status, 400)
  assert.equal((await call('GET', '/datasets/ds-20200101-abcdef')).status, 404)
  assert.equal((await call('GET', '/datasets/ds-nope')).status, 400)
})

test('POST /config/preview shows the YAML and enforces bounds', async () => {
  const ok = await call('POST', '/config/preview', { datasetId, target: 'local', form: { baseModel: 'org/model', loraR: 8 } })
  assert.equal(ok.status, 200)
  assert.match(ok.body.yaml, /^lora_r: 8$/m)
  assert.match(ok.body.yaml, /field_messages: "conversations"/)
  const bad = await call('POST', '/config/preview', { datasetId, target: 'local', form: { baseModel: 'org/model', loraR: 9999 } })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /loraR/)
})

test('settings: ssh host must be a configured alias, http URL must be https (or loopback); token is write-only', async () => {
  const badHost = await call('PUT', '/settings', { ssh: { host: 'gpu;id' } })
  assert.equal(badHost.status, 400)
  const unknownHost = await call('PUT', '/settings', { ssh: { host: 'not-in-ssh-config-zz9' } })
  assert.equal(unknownHost.status, 400)
  const plainHttp = await call('PUT', '/settings', { http: { url: 'http://runner.example.test' } })
  assert.equal(plainHttp.status, 400)
  const ok = await call('PUT', '/settings', { http: { url: 'https://runner.example.test/' }, ssh: { remoteDir: 'train/void' } })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body.settings, { ssh: { host: '', remoteDir: 'train/void' }, http: { url: 'https://runner.example.test' } })
  assert.deepEqual(audits.find(a => a.action === 'settings.update').detail, { changed: ['ssh.remoteDir', 'http.url'] })

  assert.equal((await call('PUT', '/runner-token', { token: 'short' })).status, 400)
  const set = await call('PUT', '/runner-token', { token: `tok_${alnum(30)}` })
  assert.equal(set.status, 200)
  assert.equal(secretValues.get('RUNNER_TOKEN'), `tok_${alnum(30)}`)
  const status = await call('GET', '/status')
  assert.equal(status.body.tokenSet, true)
  assert.ok(!status.text.includes(alnum(30)))
  assert.ok(audits.some(a => a.action === 'token.set'))
  await call('DELETE', '/runner-token')
  assert.equal(secretValues.has('RUNNER_TOKEN'), false)
})

test('a local job launched through the API runs the fake trainer to success; launch and cancel are audited', async () => {
  const bad = await call('POST', '/jobs', { datasetId, target: 'local', form: { baseModel: 'org/model', numEpochs: 0 } })
  assert.equal(bad.status, 400)
  const created = await call('POST', '/jobs', { datasetId, target: 'local', form: { baseModel: 'fake/ok' } })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const id = created.body.job.id
  assert.deepEqual(audits.find(a => a.action === 'job.launch'), { action: 'job.launch', target: id, detail: { datasetId, target: 'local', baseModel: 'fake/ok' } })
  const deadline = Date.now() + 15000
  let job = null
  while (Date.now() < deadline) {
    job = (await call('GET', `/jobs/${id}`)).body.job
    if (['succeeded', 'failed'].includes(job.state)) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(job.state, 'succeeded', JSON.stringify(job.tail))
  assert.ok(job.adapterPath.endsWith(path.join(id, 'out')))
  assert.equal((await call('GET', '/jobs')).body.jobs[0].id, id)
  assert.equal((await call('GET', '/jobs')).body.jobs[0].tail, undefined, 'the list carries no log tail')
  assert.equal((await call('POST', `/jobs/${id}/cancel`)).status, 409)
  assert.ok(notes.some(n => /finished/.test(n.title)))

  const ollama = await call('POST', `/jobs/${id}/ollama`, { name: 'bad name', from: 'llama3.2:3b' })
  assert.equal(ollama.status, 400)

  const removed = await call('DELETE', `/jobs/${id}`)
  assert.equal(removed.status, 200)
  assert.ok(audits.some(a => a.action === 'job.delete' && a.target === id))
  assert.equal((await call('GET', `/jobs/${id}`)).status, 404)
})

test('DELETE /datasets/:id removes the files and is audited', async () => {
  const res = await call('DELETE', `/datasets/${datasetId}`)
  assert.equal(res.status, 200)
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'datasets', datasetId)), false)
  assert.ok(audits.some(a => a.action === 'dataset.delete' && a.target === datasetId))
})
