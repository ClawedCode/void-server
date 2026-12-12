// The relay client's 'connect' listener is async (it authenticates before registering). A throw in
// there, such as a corrupt data/federation-session.json, must be logged and reported to the UI as an
// auth failure instead of escaping as an unhandled rejection.
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setIO } = require('../../server/utils/broadcast')
const { RelayClientService } = require('../../server/services/federation/relay-client-service')

test('a failing authentication on connect is logged and broadcast, not left unhandled', async (t) => {
  const lines = []
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  const events = []
  setIO({ to: () => ({ emit: (event, data) => events.push([event, data]) }) })
  t.after(() => setIO(null))

  let escaped = null
  const onRejection = (reason) => { escaped = reason }
  process.on('unhandledRejection', onRejection)
  t.after(() => process.off('unhandledRejection', onRejection))

  const client = new RelayClientService()
  client.socket = new EventEmitter()
  client.authenticate = async () => { throw new SyntaxError('Unexpected token } in JSON') }
  client.setupEventHandlers()
  client.socket.emit('connect')
  await new Promise(resolve => setTimeout(resolve, 10))

  assert.equal(escaped, null)
  assert.ok(lines.some(line => line.includes('Relay connect') && line.includes('Unexpected token')), lines.join('\n'))
  assert.deepEqual(events.find(([event]) => event === 'federation:relay-auth-failed'), ['federation:relay-auth-failed', { error: 'Unexpected token } in JSON' }])
})
