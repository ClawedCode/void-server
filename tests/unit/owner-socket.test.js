const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { Server } = require('socket.io')
const { io: connect } = require('socket.io-client')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { authenticateOwnerSocket } = require('../../server/middleware/require-owner')
const { setIO, broadcastToOwner, revokeOwnerSockets } = require('../../server/utils/broadcast')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-socket-')))

const startServer = async () => {
  const server = http.createServer()
  const io = new Server(server)
  io.use(authenticateOwnerSocket)
  setIO(io)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const clients = []
  const client = async (auth) => {
    const socket = connect(url, { auth, transports: ['websocket'], reconnection: false })
    clients.push(socket)
    await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject) })
    return socket
  }
  const close = async () => {
    clients.forEach(c => c.close())
    setIO(null)
    await new Promise(resolve => io.close(resolve))
  }
  return { io, client, close }
}

// Collects events of a name on a socket; a round-trip ping flushes delivery ordering.
const collect = (socket, event) => {
  const seen = []
  socket.on(event, payload => seen.push(payload))
  return seen
}
const settle = (sockets) => Promise.all(sockets.map(s => new Promise(resolve => s.emit('ping-test', resolve))))

test('owner sockets receive broadcastToOwner, guests connect but do not', async (t) => {
  const { io, client, close } = await startServer()
  t.after(close)
  io.on('connection', socket => socket.on('ping-test', ack => ack()))
  const owner = await client({ key: getKey() })
  const guest = await client({})
  const wrong = await client({ key: 'not-the-key' })
  const got = [owner, guest, wrong].map(s => collect(s, 'secret'))

  broadcastToOwner('secret', { n: 1 })
  await settle([owner, guest, wrong])
  assert.deepEqual(got, [[{ n: 1 }], [], []])

  const serverSockets = [...io.of('/').sockets.values()]
  assert.equal(serverSockets.filter(s => s.data.owner === true).length, 1)
})

test('revokeOwnerSockets removes owner status from connected sockets', async (t) => {
  const { io, client, close } = await startServer()
  t.after(close)
  io.on('connection', socket => socket.on('ping-test', ack => ack()))
  const owner = await client({ key: getKey() })
  const got = collect(owner, 'secret')

  revokeOwnerSockets()
  broadcastToOwner('secret', { n: 2 })
  await settle([owner])
  assert.deepEqual(got, [])
  assert.equal([...io.of('/').sockets.values()].some(s => s.data.owner), false)
})
