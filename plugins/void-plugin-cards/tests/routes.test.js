// The cards plugin entry and its owner routes end to end (express on loopback) with a fake renderer and the
// ascii text tools in the tool registry: owner auth, templates, preview, render, list, download and delete,
// with the audit trail and the files under data/void-plugin-cards/.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { createToolRegistry } = require('../../../server/services/mcp/tool-registry')
const { HttpError } = require('../../../server/lib/http-error')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { TOOLS } = require('../../void-plugin-ascii/server/tools')
const plugin = require('..')

const ADMIN = 'cards-routes-test-token'
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000208020000', 'hex')
const savedAdmin = process.env.ADMIN_TOKEN

let server = null
let call = null
let dataRoot = null
let rendered = []
let renderError = null
const audits = []

test.before(async () => {
  process.env.ADMIN_TOKEN = ADMIN
  dataRoot = tmpDir('cards-routes-')
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const toolRegistry = createToolRegistry()
  const ascii = toolRegistry.forPlugin('void-plugin-ascii')
  TOOLS.forEach(tool => ascii.register(tool))
  const ctx = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-cards',
    mountPath: '/cards',
    core: { dataRoot, express, toolRegistry, audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) } }
  })
  ctx.services.render = {
    htmlToPng: async (html, options) => {
      if (renderError) throw renderError
      rendered.push({ html, options })
      return PNG
    }
  }
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }
  const app = express()
  app.use(express.json())
  await plugin(app, ctx)
  app.use(errorHandler)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body, { auth = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/cards${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${ADMIN}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const buffer = Buffer.from(await res.arrayBuffer())
    const type = res.headers.get('content-type') || ''
    return { status: res.status, headers: res.headers, buffer, body: type.includes('json') ? JSON.parse(buffer.toString()) : null }
  }
})

test.after(async () => {
  if (savedAdmin === undefined) delete process.env.ADMIN_TOKEN
  else process.env.ADMIN_TOKEN = savedAdmin
  await new Promise(resolve => server.close(resolve))
})

const quote = { template: 'quote', theme: 'dark', size: 'portrait', fields: { quote: 'Measure twice. {{@ascii.decorate style=bold text="Cut"}} once.', author: 'Workshop rule' } }

test('the manifest asks for render, tools and bus and mounts at /cards', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.capabilities, ['render', 'tools', 'bus'])
  assert.equal(manifest.defaultMountPath, '/cards')
  assert.equal(manifest.server.entry, 'server/index.js')
})

test('every route needs the owner credential', async () => {
  for (const [method, route] of [['GET', '/templates'], ['POST', '/preview'], ['GET', '/renders'], ['POST', '/renders'], ['GET', '/renders/x/png'], ['DELETE', '/renders/x']]) {
    const res = await call(method, route, method === 'POST' ? {} : undefined, { auth: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
})

test('GET /templates lists templates, themes, sizes and the inline tools', async () => {
  const { status, body } = await call('GET', '/templates')
  assert.equal(status, 200)
  assert.deepEqual(body.templates.map(t => t.id), ['quote', 'title', 'stat', 'list', 'code'])
  assert.equal(body.templates[0].fields[0].key, 'quote')
  assert.deepEqual(body.themes, ['light', 'dark'])
  assert.deepEqual(body.sizes.map(s => [s.id, s.width, s.height]), [['square', 1080, 1080], ['portrait', 1080, 1350], ['landscape', 1920, 1080]])
  assert.deepEqual(body.inlineTools.map(t => t.name), ['ascii.banner', 'ascii.box', 'ascii.decorate', 'ascii.chart'])
})

test('POST /preview returns the expanded card HTML and inline errors without rendering', async () => {
  const { status, body } = await call('POST', '/preview', quote)
  assert.equal(status, 200)
  assert.match(body.html, /Measure twice\. <span class="tool-inline">𝐂𝐮𝐭<\/span> once\./)
  assert.deepEqual(body.errors, [])
  const broken = await call('POST', '/preview', { template: 'title', fields: { title: '{{@ascii.box style=fancy text="x"}}' } })
  assert.equal(broken.status, 200)
  assert.deepEqual(broken.body.errors.map(e => [e.field, e.name]), [['title', 'ascii.box']])
  assert.equal(rendered.length, 0)
  assert.equal((await call('POST', '/preview', { template: 'nope', fields: {} })).status, 400)
})

test('POST /renders renders the PNG at the chosen size, saves it and audits without text', async () => {
  const { status, body } = await call('POST', '/renders', quote)
  assert.equal(status, 201)
  const { render } = body
  assert.match(render.id, /^[a-z0-9]+-[a-f0-9]{12}$/)
  assert.deepEqual([render.template, render.theme, render.size, render.width, render.height, render.bytes], ['quote', 'dark', 'portrait', 1080, 1350, PNG.length])
  assert.equal(render.fields.quote, quote.fields.quote)
  assert.deepEqual(rendered[0].options, { width: 1080, height: 1350 })
  assert.match(rendered[0].html, /𝐂𝐮𝐭/)

  const dir = path.join(dataRoot, 'void-plugin-cards', 'renders')
  assert.deepEqual(fs.readFileSync(path.join(dir, `${render.id}.png`)), PNG)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${render.id}.json`), 'utf8')).sha256, render.sha256)

  const audit = audits.find(a => a.action === 'plugin.cards.render.create')
  assert.deepEqual(audit, { action: 'plugin.cards.render.create', target: render.id, detail: { template: 'quote', theme: 'dark', size: 'portrait', bytes: PNG.length, calls: 1 } })
})

test('POST /renders refuses a card with inline tool errors (422) and passes a renderer failure on', async () => {
  const before = rendered.length
  const res = await call('POST', '/renders', { template: 'title', fields: { title: '{{@ascii.nope}}' } })
  assert.equal(res.status, 422)
  assert.match(res.body.error, /inline tool/)
  assert.equal(rendered.length, before)

  renderError = new HttpError(503, 'Renderer unavailable: no chromium')
  const down = await call('POST', '/renders', quote)
  renderError = null
  assert.equal(down.status, 503)
  assert.match(down.body.error, /Renderer unavailable/)
})

test('GET /renders lists renders newest first; the PNG downloads with safe headers', async () => {
  const second = (await call('POST', '/renders', { template: 'stat', fields: { value: '3', label: 'Things' } })).body.render
  const { body } = await call('GET', '/renders')
  assert.equal(body.renders[0].id, second.id)
  assert.equal(body.renders.length, 2)

  const png = await call('GET', `/renders/${second.id}/png`)
  assert.equal(png.status, 200)
  assert.equal(png.headers.get('content-type'), 'image/png')
  assert.equal(png.headers.get('x-content-type-options'), 'nosniff')
  assert.match(png.headers.get('content-disposition'), new RegExp(`attachment; filename="card-${second.id}\\.png"`))
  assert.deepEqual(png.buffer, PNG)
})

test('unsafe and unknown ids are refused; DELETE removes both files and is audited', async () => {
  assert.equal((await call('GET', '/renders/..%2F..%2Fsecrets/png')).status, 400)
  assert.equal((await call('GET', '/renders/missing-000000000000/png')).status, 404)
  assert.equal((await call('DELETE', '/renders/missing-000000000000')).status, 404)

  const { renders } = (await call('GET', '/renders')).body
  const id = renders[0].id
  const res = await call('DELETE', `/renders/${id}`)
  assert.equal(res.status, 200)
  const dir = path.join(dataRoot, 'void-plugin-cards', 'renders')
  assert.equal(fs.existsSync(path.join(dir, `${id}.png`)), false)
  assert.equal(fs.existsSync(path.join(dir, `${id}.json`)), false)
  assert.deepEqual(audits.find(a => a.action === 'plugin.cards.render.delete'), { action: 'plugin.cards.render.delete', target: id, detail: {} })
  assert.equal((await call('GET', '/renders')).body.renders.length, 1)
})
