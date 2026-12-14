// A relay hub stub on a loopback port: the socket.io `/relay` namespace answering sign-in and
// registration the way the hub does, recording everything a client sends, and able to deliver what
// the hub sends (peers joining and leaving, relayed messages, update notices). Used by the package's
// relay client tests and by void-server's, so both are held to the same traffic.
'use strict'

const http = require('node:http')
const nacl = require('tweetnacl')
const bs58 = require('bs58').default
const { Server } = require('socket.io')

/**
 * @param {object} [options]
 * @param {Array<{serverId: string, manifest: object}>} [options.peers] - Online peers listed on registration
 * @param {number} [options.unansweredAuths] - Sign-ins the hub records but never answers (the first ones)
 */
async function startRelayHub({ peers = [], unansweredAuths = 0 } = {}) {
  const server = http.createServer()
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
      ack({ success: true, peers })
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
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
