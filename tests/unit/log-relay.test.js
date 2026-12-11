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
const { setIO } = require('../../server/utils/broadcast')
const { createLogRelay } = require('../../server/utils/log-relay')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'log-relay-')))

const startServer = async (t, relay) => {
  const server = http.createServer()
  const io = new Server(server)
  io.use(authenticateOwnerSocket)
  io.on('connection', socket => {
    relay.replay(socket)
    socket.on('ping-test', ack => ack())
  })
  setIO(io)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const clients = []
  t.after(async () => {
    clients.forEach(c => c.close())
    setIO(null)
    await new Promise(resolve => io.close(resolve))
  })
  // Listeners attach before connecting so replayed entries are not missed.
  return async (auth) => {
    const socket = connect(url, { auth, transports: ['websocket'], reconnection: false, autoConnect: false })
    clients.push(socket)
    const seen = []
    socket.on('server-log', entry => seen.push(entry.message))
    socket.connect()
    await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject) })
    return { socket, seen }
  }
}

const settle = (clients) => Promise.all(clients.map(c => new Promise(resolve => c.socket.emit('ping-test', resolve))))

test('live server logs reach owner sockets only', async (t) => {
  const relay = createLogRelay()
  const client = await startServer(t, relay)
  const owner = await client({ key: getKey() })
  const guest = await client({})
  const wrong = await client({ key: 'not-the-key' })

  relay.push('log', 'secret path /home/x')
  relay.push('error', 'boom')
  await settle([owner, guest, wrong])

  assert.deepEqual(owner.seen, ['secret path /home/x', 'boom'])
  assert.deepEqual(guest.seen, [])
  assert.deepEqual(wrong.seen, [])
})

test('buffered logs are replayed to owner sockets only', async (t) => {
  const relay = createLogRelay({ max: 2 })
  relay.push('log', 'one')
  relay.push('log', 'two')
  relay.push('error', 'three')
  const client = await startServer(t, relay)
  const owner = await client({ key: getKey() })
  const guest = await client({})
  await settle([owner, guest])

  assert.deepEqual(owner.seen, ['two', 'three'])
  assert.deepEqual(guest.seen, [])
})

test('log entries carry type, level, message and timestamp', () => {
  const relay = createLogRelay()
  const entry = relay.push('error', 'bad')
  assert.equal(entry.type, 'error')
  assert.equal(entry.level, 'error')
  assert.equal(entry.message, 'bad')
  assert.ok(!Number.isNaN(Date.parse(entry.timestamp)))
  assert.equal(relay.push('info', 'ok').level, 'info')
})

test('relayed and replayed log lines are scrubbed', async (t) => {
  const { registerSecret } = require('../../server/lib/scrub')
  const secret = `relay-secret-${'x7'.repeat(12)}`
  registerSecret(secret)
  const apiKey = ['sk', 'proj', 'Ab1'.repeat(10)].join('-')
  const relay = createLogRelay()
  const entry = relay.push('log', `using ${secret} and ${apiKey}`)
  assert.equal(entry.message, 'using [redacted:secret] and [redacted:api-key]')

  const client = await startServer(t, relay)
  const owner = await client({ key: getKey() })
  relay.push('error', `owner key is ${getKey()}`)
  await settle([owner])
  assert.deepEqual(owner.seen, ['using [redacted:secret] and [redacted:api-key]', 'owner key is [redacted:secret]'])
})
