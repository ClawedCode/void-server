const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { createContentService } = require('../server/services/content-service')
const { createLibraryRouter } = require('../server/routes/library')
const { HttpError } = require('../server/lib/json-store')
const { seedIfEmpty } = require('../server/seed')
require('./support/core-lib')

const OWNER = 'test-owner'

const startApp = async (t, generate) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-routes-'))
  const dirs = {
    root,
    themesFile: path.join(root, 'themes.json'),
    templatesFile: path.join(root, 'templates.json'),
    assetsDir: path.join(root, 'assets'),
    invitationsFile: path.join(root, 'invitations.json'),
    mapsDir: path.join(root, 'maps'),
    mapsIndex: path.join(root, 'maps', 'index.json')
  }
  await seedIfEmpty(dirs, path.join(__dirname, '..', 'starter'))
  t.mock.method(console, 'log', () => {})

  const events = []
  const asyncRoute = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next)
  const requireOwner = (req, res, next) =>
    req.headers.authorization === `Bearer ${OWNER}` ? next() : res.status(401).json({ success: false, error: 'Owner key required' })
  const aiCalls = []
  const aiLimit = (req, res, next) => { aiCalls.push(req.path); next() }

  const router = express.Router()
  router.use(requireOwner)
  router.use(express.json())
  router.use('/library', createLibraryRouter({
    express,
    service: createContentService({ dirs, generate }),
    asyncRoute,
    broadcast: (event, payload) => events.push([event, payload]),
    aiLimit
  }))
  const app = express()
  app.use('/api/mud', router)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))

  const base = `http://127.0.0.1:${server.address().port}/api/mud/library`
  const call = async (method, route, { owner = true, body } = {}) => {
    const res = await fetch(base + route, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(owner ? { authorization: `Bearer ${OWNER}` } : {})
      },
      body: body && JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, events, aiCalls }
}

test('routes: POST /library/items without owner -> 401', async (t) => {
  const { call } = await startApp(t)
  const denied = await call('POST', '/items', { owner: false, body: { name: 'x' } })
  assert.equal(denied.status, 401)
  assert.equal((await call('GET', '/items', { owner: false })).status, 401)
})

test('routes: asset CRUD with events and error statuses', async (t) => {
  const { call, events } = await startApp(t)
  const created = await call('POST', '/items', { body: { id: 'r_item', name: 'Routed' } })
  assert.equal(created.status, 200)
  assert.equal((await call('GET', '/items')).body.items.some(i => i.id === 'r_item'), true)
  assert.equal((await call('GET', '/items/r_item')).body.name, 'Routed')
  assert.equal((await call('PUT', '/items/r_item', { body: { name: 'Changed' } })).body.name, 'Changed')
  assert.equal((await call('DELETE', '/items/r_item')).body.success, true)
  assert.equal((await call('GET', '/items/r_item')).status, 404)
  assert.equal((await call('GET', '/items/..%2Fx')).status, 400)
  assert.deepEqual(events.map(e => e[0]), ['library:item-created', 'library:item-updated', 'library:item-deleted'])
})

test('routes: generate endpoints pass through aiLimit and surface provider errors', async (t) => {
  const generate = async () => { throw new HttpError(503, 'AI provider unavailable: off') }
  const { call, aiCalls } = await startApp(t, generate)
  const res = await call('POST', '/clues/generate', { body: { count: 2, themeId: 'terminal' } })
  assert.equal(res.status, 503)
  assert.match(res.body.error, /AI provider unavailable/)
  assert.equal((await call('POST', '/themes/terminal/enrich-affinity')).status, 503)
  assert.equal((await call('POST', '/maps/generate', { body: { themeId: 'terminal', seed: 3 } })).status, 200)
  assert.deepEqual(aiCalls, ['/clues/generate', '/themes/terminal/enrich-affinity', '/maps/generate'])
})

test('routes: generate saves and returns entries', async (t) => {
  const { call, events } = await startApp(t, async () => JSON.stringify([{ id: 'new_clue', name: 'New Clue', type: 'marking', description: 'x' }]))
  const res = await call('POST', '/clues/generate', { body: { count: 1 } })
  assert.equal(res.status, 200)
  assert.equal(res.body.clues[0].id, 'new_clue')
  assert.deepEqual(events.at(-1), ['library:clues-generated', { count: 1 }])
})

test('routes: themes, templates, invitations, maps', async (t) => {
  const { call } = await startApp(t)

  assert.ok((await call('GET', '/themes')).body.themes.length > 0)
  assert.equal((await call('POST', '/themes', { body: { id: 'tt', name: 'T' } })).status, 200)
  assert.equal((await call('POST', '/themes', { body: { id: 'tt' } })).status, 409)
  assert.equal((await call('DELETE', '/themes/tt')).body.success, true)

  assert.ok((await call('GET', '/templates')).body.hero_journey)
  assert.equal((await call('GET', '/templates/missing')).status, 404)

  const inv = await call('POST', '/invitations', { body: { text: 'Hi', theme: 'void' } })
  assert.equal((await call('POST', `/invitations/${inv.body.id}/use`)).body.timesUsed, 1)
  assert.ok((await call('GET', '/invitations/theme/void')).body.some(i => i.id === inv.body.id))
  assert.equal((await call('GET', `/invitations/${inv.body.id}`)).status, 200)

  assert.ok(Array.isArray((await call('GET', '/maps/index')).body))
  assert.ok((await call('GET', '/maps')).body.every(m => m.level))
  assert.equal((await call('GET', '/maps/nope')).status, 404)

  const gen = await call('POST', '/maps/generate', { body: { themeId: 'terminal', seed: 11, size: 'small' } })
  assert.ok(gen.body.level && gen.body.gameMap)
  assert.equal((await call('POST', '/maps/generate', { body: {} })).status, 400)

  const saved = await call('POST', '/maps', { body: { mapData: { ...gen.body.gameMap, theme: 'terminal', id: 'map_route' } } })
  assert.equal(saved.status, 200)
  assert.equal((await call('POST', '/maps/map_route/use')).body.timesUsed, 1)
  assert.equal((await call('DELETE', '/maps/map_route')).body.success, true)
})
