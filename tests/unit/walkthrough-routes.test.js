const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createWalkthroughService } = require('../../server/services/walkthrough-service')
const { createRouter } = require('../../server/routes/walkthroughs')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-routes-key-')))

const scenario = (id) => ({
  id, name: id, target: { route: '/x', frames: 1 }, phases: [{ name: 'A', steps: [{ action: 'a.b' }] }]
})

const startApp = async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-routes-'))
  const pluginDir = path.join(root, 'pw')
  fs.mkdirSync(pluginDir)
  fs.writeFileSync(path.join(pluginDir, 'p.json'), JSON.stringify(scenario('plug')))
  const events = []
  const service = createWalkthroughService({
    dataRoot: path.join(root, 'data'),
    getPlugins: () => [{ name: 'void-plugin-demo', walkthroughsDir: pluginDir }],
    broadcast: (e, p) => events.push([e, p])
  })
  const app = express()
  app.use(express.json())
  app.use('/api/walkthroughs', createRouter(service))
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/walkthroughs`
  const call = async (method, route, { key, body } = {}) => {
    const res = await fetch(base + route, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(key ? { authorization: `Bearer ${key}` } : {})
      },
      body: body && JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, events }
}

test('GET scenarios is open and returns the success envelope', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/scenarios')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.deepEqual(res.body.scenarios.map(s => s.id), ['plug'])
})

test('writes without owner key are 401, with key succeed', async (t) => {
  const { call, events } = await startApp(t)
  const denied = await call('POST', '/scenarios', { body: scenario('mine') })
  assert.equal(denied.status, 401)
  const key = getKey()
  const created = await call('POST', '/scenarios', { key, body: scenario('mine') })
  assert.equal(created.status, 201)
  assert.equal(created.body.success, true)
  assert.equal(created.body.scenario.source, 'user')
  const session = await call('POST', '/sessions', { key, body: { scenarioId: 'mine' } })
  assert.equal(session.status, 201)
  assert.equal(events.at(-1)[0], 'walkthrough:session')
  const booted = await call('POST', `/sessions/${session.body.session.id}/boot`, { key })
  assert.equal(booted.body.session.status, 'booting')
  const looped = await call('POST', '/sessions', { key, body: { scenarioId: 'mine', loop: true, loopPauseSec: 15 } })
  assert.equal(looped.status, 201)
  assert.deepEqual([looped.body.session.loop, looped.body.session.loopPauseSec], [true, 15])
  const bad = await call('POST', '/sessions', { key, body: { scenarioId: 'mine', loop: true, loopPauseSec: 9999 } })
  assert.equal(bad.status, 400)
})

test('PUT and DELETE on a plugin scenario are 409; duplicate makes an editable copy', async (t) => {
  const { call } = await startApp(t)
  const key = getKey()
  const put = await call('PUT', '/scenarios/plug', { key, body: scenario('plug') })
  assert.equal(put.status, 409)
  assert.equal(put.body.success, false)
  assert.equal((await call('DELETE', '/scenarios/plug', { key })).status, 409)
  const dup = await call('POST', '/scenarios/plug/duplicate', { key, body: { newId: 'plug-copy' } })
  assert.equal(dup.status, 201)
})
