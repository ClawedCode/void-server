/**
 * The `federation` plugin capability (ctx.services.federation): a plugin sends its own messages to this server's
 * federation peers and answers theirs, over the federation's sealed-message transport.
 *
 *   enabled()                                   -> whether the federation feature is on
 *   identity()                                  -> { serverId, displayName }, or null while federation is off
 *   peers()                                     -> [{ serverId, displayName, trustLevel, verified, publicKey, transport }]
 *                                                  (not blocked; empty while federation is off)
 *   send(serverId, kind, payload, { timeoutMs }) -> { ok, transport, reply? , code?, error? }   (never rejects for delivery)
 *   onMessage(kind, handler)                    -> handler(payload, { from, sentAt, transport }) answers a peer
 *   offMessage(kind)
 *
 * Every message is sealed by core (FederationService.sealMessage): encrypted to the peer's server key (nacl.box,
 * Ed25519 keys converted to X25519) and signed with this server's key, carrying the time it was made. It goes to
 * the peer's /api/federation/message route, or through the relay hub when the peer has no address and is on the
 * relay now. The receiving server opens it (secure-message.js: known peer, signature on record, not blocked,
 * fresh, once) before the registry here hands it to the plugin that registered its kind, so a handler's `from`
 * is the peer that signed it, never something the payload says.
 *
 * On the wire a plugin message is { type: 'plugin_message', plugin: '<short name>', kind, payload }: a plugin
 * only ever talks to the plugin of the same short name on the other server, and only through kinds it
 * registered. Payloads are plain JSON (at most 32 KiB, an object); a reply at most 8 KiB. A handler has 10 s.
 * The capability does not decide which peers a plugin may hear from: blocked and unknown peers never reach it,
 * and `from.trustLevel` / `from.verified` are there for the plugin's own policy.
 *
 * The peer's answer comes back sealed and signed for this server and bound to the message it answers
 * (secure-message.js sealReply/openReply): `ok: true` and every refusal code below from the peer's plugin are
 * what that peer's server said. An answer that is not sealed that way is `unconfirmed`, never delivered.
 *
 * In-tree plugins may message peers; a user-installed one only once the owner allows it (Plugins › Connections,
 * plugin-federation-settings.js). Until then federation looks off to it and messages for it are not accepted.
 *
 * Errors in `send` results and in a peer's refusal carry a `code`:
 *   federation-off, not-allowed, unknown-peer, blocked, no-key, unreachable, unknown-to-peer (the peer does not
 *   know this server), relay-unsupported (the relay hub cannot carry it), failed, unsupported, unconfirmed, not-accepted, rejected, too-large, invalid,
 *   handler-error, timeout, not-loaded (thrown: the plugin was unloaded)
 */
const { HttpError } = require('../../lib/http-error')
const { shortName } = require('../../lib/plugin-bus-manifest')
const { parseJson } = require('../../lib/http-client')
const { isRelayOnly } = require('../federation/peer-http')

const { PLUGIN_MESSAGE, RESPONSE_TYPE, LIMITS, setPluginMessageDispatch } = require('../federation/plugin-message-hook')
const { openReply } = require('../federation/secure-message')
const KIND = /^[a-z][a-z0-9-]{0,39}$/
const SHORT = /^[A-Za-z0-9_-]{1,80}$/
const TRUSTED = ['verified', 'trusted']
// Error codes have the shape of kinds
const CODE = KIND

const fail = (status, code, message) => Object.assign(new HttpError(status, message), { code })
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// A JSON copy of an object no larger than maxBytes, or null
const copyObject = (value, maxBytes) => {
  if (!isPlainObject(value)) return null
  const json = JSON.stringify(value)
  if (json === undefined || Buffer.byteLength(json) > maxBytes) return null
  return JSON.parse(json)
}

// A server's custom name as a plugin sees it, or null
const displayNameOf = (customName) => (typeof customName === 'string' && customName.trim() ? customName.trim().slice(0, 64) : null)

/** What a plugin learns about a peer: never its address, health or anything the owner wrote about it */
const peerView = (peer) => ({
  serverId: peer.serverId,
  displayName: displayNameOf(peer.customName),
  trustLevel: peer.trustLevel || 'unknown',
  verified: TRUSTED.includes(peer.trustLevel),
  publicKey: peer.publicKey || null,
  transport: isRelayOnly(peer.endpoint) ? 'relay' : 'direct'
})

const withTimeout = (promise, ms, onTimeout) => {
  let timer
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(onTimeout()), ms) })
  ]).finally(() => clearTimeout(timer))
}

// The peer's answer to the plugin message sealed under `requestNonce`, as the send() result. Only a reply the
// peer sealed and signed for that message counts (secure-message.js openReply); anything else is unconfirmed.
function readAnswer (service, serverId, requestNonce, data, transport) {
  const opened = openReply(service, serverId, requestNonce, data)
  if (!opened.ok) return { ok: false, transport, code: opened.code, error: opened.error }
  const response = opened.response
  if (response.success !== true) {
    const code = typeof response.code === 'string' && CODE.test(response.code) ? response.code : 'rejected'
    const error = typeof response.error === 'string' ? response.error.slice(0, 200) : 'The peer refused the message'
    return { ok: false, transport, code, error }
  }
  const reply = response.reply === undefined ? null : copyObject(response.reply, LIMITS.maxReplyBytes)
  return { ok: true, transport, reply }
}

// A relay failure (FederationService.relaySealed, the relay client's sendSealed codes) as a send() code. Only
// relay-unconfirmed may have reached the peer (the hub delivered it and the peer did not answer in time, or the
// hub never answered), so only that one is unconfirmed rather than a failure that invites sending again.
const RELAY_CODES = {
  'relay-down': 'unreachable',
  'relay-unsupported': 'relay-unsupported',
  'relay-rate-limited': 'rate-limited',
  'too-large': 'too-large',
  invalid: 'invalid',
  'peer-offline': 'unreachable',
  'peer-unsupported': 'unsupported',
  'relay-unconfirmed': 'unconfirmed'
}

// What a failed delivery tells the sender: the relay's code, or the receiving server's own error when it sent one
function readFailure (response, transport) {
  if (RELAY_CODES[response.code]) return { ok: false, transport, code: RELAY_CODES[response.code], error: response.error }
  let error = response.error || 'Delivery failed'
  const parsed = typeof response.text === 'string' && response.text ? parseJson(response.text) : null
  if (typeof parsed?.value?.error === 'string') error = parsed.value.error.slice(0, 200)
  const code = response.status === 404 && /unknown peer/i.test(error) ? 'unknown-to-peer' : response.status === 0 ? 'unreachable' : 'failed'
  return { ok: false, transport, code, error }
}

/**
 * The server's registry of plugin message handlers and the factory of each plugin's capability.
 * @param {object} deps
 * @param {() => object} deps.federation - The federation service (getPeer, getAllPeers, identity, sealMessage, deliverSealed, relaySealed)
 * @param {() => boolean} deps.isEnabled - Whether the federation feature is on
 * @param {({ plugin, inTree }) => boolean} [deps.isAllowed] - Whether the owner lets a plugin message peers
 *   (plugin-federation-settings.js); without it, in-tree plugins only
 * @param {(...args) => void} [deps.log]
 * @param {number} [deps.handlerTimeoutMs] - How long a handler may take (10 s; tests shorten it)
 */
function createFederationMessages ({ federation, isEnabled, isAllowed = ({ inTree }) => inTree, log = console.log, handlerTimeoutMs = LIMITS.handlerTimeoutMs } = {}) {
  // short name -> { pluginName, inTree, active, handlers: Map(kind -> handler) }
  const plugins = new Map()
  const allowed = (entry) => Boolean(isAllowed({ plugin: entry.pluginName, inTree: entry.inTree }))

  const forPlugin = (pluginName, { inTree = false } = {}) => {
    const short = shortName(pluginName)
    const entry = { pluginName, inTree: Boolean(inTree), active: true, handlers: new Map() }
    // Federation as this plugin sees it: on, and the owner lets it message peers
    const open = () => isEnabled() && allowed(entry)
    plugins.set(short, entry)
    const assertLoaded = () => {
      if (!entry.active) throw fail(403, 'not-loaded', `${pluginName} is no longer loaded`)
    }
    const checkKind = (kind) => {
      if (typeof kind !== 'string' || !KIND.test(kind)) throw fail(400, 'invalid', 'federation: kind must be 1-40 lower-case letters, digits or -, starting with a letter')
    }

    // Both read the federation service, which starts federation if it has not started yet: never while it is off
    const identity = () => {
      if (!open()) return null
      const { serverId, customName } = federation().identity
      return { serverId, displayName: displayNameOf(customName) }
    }

    const peers = () => (open() ? federation().getAllPeers().filter(p => p.trustLevel !== 'blocked' && p.serverId).map(peerView) : [])

    const send = async (serverId, kind, payload, { timeoutMs = LIMITS.defaultTimeoutMs } = {}) => {
      assertLoaded()
      checkKind(kind)
      if (typeof serverId !== 'string' || !SHORT.test(serverId)) throw fail(400, 'invalid', 'federation.send: serverId must be a peer\'s server ID')
      const body = copyObject(payload, LIMITS.maxPayloadBytes)
      if (!body) throw fail(400, 'too-large', `federation.send: payload must be a JSON object of at most ${LIMITS.maxPayloadBytes} bytes`)
      const timeout = Math.min(LIMITS.maxTimeoutMs, Math.max(LIMITS.minTimeoutMs, Number(timeoutMs) || LIMITS.defaultTimeoutMs))

      if (!isEnabled()) return { ok: false, transport: null, code: 'federation-off', error: 'Federation is off (Settings › Features)' }
      if (!allowed(entry)) return { ok: false, transport: null, code: 'not-allowed', error: `The owner has not let ${short} message federation peers (Plugins › Connections)` }
      const service = federation()
      const peer = service.getPeer(serverId)
      if (!peer) return { ok: false, transport: null, code: 'unknown-peer', error: 'Unknown peer' }
      if (peer.trustLevel === 'blocked') return { ok: false, transport: null, code: 'blocked', error: 'Peer is blocked' }

      const transport = isRelayOnly(peer.endpoint) ? 'relay' : 'direct'
      const sealed = service.sealMessage(serverId, { type: PLUGIN_MESSAGE, plugin: short, kind, payload: body })
      if (sealed.error) return { ok: false, transport, code: sealed.code || 'no-key', error: sealed.error }

      const response = transport === 'relay'
        ? await service.relaySealed(serverId, sealed.envelope, { timeout })
        : await service.deliverSealed(serverId, sealed.envelope, { timeout })
      const result = response.ok
        ? readAnswer(service, serverId, sealed.envelope.encrypted.nonce, response.data, transport)
        : readFailure(response, transport)
      log(`🌐 ${short}.${kind} to ${serverId} via ${transport}: ${result.ok ? 'accepted' : result.code}`)
      return result
    }

    const onMessage = (kind, handler) => {
      assertLoaded()
      checkKind(kind)
      if (typeof handler !== 'function') throw fail(400, 'invalid', 'federation.onMessage needs a handler function')
      if (!entry.handlers.has(kind) && entry.handlers.size >= LIMITS.maxKinds) throw fail(400, 'invalid', `federation.onMessage: at most ${LIMITS.maxKinds} kinds per plugin`)
      entry.handlers.set(kind, handler)
    }

    const offMessage = (kind) => entry.handlers.delete(kind)

    return { enabled: open, identity, peers, send, onMessage, offMessage, limits: LIMITS }
  }

  // Only the entry of the plugin's latest load counts; the old one stops sending and answering
  const unregisterPlugin = (pluginName) => {
    const short = shortName(pluginName)
    const entry = plugins.get(short)
    if (entry?.pluginName !== pluginName) return
    entry.active = false
    plugins.delete(short)
  }

  /**
   * Answer an opened plugin message from `peer` (secure-message.js checked who sent it). Resolves the
   * response object sent back to the peer; never rejects.
   */
  const dispatch = async (message, peer, { transport = 'direct' } = {}) => {
    const respond = (fields) => ({ type: RESPONSE_TYPE, ...fields })
    const { plugin, kind } = message || {}
    if (typeof plugin !== 'string' || !SHORT.test(plugin) || typeof kind !== 'string' || !KIND.test(kind)) {
      return respond({ success: false, code: 'invalid', error: 'Malformed plugin message' })
    }
    // A plugin the owner has not allowed takes nothing, and says no more about it than a missing handler would
    const entry = plugins.get(plugin)
    const handler = entry?.active && allowed(entry) ? entry.handlers.get(kind) : null
    if (!handler) {
      return respond({ success: false, code: 'not-accepted', error: `This server does not take ${plugin}.${kind} messages` })
    }
    const payload = copyObject(message.payload, LIMITS.maxPayloadBytes)
    if (!payload) return respond({ success: false, code: 'too-large', error: `The payload must be a JSON object of at most ${LIMITS.maxPayloadBytes} bytes` })

    const sentAt = Number.isSafeInteger(message.timestamp) ? new Date(message.timestamp).toISOString() : null
    const from = peerView(peer)
    const run = Promise.resolve().then(() => handler(payload, { from, sentAt, transport }))
    return withTimeout(run, handlerTimeoutMs, () => fail(504, 'timeout', `${plugin}.${kind} did not answer in time`))
      .then((reply) => {
        if (reply === undefined || reply === null) return respond({ success: true })
        const copy = copyObject(reply, LIMITS.maxReplyBytes)
        if (!copy) {
          log(`⚠️ ${plugin}.${kind}: reply is not a JSON object of at most ${LIMITS.maxReplyBytes} bytes (dropped)`)
          return respond({ success: true })
        }
        return respond({ success: true, reply: copy })
      })
      .catch((err) => {
        const status = Number(err?.status)
        const code = typeof err?.code === 'string' && CODE.test(err.code) ? err.code : null
        if (status >= 400 && status < 500) {
          return respond({ success: false, code: code || 'rejected', error: String(err.message || 'Refused').slice(0, 200) })
        }
        log(`❌ ${plugin}.${kind} from ${peer.serverId} failed: ${code || err?.name || 'error'}`)
        return respond({ success: false, code: code === 'timeout' ? 'timeout' : 'handler-error', error: `${plugin}.${kind} failed` })
      })
  }

  /** Every plugin with the capability, its kinds and whether it may message peers (Plugins › Connections) */
  const list = () => [...plugins.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([short, entry]) => ({ plugin: entry.pluginName, short, inTree: entry.inTree, allowed: allowed(entry), kinds: [...entry.handlers.keys()].sort() }))

  const clear = () => {
    for (const entry of plugins.values()) entry.active = false
    plugins.clear()
  }

  return { forPlugin, unregisterPlugin, dispatch, list, clear }
}

let shared = null
/**
 * The server's one registry, bound to the shared federation service and feature registry. Creating it makes it
 * the receiver of plugin messages that reach /api/federation/message or the relay.
 */
const getFederationMessages = () => {
  if (!shared) {
    shared = createFederationMessages({
      federation: () => require('../federation/federation-service').getFederationService(),
      isEnabled: () => require('../feature-registry').getFeatureRegistry().isEnabled('federation'),
      isAllowed: (plugin) => require('../plugin-federation-settings').isFederationAllowed(plugin)
    })
    setPluginMessageDispatch(shared.dispatch)
  }
  return shared
}

module.exports = { createFederationMessages, getFederationMessages, PLUGIN_MESSAGE, RESPONSE_TYPE, LIMITS }
