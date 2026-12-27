// A relay hub stub on a loopback port: the socket.io `/relay` namespace answering sign-in and
// registration the way the hub does, recording everything a client sends, and able to deliver what
// the hub sends (peers joining and leaving, relayed messages, update notices). Used by the package's
// relay client tests and by void-server's, so both are held to the same traffic.
//
// By default it is an older hub: no `features` in its registration answer and no relay:sealed. With
// `features: ['sealed']` it routes relay:sealed between the servers connected to it, as README.md
// (Relay, Sealed messages) specifies; `sealed: 'drop'` takes them and never answers, and `tamper` lets a
// test stand in for a hub that changes what it carries.
'use strict'

const http = require('node:http')
const nacl = require('tweetnacl')
const bs58 = require('bs58').default
const { Server } = require('socket.io')
const { MAX_SEALED_BYTES, SEALED_DELIVERY_TIMEOUT_MS } = require('../../src/relay')

/**
 * @param {object} [options]
 * @param {Function} [options.onRequest] - Answer the hub's plain HTTP requests (default: 404)
 * @param {number} [options.port] - Listen on this port (a hub coming back), default any free one
 * @param {Array<{serverId: string, manifest: object}>} [options.peers] - Online peers listed on registration
 * @param {number} [options.unansweredAuths] - Sign-ins the hub records but never answers (the first ones)
 * @param {string[]} [options.features] - Listed in the registration answer; 'sealed' routes relay:sealed
 * @param {'route'|'drop'} [options.sealed] - With the sealed feature: deliver (default) or swallow relay:sealed
 * @param {{request?: Function, answer?: Function}} [options.tamper] - Change what the hub delivers to the
 *   peer ({ from, envelope, messageId }) or the peer's answer it passes back
 * @param {number} [options.deliveryTimeoutMs] - How long to wait for the peer's acknowledgement (default
 *   SEALED_DELIVERY_TIMEOUT_MS)
 */
async function startRelayHub({ peers = [], unansweredAuths = 0, features = [], sealed = 'route', tamper = {}, deliveryTimeoutMs = SEALED_DELIVERY_TIMEOUT_MS, port = 0,
  onRequest = (req, res) => res.writeHead(404).end() } = {}) {
  const server = http.createServer(onRequest)
  const io = new Server(server, { transports: ['websocket'] })
  const received = [] // [event, payload] in the order the hub got them
  const connections = []
  let issued = 0

  io.of('/relay').on('connection', (socket) => {
    connections.push(socket)
    socket.on('relay:auth', (payload, ack) => {
      received.push(['relay:auth', payload])
      if (received.filter(([event]) => event === 'relay:auth').length <= unansweredAuths) return
      const { publicKey, signature, message } = payload || {}
      const valid = typeof message === 'string' && nacl.sign.detached.verify(Buffer.from(message, 'utf8'), bs58.decode(signature), bs58.decode(publicKey))
      if (!valid) return ack({ success: false, error: 'Invalid signature' })
      socket.data.authenticated = true
      issued++
      ack({ success: true, sessionToken: `session-${issued}`, expiresAt: Date.now() + 7 * 24 * 3600 * 1000 })
    })
    socket.on('relay:register', (manifest, ack) => {
      received.push(['relay:register', manifest])
      if (!socket.data.authenticated) return ack({ success: false, error: 'Authentication required', requiresAuth: true })
      socket.data.serverId = manifest?.serverId
      socket.data.relayFeatures = Array.isArray(manifest?.relayFeatures) ? manifest.relayFeatures : []
      ack(features.length ? { success: true, peers, features } : { success: true, peers })
    })
    if (features.includes('sealed')) {
      // Routed to the connected server registered as `to`, named by the server it came from; the peer's
      // acknowledgement goes back as `answer`. Refusals as README.md (Relay, Sealed messages) lists them.
      socket.on('relay:sealed', async (message, ack) => {
        received.push(['relay:sealed', message])
        if (sealed === 'drop') return
        const refuse = (code, error) => ack({ success: false, code, error })
        if (!socket.data.serverId) return refuse('not-registered', 'Not registered')
        if (Buffer.byteLength(JSON.stringify(message?.envelope ?? null)) > MAX_SEALED_BYTES) return refuse('too-large', 'The sealed message is too large')
        const target = connections.find(s => s.connected && s.data.serverId === message?.to)
        if (!target) return refuse('target-offline', 'Target not connected')
        if (!target.data.relayFeatures.includes('sealed')) return refuse('target-unsupported', 'Target does not take sealed messages')
        const delivered = { from: socket.data.serverId, envelope: message.envelope, messageId: message.messageId }
        const answer = await target.timeout(deliveryTimeoutMs).emitWithAck('relay:sealed', tamper.request ? tamper.request(delivered) : delivered)
          .catch(() => null)
        if (answer === null) return refuse('target-timeout', 'Target did not answer')
        ack({ success: true, answer: tamper.answer ? tamper.answer(answer) : answer })
      })
    }
  })

  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const latest = () => connections[connections.length - 1]

  return {
    url,
    port: server.address().port,
    received,
    connections,
    /** Resolves once the hub has received `count` events (or rejects after `ms`) */
    waitFor: (count, ms = 3000) => new Promise((resolve, reject) => {
      const started = Date.now()
      const check = () => {
        if (received.length >= count) return resolve(received.slice())
        if (Date.now() - started > ms) return reject(new Error(`hub got ${received.length} of ${count} events: ${JSON.stringify(received)}`))
        setTimeout(check, 10)
      }
      check()
    }),
    /** Send a hub event to the latest client */
    emit: (event, data) => latest().emit(event, data),
    /** Relay a message to the latest client and resolve with its acknowledgement */
    deliver: (envelope) => latest().timeout(3000).emitWithAck('relay:message', envelope),
    /** Drop the latest client's connection as a network failure would (the client reconnects by itself) */
    drop: () => latest().conn.close(),
    close: () => new Promise(resolve => { io.close(); server.close(() => resolve()) })
  }
}

module.exports = { startRelayHub }
