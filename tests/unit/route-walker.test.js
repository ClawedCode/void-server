// server/lib/route-walker.js against a small synthetic Express app: nested routers, mount and route
// params, custom param patterns, regex and array paths, and the middleware each route passes.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { walkRoutes, mountPathOf } = require('../../server/lib/route-walker')

const noop = (req, res) => res.end()
const gate = (req, res, next) => next()
const otherGate = (req, res, next) => next()
const routeGate = (req, res, next) => next()

const buildApp = () => {
  const app = express()
  app.use(express.json())
  app.get('/health', noop)

  const inner = express.Router({ mergeParams: true })
  inner.get('/:itemId', routeGate, noop)
  inner.delete('/:itemId?', noop)

  const api = express.Router()
  api.use(gate)
  api.get('/', noop)
  api.route('/things/:id').get(noop).put(noop)
  api.post(['/a', '/b'], noop)
  api.get(/^\/re(gex)?$/, noop)
  api.use('/owners/:owner/items', inner)
  api.get('/num/:n(\\d+)', noop)
  api.all('/any', noop)
  app.use('/api/thing', api)

  const scoped = express.Router()
  scoped.use('/private', otherGate)
  scoped.get('/private/x', noop)
  scoped.get('/open', noop)
  app.use('/api/scoped', scoped)

  // A sub-app is opaque to the walker (it hides behind a wrapper function): treated as middleware
  const sub = express()
  sub.get('/ping', noop)
  app.use('/sub', sub)

  app.use('/q/:a(\\d+)', express.Router().get('/z', noop))
  app.use(/^\/rx/, express.Router().get('/y', noop))
  return app
}

const find = (routes, method, path) => routes.find(r => r.method === method && r.path === path)

test('lists every route with its full path and method', () => {
  const routes = walkRoutes(buildApp())
  const listed = routes.map(r => `${r.method} ${r.path}`)
  assert.deepEqual(listed, [
    'GET /health',
    'GET /api/thing',
    'GET /api/thing/things/:id',
    'PUT /api/thing/things/:id',
    'POST /api/thing/a',
    'POST /api/thing/b',
    'GET /api/thing/^\\/re(gex)?$/',
    'GET /api/thing/owners/:owner/items/:itemId',
    'DELETE /api/thing/owners/:owner/items/:itemId?',
    'GET /api/thing/num/:n(\\d+)',
    'ALL /api/thing/any',
    'GET /api/scoped/private/x',
    'GET /api/scoped/open',
    'GET /q/:a(\\d+)/z',
    'GET /^\\/rx/y'
  ])
})

test('regex route paths are kept as patterns and flagged', () => {
  const routes = walkRoutes(buildApp())
  const regex = routes.find(r => r.regex && r.path.includes('re(gex)'))
  assert.ok(regex)
  assert.equal(regex.method, 'GET')
  assert.equal(find(routes, 'GET', '/api/thing/things/:id').regex, false)
  assert.equal(routes.find(r => r.path.endsWith('/y')).regex, true)
})

test('each route carries the middleware that runs before it, with its mount prefix', () => {
  const routes = walkRoutes(buildApp())
  const handles = (r) => r.middleware.map(m => m.handle)

  const nested = find(routes, 'GET', '/api/thing/owners/:owner/items/:itemId')
  assert.ok(handles(nested).includes(gate))
  assert.ok(handles(nested).includes(routeGate))
  assert.equal(nested.middleware.find(m => m.handle === gate).prefix, '/api/thing')

  // Middleware added after a route does not run before it; a sibling mount's gate is not inherited
  assert.ok(!handles(find(routes, 'GET', '/health')).includes(gate))
  assert.ok(!handles(find(routes, 'GET', '/api/scoped/open')).includes(gate))

  // A gate mounted on a sub path is listed with that prefix (callers decide whether it applies)
  const priv = find(routes, 'GET', '/api/scoped/private/x')
  assert.equal(priv.middleware.find(m => m.handle === otherGate).prefix, '/api/scoped/private')
})

test('mountPathOf rebuilds mount paths from the layer regexp', () => {
  const app = buildApp()
  const stack = app._router.stack
  const paths = stack.filter(l => !l.route).map(mountPathOf)
  assert.ok(paths.includes('/api/thing'))
  assert.ok(paths.includes('/q/:a(\\d+)'))
  assert.ok(paths.includes('/^\\/rx/'))
  assert.ok(paths.includes(''))
})

test('an app with no routes yields an empty list', () => {
  assert.deepEqual(walkRoutes(express()), [])
})
