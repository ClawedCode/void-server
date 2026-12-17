// A client of the relay hub, for a server without a public address: it signs in with a wallet,
// registers its manifest, follows which peers are online and answers the messages other peers relay
// to it. A separate entry point (`@clawedcode/federation-bootstrap/relay-client`): socket.io-client
// is an optional peer dependency, loaded on the first connect, so the rest of the package never needs it.
//
// The traffic is void-server's (its relay client is a subclass of this one): `relay:auth` with
// { publicKey, signature, message }, then `relay:register` with the manifest; a cached session is
// tried first and replaced when the hub asks for a sign-in again. With a hub that lists the `sealed`
// feature in its registration answer, `relay:sealed` carries envelopes sealed for one peer (sendSealed,
// onSealed); with any other hub the client never emits it.
//
// Like Dht, every step that touches the host server is a method a subclass may override (signAuth,
// getManifest, the session hooks, the on* hooks, refuseSender and refuseMessage); the defaults come
// from the options and emit events on the client.
'use strict'

const http = require('node:http')
const https = require('node:https')
const { EventEmitter } = require('node:events')
const crypto = require('node:crypto')
const {
  DEFAULT_RELAY_URL, RELAY_EVENTS, RELAY_FEATURES, MAX_SEALED_BYTES, SEALED_SEND_TIMEOUT_MS, SEALED_REFUSALS, sealedRequest,
  relaySocketUrl, relayAuthMessage, relayOnlyEndpoint
} = require('./relay')
const { createRateLimiter } = require('./routes')
const { validateEndpoint } = require('./endpoints')
const { publicOnlyLookup, parseJson, DEFAULT_MAX_BYTES } = require('./http')

// A cached session is used only while it has more than this left
const SESSION_MARGIN_MS = 60 * 60 * 1000

// Reconnect backoff: socket.io doubles the delay (with jitter) up to the cap, for a bounded number of tries
const RECONNECT_DEFAULTS = Object.freeze({ delayMs: 5000, maxDelayMs: 30000, attempts: 10 })
const RECONNECT_LIMITS = Object.freeze({ minDelayMs: 1000, maxDelayMs: 5 * 60 * 1000, maxAttempts: 100 })

const clamp = (value, min, max, fallback) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback)

/** The reconnect settings, each held within RECONNECT_LIMITS (no unbounded retrying or waiting). */
function reconnectSettings({ delayMs, maxDelayMs, attempts } = {}) {
  const delay = clamp(delayMs, RECONNECT_LIMITS.minDelayMs, RECONNECT_LIMITS.maxDelayMs, RECONNECT_DEFAULTS.delayMs)
  return {
    delayMs: delay,
    maxDelayMs: clamp(maxDelayMs, delay, RECONNECT_LIMITS.maxDelayMs, Math.max(delay, RECONNECT_DEFAULTS.maxDelayMs)),
    attempts: clamp(attempts, 1, RECONNECT_LIMITS.maxAttempts, RECONNECT_DEFAULTS.attempts)
  }
}

/** socket.io-client's io(), required only when a client first connects */
function loadSocketIo() {
  try {
    return require('socket.io-client').io
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err
    throw new Error('The relay client needs socket.io-client: npm install socket.io-client@^4.8')
  }
}

// What a step of signing in or registering resolves to once its connection is gone: the caller
// drops it without touching the client's state, which belongs to the connection that followed
const DISCONNECTED = Object.freeze({ success: false, error: 'Disconnected from the relay hub', stale: true })
// What askHub resolves to when the hub does not answer within ackTimeoutMs
const NO_ANSWER = Object.freeze({ success: false, error: 'No answer from the relay hub' })

// The hub's refusals of relay:sealed that come before the envelope reached the peer, as sendSealed codes;
// any other refusal may come after (see SEALED_REFUSALS)
const SEALED_NOT_DELIVERED = {
  [SEALED_REFUSALS.NOT_REGISTERED]: 'relay-down',
  [SEALED_REFUSALS.RATE_LIMITED]: 'relay-rate-limited',
  [SEALED_REFUSALS.TOO_LARGE]: 'too-large',
  [SEALED_REFUSALS.TARGET_OFFLINE]: 'peer-offline',
  [SEALED_REFUSALS.TARGET_UNSUPPORTED]: 'peer-unsupported'
}

class RelayClient extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {string} [options.relayUrl] - The hub (default the ClawedCode hub)
   * @param {boolean} [options.allowPrivateRelay] - Let the hub's address be private (a hub on this machine). Default false
   * @param {{serverId: string}} [options.identity] - This server's identity (only serverId is read)
   * @param {(message: string) => ({publicKey: string, signature: string}|object|Promise)} [options.signAuth] -
   *   Sign the sign-in text with a Solana wallet: { publicKey, signature (base58 Ed25519 over the UTF-8 text) };
   *   any answer without a signature is the sign-in's result as it is ({ success: false, error })
   * @param {object|(() => object)} [options.manifest] - What to register with (see buildManifest)
   * @param {{load?: Function, save?: Function, clear?: Function}} [options.session] - Keep the hub's session token
   * @param {(peer: {serverId: string, manifest: object, endpoint: string, listed: boolean}) => void} [options.onPeer] - A peer is online
   * @param {{delayMs?: number, maxDelayMs?: number, attempts?: number}} [options.reconnect] - Backoff (bounded, see RECONNECT_LIMITS)
   * @param {number} [options.ackTimeoutMs] - How long to wait for the hub to answer sign-in and registration; 0 for no limit (default 30 s)
   * @param {number} [options.maxPayloadBytes] - Largest chunked message payload to parse (default 5 MiB)
   * @param {{windowMs?: number, max?: number}} [options.sealedRateLimit] - relay:sealed deliveries taken per sender
   *   (default 60 a minute); more are refused before the handler sees them
   * @param {Function} [options.io] - socket.io-client's io(), if not the one installed
   * @param {{log?: Function, error?: Function}} [options.logger] - Silent by default
   */
  constructor(options = {}) {
    super()
    this.options = options
    this.socket = null
    this.relayUrl = options.relayUrl || DEFAULT_RELAY_URL
    this.connectedPeers = new Map() // serverId -> manifest
    this.messageHandlers = new Map() // type -> handler function
    this.sealedHandler = null // (from, envelope) => answer, for relay:sealed
    this.hubFeatures = new Set() // what the hub listed when it answered registration (RELAY_FEATURES)
    this.isConnected = false
    this.isAuthenticated = false
    this.sessionToken = null
    this.sessionExpiresAt = null
    this.reconnectAttempts = 0
    this.reconnect = reconnectSettings(options.reconnect)
    this.maxReconnectAttempts = this.reconnect.attempts
    this.ackTimeoutMs = options.ackTimeoutMs ?? 30000
    // Counts connections: each 'connect' and each disconnect starts a new one, and a sign-in or
    // registration still running for an earlier one is dropped when it resumes (see isStale)
    this.connection = 0
    this.pendingAnswers = new Set() // the hub answers awaited on the current connection
    this.maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_BYTES
    this.sealedLimiter = createRateLimiter({ windowMs: 60000, max: 60, maxEntries: 1000, ...options.sealedRateLimit })

    // What any server answers: who it is, and its manifest
    this.onMessage('federation:ping', () => ({ pong: true, serverId: this.getIdentity()?.serverId, timestamp: Date.now() }))
    this.onMessage('federation:get-manifest', () => this.getManifest())
  }

  // --- Hooks: a subclass overrides these, the defaults use the options ---

  getIdentity() { return this.options.identity }

  getManifest() {
    const { manifest } = this.options
    return typeof manifest === 'function' ? manifest() : manifest
  }

  signAuth(message) {
    if (!this.options.signAuth) return { success: false, error: 'No wallet to sign in to the relay hub with' }
    return this.options.signAuth(message)
  }

  /** { ok, allowPrivate } or { ok: false, reason } for the hub's address (see validateEndpoint) */
  checkRelayUrl(url) { return validateEndpoint(url, { allowPrivate: Boolean(this.options.allowPrivateRelay) }) }

  loadSession() { return this.options.session?.load?.() || null }
  saveSession(session) { return this.options.session?.save?.(session) }
  clearSession() { return this.options.session?.clear?.() }

  /** An answer to send back instead of handling a message from `from` (a blocked sender), or null */
  refuseSender(_from, _type) { return null }

  /** An answer to send back instead of handling this (parsed) message, or null */
  refuseMessage(_from, _type, _payload) { return null }

  onConnected() { this.emit('connected') }
  onDisconnected(reason) { this.emit('disconnected', reason) }
  onConnectError(error) { this.emit('connect-error', error) }
  onReconnectFailed() { this.emit('reconnect-failed') }
  /** Signing in failed: result is the hub's answer or the reason ({ success: false, error, ... }) */
  onAuthFailed(result) { this.emit('auth-failed', result) }
  /** Connecting failed unexpectedly (a hook threw) */
  onConnectFailed(err) {
    this.logError(`Connect failed: ${err?.message || String(err)}`)
    this.emit('auth-failed', { error: err?.message || String(err) })
  }

  onRegistered(manifest, peers) { this.emit('registered', { serverId: manifest.serverId, peers }) }

  /** A peer is online: listed when this server registered (listed: true) or announced as it joined */
  onPeerJoined(serverId, manifest, { listed }) {
    const peer = { serverId, manifest: { ...manifest, serverId }, endpoint: relayOnlyEndpoint(serverId), listed }
    this.options.onPeer?.(peer)
    this.emit('peer-joined', peer)
  }

  onPeerLeft(serverId) { this.emit('peer-left', { serverId }) }
  onMemoriesUpdated(data) { this.emit('memories-updated', data) }
  onAudioUpdated(data) { this.emit('audio-updated', data) }

  log(message) { this.options.logger?.log?.(`Relay: ${message}`) }
  logRefusal(message) { this.log(message) }
  logError(message, ...rest) { this.options.logger?.error?.(`Relay: ${message}`, ...rest) }

  // --- The client ---

  /** Connect (and sign in, and register) unless connected already. */
  connect() {
    if (this.socket?.connected) return

    const target = this.checkRelayUrl(this.relayUrl)
    if (!target.ok) {
      this.log(`Not connecting to ${this.relayUrl}: ${target.reason}`)
      this.onConnectError(new Error(`Relay URL refused: ${target.reason}`))
      return
    }

    this.log(`Connecting to ${this.relayUrl}/relay...`)
    const io = this.options.io || loadSocketIo()
    const socketUrl = relaySocketUrl(this.relayUrl)
    this.socket = io(socketUrl, {
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: this.reconnect.delayMs,
      reconnectionDelayMax: this.reconnect.maxDelayMs,
      reconnectionAttempts: this.reconnect.attempts,
      // Unless the hub may be private, its name must resolve to public addresses only, checked on
      // every connection and used for it (see publicOnlyLookup)
      ...(!target.allowPrivate && { agent: new (socketUrl.startsWith('wss:') ? https : http).Agent({ lookup: publicOnlyLookup }) })
    })

    this.setupEventHandlers()
  }

  setupEventHandlers() {
    this.socket.on('connect', () => {
      const connection = this.newConnection()
      Promise.resolve()
        .then(() => this.handleConnect(connection))
        .catch(err => this.onConnectFailed(err))
        .catch(err => this.logError(`Connect failed: ${err?.message || String(err)}`))
    })

    this.socket.on('disconnect', (reason) => {
      this.newConnection()
      this.log(`Disconnected (${reason})`)
      this.isConnected = false
      this.isAuthenticated = false
      this.sessionToken = null
      this.connectedPeers.clear()
      this.hubFeatures = new Set()
      this.onDisconnected(reason)
    })

    this.socket.on('connect_error', (error) => {
      this.reconnectAttempts++
      // A hub name that resolves to a non-public address shows as a transport error; say why
      const cause = error.description?.error // the WebSocket's ErrorEvent
      const refused = cause?.code === 'ENOTPUBLIC' ? ` (${cause.message})` : ''
      this.log(`Connection error (attempt ${this.reconnectAttempts}): ${error.message}${refused}`)
      this.onConnectError(error)
    })
    this.socket.io?.on?.('reconnect_failed', () => {
      this.log(`Gave up reconnecting after ${this.reconnect.attempts} attempts`)
      this.onReconnectFailed()
    })

    // A notice without a server ID is ignored (a throw in a socket listener would stop the process)
    this.socket.on(RELAY_EVENTS.PEER_JOINED, (data) => {
      const { serverId, manifest } = data || {}
      if (!serverId) return
      this.connectedPeers.set(serverId, manifest)
      this.log(`Peer joined: ${serverId}`)
      this.onPeerJoined(serverId, manifest, { listed: false })
    })

    this.socket.on(RELAY_EVENTS.PEER_LEFT, (data) => {
      const { serverId } = data || {}
      if (!serverId) return
      this.connectedPeers.delete(serverId)
      this.log(`Peer left: ${serverId}`)
      this.onPeerLeft(serverId)
    })

    this.socket.on(RELAY_EVENTS.MESSAGE, (envelope, ackCallback) => {
      this.handleIncomingMessage(envelope, ackCallback)
    })

    this.socket.on(RELAY_EVENTS.SEALED, (message, ackCallback) => {
      this.handleIncomingSealed(message, ackCallback)
    })

    this.socket.on(RELAY_EVENTS.MEMORIES_UPDATED, (data) => this.onMemoriesUpdated(data || {}))
    this.socket.on(RELAY_EVENTS.AUDIO_UPDATED, (data) => this.onAudioUpdated(data || {}))
  }

  /** Start a new connection: what is still awaited for the previous one resolves as DISCONNECTED. */
  newConnection() {
    this.connection++
    for (const pending of [...this.pendingAnswers]) pending.settle(DISCONNECTED)
    return this.connection
  }

  /** True once `connection` is no longer the current one (a disconnect or a new connect followed). */
  isStale(connection) {
    return connection !== this.connection
  }

  /**
   * The hub's answer to an emit on the current connection, or a stand-in: none in ackTimeoutMs, or
   * DISCONNECTED when the connection ends first (the timer goes with it).
   */
  askHub(event, payload, { timeoutMs = this.ackTimeoutMs } = {}) {
    return new Promise((resolve) => {
      const pending = {
        timer: null,
        settle: (answer) => {
          if (!this.pendingAnswers.delete(pending)) return
          clearTimeout(pending.timer)
          resolve(answer)
        }
      }
      this.pendingAnswers.add(pending)
      if (!this.socket) return pending.settle(DISCONNECTED)
      const answered = (response) => pending.settle(response || { success: false, error: 'Empty answer from the relay hub' })
      if (!(timeoutMs > 0)) return this.socket.emit(event, payload, answered)
      // socket.io's timeout drops its own acknowledgement callback too, so an unanswered event leaves nothing
      // behind; a socket without one gets a timer
      if (typeof this.socket.timeout === 'function') {
        return this.socket.timeout(timeoutMs).emit(event, payload, (err, response) => (err ? pending.settle(NO_ANSWER) : answered(response)))
      }
      pending.timer = setTimeout(() => pending.settle(NO_ANSWER), timeoutMs)
      pending.timer.unref?.()
      this.socket.emit(event, payload, answered)
    })
  }

  async handleConnect(connection = this.connection) {
    this.log('Connected to relay hub')
    this.isConnected = true
    this.reconnectAttempts = 0
    this.onConnected()

    // Sign in before registering
    const authResult = await this.authenticate(connection)
    if (authResult.stale) return
    if (authResult.success) {
      await this.register(connection)
    } else {
      this.log(`Auth failed, not registering: ${authResult.error}`)
      this.onAuthFailed(authResult)
    }
  }

  /**
   * Sign in to the hub: a cached session that still has an hour left, else the wallet's signature
   * over relayAuthMessage(serverId). Resolves { success: true } or the reason it failed (DISCONNECTED
   * when `connection` ended meanwhile: then nothing about the client or the stored session changed).
   */
  async authenticate(connection = this.connection) {
    const identity = this.getIdentity()
    if (!identity) return { success: false, error: 'No federation identity' }

    const cached = await this.loadSession()
    if (this.isStale(connection)) return DISCONNECTED
    if (cached?.sessionToken && cached.expiresAt > Date.now() + SESSION_MARGIN_MS) {
      this.isAuthenticated = true
      this.sessionToken = cached.sessionToken
      this.sessionExpiresAt = cached.expiresAt
      this.log('Using persisted session token')
      return { success: true, cached: true }
    }

    const message = relayAuthMessage(identity.serverId)
    const signed = await this.signAuth(message)
    if (this.isStale(connection)) return DISCONNECTED
    if (!signed?.signature) return signed || { success: false, error: 'No signature' }

    const { publicKey, signature } = signed
    this.log(`Authenticating with wallet ${publicKey.slice(0, 8)}...`)
    const response = await this.askHub(RELAY_EVENTS.AUTH, { publicKey, signature, message })
    if (this.isStale(connection)) return DISCONNECTED
    if (!response.success) {
      // A stale cached session goes too
      await this.clearSession()
      this.log(`Authentication failed: ${response.error}`)
      return response
    }

    this.isAuthenticated = true
    this.sessionToken = response.sessionToken
    this.sessionExpiresAt = response.expiresAt
    await this.saveSession({ sessionToken: response.sessionToken, expiresAt: response.expiresAt })
    this.log('Authenticated successfully')
    return { success: true }
  }

  /** Register this server's manifest; the hub answers with the peers online. A refused session signs in again. */
  async register(connection = this.connection) {
    if (!this.getIdentity()) return this.log('Cannot register - no identity')
    if (!this.isAuthenticated) return this.log('Cannot register - not authenticated')

    const manifest = await this.getManifest()
    if (this.isStale(connection)) return
    // A server that answers relay:sealed says so, for the hub to know where it can deliver one
    const registration = this.sealedHandler ? { ...manifest, relayFeatures: [RELAY_FEATURES.SEALED] } : manifest
    const response = await this.askHub(RELAY_EVENTS.REGISTER, registration)
    if (this.isStale(connection)) return
    if (!response.success) {
      this.log(`Registration failed: ${response.error}`)
      if (!response.requiresAuth) return

      this.log('Session invalid, clearing cache and re-authenticating...')
      this.isAuthenticated = false
      this.sessionToken = null
      await this.clearSession()
      const authResult = await this.authenticate(connection)
      if (authResult.success) return this.register(connection)
      return
    }

    const peers = Array.isArray(response.peers) ? response.peers : []
    const features = Array.isArray(response.features) ? response.features.filter(f => typeof f === 'string').slice(0, 32) : []
    this.hubFeatures = new Set(features)
    this.log(`Registered as ${manifest.serverId}${features.length ? ` (hub features: ${features.join(', ')})` : ''}`)
    this.log(`${peers.length} peer(s) online`)
    this.connectedPeers.clear()
    for (const peer of peers) {
      this.connectedPeers.set(peer.serverId, peer.manifest)
      this.onPeerJoined(peer.serverId, peer.manifest, { listed: true })
    }
    this.onRegistered(manifest, peers)
  }

  /**
   * A message another peer sent through the hub, which names the sender. refuseSender and
   * refuseMessage may answer it instead; a chunked payload arrives as one JSON string.
   */
  handleIncomingMessage(envelope, ackCallback) {
    const { from, type, payload, chunked } = envelope || {}
    const ack = typeof ackCallback === 'function' ? ackCallback : () => {}

    this.log(`Received ${type} from ${from}${chunked ? ' (chunked)' : ''}`)

    const senderRefused = this.refuseSender(from, type)
    if (senderRefused) return ack(senderRefused)

    let parsedPayload = payload
    if (chunked && typeof payload === 'string') {
      const parsed = payload.length <= this.maxPayloadBytes ? parseJson(payload) : null
      if (!parsed) {
        this.logRefusal(`${type} from ${from} refused: chunked payload is too large or not JSON`)
        return ack({ success: false, error: 'Invalid chunked payload' })
      }
      parsedPayload = parsed.value
    }

    const refused = this.refuseMessage(from, type, parsedPayload)
    if (refused) return ack(refused)

    const handler = this.messageHandlers.get(type)
    if (!handler) {
      this.log(`No handler for message type: ${type}`)
      return ack({ received: true, unhandled: true })
    }

    Promise.resolve().then(() => handler(from, parsedPayload ?? {})).then(ack).catch(err => {
      this.logError(`Handler error for ${type}:`, err.message)
      ack({ success: false, error: err.message })
    })
  }

  /** Whether the hub carries relay:sealed: it listed the feature when this connection registered. */
  canSendSealed() {
    return Boolean(this.socket && this.isConnected && this.isAuthenticated && this.hubFeatures.has(RELAY_FEATURES.SEALED))
  }

  /**
   * Send `envelope`, sealed by the caller for the peer `to`, through the hub as relay:sealed. Resolves
   * { ok: true, answer } with the peer's acknowledgement, or { ok: false, code, error }; never rejects, never
   * waits past timeoutMs and leaves nothing waiting after it. Nothing reached the peer for:
   *   relay-down         not connected and signed in (or registered) to the hub
   *   relay-unsupported  the hub did not list the `sealed` feature (an older hub): nothing is emitted
   *   relay-rate-limited the hub is holding this server to its limit of sealed messages: send again later
   *   too-large          the envelope is over MAX_SEALED_BYTES as JSON
   *   invalid            no peer or no envelope
   *   peer-offline       the hub has no connected server registered as `to`
   *   peer-unsupported   the peer did not list `sealed` when it registered (an older server)
   * and it may have for:
   *   relay-unconfirmed  no answer in time, the connection ended while waiting, or the hub delivered it and the
   *                      peer did not acknowledge (target-timeout, or a refusal this client does not know)
   * The answer is the peer's word relayed by the hub; check it as the envelope was sealed (signed by the peer).
   */
  async sendSealed(to, envelope, { timeoutMs = SEALED_SEND_TIMEOUT_MS } = {}) {
    const fail = (code, error) => ({ ok: false, code, error })
    if (!this.socket || !this.isConnected || !this.isAuthenticated) return fail('relay-down', 'Not connected to the relay hub')
    if (!this.hubFeatures.has(RELAY_FEATURES.SEALED)) return fail('relay-unsupported', 'The relay hub cannot carry sealed messages')
    if (typeof to !== 'string' || !to || envelope === null || typeof envelope !== 'object') return fail('invalid', 'A sealed message needs a peer and an envelope')
    if (Buffer.byteLength(JSON.stringify(envelope)) > MAX_SEALED_BYTES) return fail('too-large', `A sealed message is at most ${MAX_SEALED_BYTES} bytes`)

    const answer = await this.askHub(RELAY_EVENTS.SEALED, sealedRequest(to, envelope, crypto.randomUUID()), { timeoutMs })
    if (answer?.success === true) return { ok: true, answer: answer.answer ?? null }
    const error = typeof answer?.error === 'string' ? answer.error.slice(0, 200) : 'The relay hub refused the message'
    if (answer === NO_ANSWER) return fail('relay-unconfirmed', 'The relay hub did not answer in time')
    if (answer === DISCONNECTED) return fail('relay-unconfirmed', 'The connection to the relay hub ended before it answered')
    return fail(SEALED_NOT_DELIVERED[answer?.code] || 'relay-unconfirmed', error)
  }

  /**
   * A relay:sealed message the hub delivered: { from, envelope, messageId }. refuseSender may answer it;
   * otherwise the handler set with onSealed answers (its result is the acknowledgement). `from` is the hub's
   * word: the handler must check that the envelope was sealed by that peer.
   */
  handleIncomingSealed(message, ackCallback) {
    const ack = typeof ackCallback === 'function' ? ackCallback : () => {}
    const { from, envelope } = message || {}
    if (typeof from !== 'string' || !from || envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) {
      this.logRefusal('sealed message refused: malformed')
      return ack({ success: false, error: 'Malformed sealed message' })
    }
    const refused = this.refuseSender(from, 'sealed')
    if (refused) return ack(refused)
    if (!this.sealedLimiter.allow(from)) {
      this.logRefusal(`sealed message refused: ${from} is over the rate limit`)
      return ack({ success: false, code: 'rate-limited', error: 'Too many sealed messages. Please slow down.' })
    }
    if (!this.sealedHandler) return ack({ success: false, error: 'This server does not take sealed messages' })
    Promise.resolve().then(() => this.sealedHandler(from, envelope)).then(ack).catch(err => {
      this.logError('Handler error for a sealed message:', err.message)
      ack({ success: false, error: err.message })
    })
  }

  /** Answer relay:sealed messages with handler(from, envelope) (its result, or what it resolves to). */
  onSealed(handler) {
    this.sealedHandler = typeof handler === 'function' ? handler : null
  }

  /** Answer relayed messages of `type` with handler(from, payload) (its result, or what it resolves to). */
  onMessage(type, handler) {
    this.messageHandlers.set(type, handler)
  }

  /** The peers online on the hub */
  getConnectedPeers() {
    return Array.from(this.connectedPeers.entries()).map(([serverId, manifest]) => ({ serverId, ...manifest, viaRelay: true }))
  }

  isPeerConnected(serverId) {
    return this.connectedPeers.has(serverId)
  }

  disconnect() {
    this.newConnection()
    if (this.socket) {
      this.socket.disconnect()
      this.socket = null
    }
    this.isConnected = false
    this.connectedPeers.clear()
    this.hubFeatures = new Set()
  }
}

/** A relay client with these options (see RelayClient); call connect() to start. */
const createRelayClient = (options) => new RelayClient(options)

module.exports = {
  RelayClient,
  createRelayClient,
  reconnectSettings,
  RECONNECT_DEFAULTS,
  RECONNECT_LIMITS,
  SESSION_MARGIN_MS
}
