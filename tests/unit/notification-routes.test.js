// /api/notifications: list with filters and paging, read, read-all, dismiss and clear-read. Owner only,
// with strict id and query validation; the change event reaches owner sockets only.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { Server } = require('socket.io')
const { io: connect } = require('socket.io-client')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { authenticateOwnerSocket } = require('../../server/middleware/require-owner')
const { setIO } = require('../../server/utils/broadcast')
const { createNotificationStore } = require('../../server/services/notifications')
const { createNotificationRoutes } = require('../../server/routes/notifications')
const { tmpDir } = require('./helpers/tmp-dir')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'notification-routes-key-')))

const tmpFile = () => path.join(tmpDir('notification-routes-'), 'notifications.json')

const startApp = async (t, storeOptions = { emit: () => {} }) => {
  const notifications = createNotificationStore({ file: tmpFile(), log: () => {}, ...storeOptions })
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/notifications', createNotificationRoutes({ notifications }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const base = `http://127.0.0.1:${server.address().port}/api/notifications`
  const call = async (method, route = '', { owner = true } = {}) => {
    const res = await fetch(`${base}${route}`, { method, headers: owner ? { authorization: `Bearer ${getKey()}` } : {} })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { notifications, call }
}

const seed = async (notifications) => {
  const low = await notifications.notify({ title: 'low', source: 'core:test', priority: 'low' })
  const high = await notifications.notify({ title: 'high', source: 'core:test', priority: 'high' })
  const crit = await notifications.notify({ title: 'crit', source: 'core:test', priority: 'critical' })
  return { low, high, crit }
}

test('every notification route needs the owner', async (t) => {
  const { notifications, call } = await startApp(t)
  const { low } = await seed(notifications)
  for (const [method, route] of [['GET', ''], ['POST', `/${low.id}/read`], ['POST', '/read-all'], ['POST', `/${low.id}/dismiss`], ['DELETE', '']]) {
    assert.equal((await call(method, route, { owner: false })).status, 401, `${method} ${route}`)
  }
  assert.equal((await notifications.counts()).unread, 3)
})

test('GET lists items with counts; unread, priority, limit and offset filter it', async (t) => {
  const { notifications, call } = await startApp(t)
  const { low, high, crit } = await seed(notifications)
  await notifications.markRead(high.id)

  const all = await call('GET')
  assert.equal(all.status, 200)
  assert.equal(all.body.success, true)
  assert.equal(all.body.total, 3)
  assert.deepEqual(all.body.counts, { unread: 2, low: 1, normal: 0, high: 0, critical: 1 })

  const ids = async (query) => (await call('GET', query)).body.items.map(i => i.id).sort()
  assert.deepEqual(await ids('?unread=true'), [low.id, crit.id].sort())
  assert.deepEqual(await ids('?unread=1'), [low.id, crit.id].sort())
  assert.deepEqual(await ids('?unread=false'), [high.id])
  assert.deepEqual(await ids('?priority=critical'), [crit.id])
  const page = await call('GET', '?limit=1&offset=1')
  assert.equal(page.body.items.length, 1)
  assert.equal(page.body.total, 3)
  assert.equal(page.body.limit, 1)
  assert.equal(page.body.offset, 1)
  assert.equal(page.body.hasMore, true)
  assert.equal((await call('GET', '?limit=1&offset=2')).body.hasMore, false)
})

test('GET refuses malformed filters', async (t) => {
  const { call } = await startApp(t)
  for (const query of ['?unread=maybe', '?priority=urgent', '?limit=0', '?limit=500', '?limit=abc', '?offset=-1', '?offset=1.5', '?limit=1e2', '?priority=low&priority=high', '?limit=1&limit=2', '?offset=1&offset=2']) {
    assert.equal((await call('GET', query)).status, 400, query)
  }
})

test('POST /:id/read and /:id/dismiss; malformed ids are 400 and unknown ids 404', async (t) => {
  const { notifications, call } = await startApp(t)
  const { low, high } = await seed(notifications)
  const read = await call('POST', `/${low.id}/read`)
  assert.equal(read.status, 200)
  assert.equal(read.body.item.read, true)
  assert.equal(read.body.counts.unread, 2)

  const dismissed = await call('POST', `/${high.id}/dismiss`)
  assert.equal(dismissed.status, 200)
  assert.equal(dismissed.body.item.dismissed, true)
  assert.deepEqual((await call('GET')).body.items.map(i => i.id).includes(high.id), false)

  assert.equal((await call('POST', '/ntf_000000000000/read')).status, 404)
  assert.equal((await call('POST', '/ntf_000000000000/dismiss')).status, 404)
  for (const bad of ['nope', 'ntf_XYZ', 'ntf_0000000000000', 'NTF_000000000000', 'ntf_00000000000g', 'ntf_000000000000%20']) {
    assert.equal((await call('POST', `/${bad}/read`)).status, 400, bad)
    assert.equal((await call('POST', `/${bad}/dismiss`)).status, 400, bad)
  }
})

test('POST /read-all marks everything read; DELETE clears read items only', async (t) => {
  const { notifications, call } = await startApp(t)
  const { low } = await seed(notifications)
  await notifications.markRead(low.id)
  const cleared = await call('DELETE')
  assert.equal(cleared.status, 200)
  assert.equal(cleared.body.removed, 1)
  assert.equal((await call('GET')).body.total, 2)

  const all = await call('POST', '/read-all')
  assert.equal(all.status, 200)
  assert.equal(all.body.updated, 2)
  assert.equal(all.body.counts.unread, 0)
  assert.equal((await call('DELETE')).body.removed, 2)
  assert.equal((await call('GET')).body.total, 0)
})

// Socket.IO with the real owner handshake: the store's default emit reaches owner sockets only.
const startSockets = async (t) => {
  const server = http.createServer()
  const io = new Server(server)
  io.use(authenticateOwnerSocket)
  io.on('connection', socket => socket.on('ping-test', ack => ack()))
  setIO(io)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const clients = []
  t.after(async () => {
    clients.forEach(c => c.close())
    setIO(null)
    await new Promise(resolve => io.close(resolve))
  })
  return async (auth) => {
    const socket = connect(url, { auth, transports: ['websocket'], reconnection: false })
    clients.push(socket)
    await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject) })
    return socket
  }
}

test('notifications:changed is emitted to owner sockets only', async (t) => {
  const client = await startSockets(t)
  const owner = await client({ key: getKey() })
  const guest = await client({})
  const wrong = await client({ key: 'not-the-key' })
  const seen = [owner, guest, wrong].map(socket => {
    const got = []
    socket.on('notifications:changed', payload => got.push(payload))
    return got
  })
  const notifications = createNotificationStore({ file: tmpFile(), log: () => {} }) // default emit
  await notifications.notify({ title: 'Peer awaiting trust', source: 'core:federation', priority: 'normal' })
  await Promise.all([owner, guest, wrong].map(s => new Promise(resolve => s.emit('ping-test', resolve))))
  assert.equal(seen[0].length, 1)
  assert.deepEqual(seen[0][0].counts, { unread: 1, low: 0, normal: 1, high: 0, critical: 0 })
  assert.deepEqual([seen[1], seen[2]], [[], []])
})
