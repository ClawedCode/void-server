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
const { createLogRelay, followLogFile } = require('../../server/utils/log-relay')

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

// followLogFile: initial tail, then appended lines, across truncation and rotation
const logDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-follow-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const follow = (t, file, options = {}) => {
  const seen = []
  const follower = followLogFile(file, line => seen.push(line), { intervalMs: 20, ...options })
  t.after(() => follower.close())
  return { seen, follower }
}

const waitFor = async (check, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for log lines')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('followLogFile sends the last lines of the file, read from its tail only', async (t) => {
  const file = path.join(logDir(t), 'server-out.log')
  // Far more than the tail window, so a whole-file read would be visible in the first line sent
  const lines = Array.from({ length: 20000 }, (_, i) => `line ${i} ${'x'.repeat(40)}`)
  fs.writeFileSync(file, lines.join('\n') + '\n\n')
  const readFile = t.mock.method(fs, 'readFileSync')
  const { seen, follower } = follow(t, file, { initialLines: 50 })
  await follower.ready
  assert.deepEqual(seen, lines.slice(-50))
  assert.equal(readFile.mock.calls.filter(c => c.arguments[0] === file).length, 0)
})

test('followLogFile sends appended lines once they are complete', async (t) => {
  const file = path.join(logDir(t), 'server-out.log')
  fs.writeFileSync(file, 'old\n')
  const { seen, follower } = follow(t, file)
  await follower.ready
  fs.appendFileSync(file, 'new one\nhalf')
  await waitFor(() => seen.length === 2)
  fs.appendFileSync(file, ' done\n')
  await waitFor(() => seen.length === 3)
  assert.deepEqual(seen, ['old', 'new one', 'half done'])
})

test('followLogFile starts again from the top after truncation or rotation', async (t) => {
  const dir = logDir(t)
  const file = path.join(dir, 'server-out.log')
  fs.writeFileSync(file, 'before 1\nbefore 2\nbefore 3\n')
  const { seen, follower } = follow(t, file)
  await follower.ready

  fs.truncateSync(file, 0)
  await new Promise(resolve => setTimeout(resolve, 80))
  fs.appendFileSync(file, 'after truncate\n')
  await waitFor(() => seen.includes('after truncate'))

  fs.renameSync(file, path.join(dir, 'server-out.log.1'))
  await new Promise(resolve => setTimeout(resolve, 80))
  fs.writeFileSync(file, 'rotated\n')
  await waitFor(() => seen.includes('rotated'))
  assert.deepEqual(seen, ['before 1', 'before 2', 'before 3', 'after truncate', 'rotated'])
})

test('followLogFile waits for a missing file and stops after close', async (t) => {
  const file = path.join(logDir(t), 'server-out.log')
  const { seen, follower } = follow(t, file)
  await follower.ready
  assert.deepEqual(seen, [])
  fs.writeFileSync(file, 'created\n')
  await waitFor(() => seen.length === 1)
  follower.close()
  fs.appendFileSync(file, 'after close\n')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual(seen, ['created'])
})
