// History routes under /api/prompts: list, get, diff and revert, on real services in a temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('node:events')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-history-routes-'))

const execFile = require.resolve('../../server/services/prompt-executor.js')
require.cache[execFile] = { id: execFile, filename: execFile, loaded: true, exports: { getAvailableProviders: () => [] } }
const router = require('../../server/routes/prompts')
const promptService = require('../../server/services/prompt-service')

const call = (method, url, body) => new Promise((resolve) => {
  const req = new EventEmitter()
  const query = Object.fromEntries(new URL(url, 'http://localhost').searchParams)
  Object.assign(req, { method, url, originalUrl: url, headers: {}, body, query })
  const res = { statusCode: 200 }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; resolve(res); return res }
  router.handle(req, res, (err) => resolve({ statusCode: err ? 500 : 404, err }))
})

test('list, get, diff against current, and revert a variable', async () => {
  promptService.createVariable({ id: 'routeVar', name: 'R', content: 'alpha\nbeta' })
  promptService.updateVariable('routeVar', { content: 'alpha\ngamma' })

  const list = await call('GET', '/variables/routeVar/history')
  assert.equal(list.statusCode, 200)
  assert.equal(list.body.versions.length, 2)
  const oldest = list.body.versions.at(-1)
  assert.equal(oldest.item, undefined, 'the list carries no item bodies')

  const one = await call('GET', `/variables/routeVar/history/${oldest.version}`)
  assert.equal(one.body.version.item.content, 'alpha\nbeta')

  const diff = await call('GET', `/variables/routeVar/history/diff?from=${oldest.version}&to=current`)
  assert.equal(diff.statusCode, 200)
  assert.ok(diff.body.diff.lines.some(l => l.type === 'del' && l.text === 'beta'))
  assert.ok(diff.body.diff.lines.some(l => l.type === 'add' && l.text === 'gamma'))

  const revert = await call('POST', `/variables/routeVar/history/${oldest.version}/revert`)
  assert.equal(revert.statusCode, 200)
  assert.equal(revert.body.variable.content, 'alpha\nbeta')
  const after = await call('GET', '/variables/routeVar/history')
  assert.equal(after.body.versions.length, 3)
  assert.equal(after.body.versions[0].reason, 'revert')
})

test('templates use the same routes', async () => {
  promptService.createTemplate({ id: 'routeTpl', name: 'T', template: 'one' })
  promptService.updateTemplate('routeTpl', { template: 'two' })
  const list = await call('GET', '/templates/routeTpl/history')
  const [newest, oldest] = list.body.versions
  const diff = await call('GET', `/templates/routeTpl/history/diff?from=${oldest.version}&to=${newest.version}`)
  assert.ok(diff.body.diff.lines.some(l => l.type === 'add' && l.text === 'two'))
  const revert = await call('POST', `/templates/routeTpl/history/${oldest.version}/revert`)
  assert.equal(revert.body.template.template, 'one')
})

test('unknown items, versions and kinds answer 404 or 400', async () => {
  assert.equal((await call('GET', '/variables/nope/history')).statusCode, 404)
  assert.equal((await call('GET', '/variables/routeVar/history/2000-01-01T00-00-00-000Z')).statusCode, 404)
  assert.equal((await call('GET', '/variables/routeVar/history/diff?from=bad&to=current')).statusCode, 404)
  assert.equal((await call('GET', '/variables/routeVar/history/diff')).statusCode, 400)
  assert.equal((await call('POST', '/variables/routeVar/history/2000-01-01T00-00-00-000Z/revert')).statusCode, 404)
  assert.equal((await call('POST', '/variables/nope/history/2000-01-01T00-00-00-000Z/revert')).statusCode, 404)
  assert.equal((await call('GET', '/secrets/x/history')).statusCode, 404)
})
