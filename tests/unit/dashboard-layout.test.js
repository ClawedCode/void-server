// Dashboard layout (data/config/dashboard-layout.json) and /api/dashboard/layout: the owner's widget
// order, sizes and hidden widgets, saved server-side so it follows them across devices. Validated strictly,
// body capped at 16 KB by the app-wide JSON parser. Temp data dirs, no live services.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createJsonBodyParser } = require('../../server/plugin-loader')
const { validateLayout, createDashboardLayoutStore, MAX_WIDGETS } = require('../../server/services/dashboard-layout')
const { createDashboardRoutes } = require('../../server/routes/dashboard')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-key-')))

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-layout-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('validateLayout accepts core and plugin keys, fills hidden, and rejects anything else', () => {
  assert.deepEqual(validateLayout({
    widgets: [
      { key: 'core:services', size: 'lg' },
      { key: 'void-plugin-mud:summary', size: 'sm', hidden: true }
    ]
  }), [
    { key: 'core:services', size: 'lg', hidden: false },
    { key: 'void-plugin-mud:summary', size: 'sm', hidden: true }
  ])

  const bad = [
    null,
    [],
    {},
    { widgets: 'x' },
    { widgets: [], extra: 1 },
    { widgets: [{ key: 'core:a', size: 'xl' }] },
    { widgets: [{ key: 'core:a', size: 'sm', hidden: 'yes' }] },
    { widgets: [{ key: 'core:a', size: 'sm', color: 'red' }] },
    { widgets: [{ key: 'other:a', size: 'sm' }] },
    { widgets: [{ key: 'core:../x', size: 'sm' }] },
    { widgets: [{ key: 'void-plugin-x/../y:a', size: 'sm' }] },
    { widgets: [{ key: 'core:a', size: 'sm' }, { key: 'core:a', size: 'md' }] },
    { widgets: Array.from({ length: MAX_WIDGETS + 1 }, (_, i) => ({ key: `core:w${i}`, size: 'sm' })) }
  ]
  for (const body of bad) {
    assert.throws(() => validateLayout(body), err => err.status === 400, JSON.stringify(body)?.slice(0, 80))
  }
})

test('store: get is null until saved; save writes the file; reset removes it', async (t) => {
  const file = path.join(tmp(t), 'config', 'dashboard-layout.json')
  const store = createDashboardLayoutStore({ file, now: () => new Date('2026-12-11T10:00:00.000Z') })
  assert.equal(await store.get(), null)

  const saved = await store.save({ widgets: [{ key: 'core:tips', size: 'sm', hidden: true }] })
  assert.deepEqual(saved, { widgets: [{ key: 'core:tips', size: 'sm', hidden: true }], updatedAt: '2026-12-11T10:00:00.000Z' })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, ...saved })
  assert.deepEqual(await store.get(), saved)

  await store.reset()
  assert.equal(fs.existsSync(file), false)
  assert.equal(await store.get(), null)
  await store.reset() // resetting twice is fine
})

test('store: an unreadable or foreign-shaped file reads as no layout', async (t) => {
  const file = path.join(tmp(t), 'dashboard-layout.json')
  const store = createDashboardLayoutStore({ file })
  fs.writeFileSync(file, '{oops')
  t.mock.method(console, 'log', () => {})
  assert.equal(await store.get(), null)
  fs.writeFileSync(file, JSON.stringify({ version: 1, widgets: [{ key: 'nope', size: 'sm' }] }))
  assert.equal(await store.get(), null)
})

const startApp = async (t) => {
  const dir = tmp(t)
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const store = createDashboardLayoutStore({ file: path.join(dir, 'config', 'dashboard-layout.json') })
  const app = express()
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use(ownerGate)
  app.use('/api/dashboard', createDashboardRoutes({ store }))
  app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const call = async (method, body, { owner = true, raw } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/dashboard/layout`, {
      method,
      headers: {
        ...(body !== undefined || raw ? { 'content-type': 'application/json' } : {}),
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, dir }
}

test('GET/PUT/DELETE /api/dashboard/layout round-trip for the owner', async (t) => {
  const { call } = await startApp(t)
  assert.deepEqual(await call('GET'), { status: 200, body: { success: true, layout: null } })

  const widgets = [{ key: 'void-plugin-mud:summary', size: 'md', hidden: false }, { key: 'core:hero', size: 'lg', hidden: true }]
  const put = await call('PUT', { widgets })
  assert.equal(put.status, 200)
  assert.deepEqual(put.body.layout.widgets, widgets)

  const got = await call('GET')
  assert.deepEqual(got.body.layout.widgets, widgets)
  assert.equal(typeof got.body.layout.updatedAt, 'string')

  assert.deepEqual(await call('DELETE'), { status: 200, body: { success: true, layout: null } })
  assert.deepEqual((await call('GET')).body.layout, null)
})

test('the layout route is owner-only, validated and size-capped', async (t) => {
  const { call } = await startApp(t)
  assert.equal((await call('GET', undefined, { owner: false })).status, 401)
  assert.equal((await call('PUT', { widgets: [] }, { owner: false })).status, 401)
  assert.equal((await call('DELETE', undefined, { owner: false })).status, 401)

  const bad = await call('PUT', { widgets: [{ key: 'core:a', size: 'huge' }] })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.success, false)
  assert.match(bad.body.error, /size/)

  const big = await call('PUT', undefined, { raw: JSON.stringify({ widgets: [], pad: 'x'.repeat(20 * 1024) }) })
  assert.equal(big.status, 413)
  assert.equal((await call('GET')).body.layout, null, 'nothing was saved')
})
