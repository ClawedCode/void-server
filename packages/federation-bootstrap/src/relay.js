// The relay hub's wire protocol, as far as a server connecting to it needs it: where to connect,
// the events, the sign-in message and how a peer known only through the hub is addressed.
// The hub is a socket.io server; this module has no socket.io dependency (see README, "Relay").
'use strict'

const DEFAULT_RELAY_URL = 'https://void-mud.onrender.com'
const RELAY_NAMESPACE = '/relay'

const RELAY_EVENTS = Object.freeze({
  // Sent to the hub (each with an acknowledgement callback)
  AUTH: 'relay:auth',
  REGISTER: 'relay:register',
  PUBLISH_MEMORIES: 'relay:publish-memories',
  PUBLISH_AUDIO: 'relay:publish-audio',
  // Both ways: a sealed envelope for one peer (see sealedRequest), carried only by a hub that lists the
  // `sealed` feature when it answers registration
  SEALED: 'relay:sealed',
  // Sent by the hub
  PEER_JOINED: 'relay:peer-joined',
  PEER_LEFT: 'relay:peer-left',
  MESSAGE: 'relay:message',
  MEMORIES_UPDATED: 'relay:memories-updated',
  AUDIO_UPDATED: 'relay:audio-updated'
})

// What a hub can do beyond the events above, as listed in `features` of its answer to relay:register. A hub
// that lists none is an older one: a client does not emit events it would leave unanswered. A server lists
// what it takes the same way, as `relayFeatures` beside its manifest in relay:register.
const RELAY_FEATURES = Object.freeze({ SEALED: 'sealed' })

// The largest sealed envelope, as JSON: a client sends none larger and a hub refuses one (too-large)
const MAX_SEALED_BYTES = 64 * 1024
// How long a hub waits for the peer to acknowledge a delivered envelope before answering target-timeout:
// above the 10 s a void-server plugin handler may take, below the sender's own wait
const SEALED_DELIVERY_TIMEOUT_MS = 12000
// How long a sender waits for the hub's answer by default
const SEALED_SEND_TIMEOUT_MS = 15000

// How a hub refuses relay:sealed: { success: false, code, error }. Only target-timeout comes after the
// envelope was handed to the peer, so only then (or with no answer, or a code not listed) may it have arrived.
const SEALED_REFUSALS = Object.freeze({
  NOT_REGISTERED: 'not-registered', // the sender has not registered on this connection
  RATE_LIMITED: 'rate-limited', // the sender is over the hub's limit of sealed messages
  TOO_LARGE: 'too-large', // the request is over MAX_SEALED_BYTES
  TARGET_OFFLINE: 'target-offline', // no server registered as `to` is connected
  TARGET_UNSUPPORTED: 'target-unsupported', // `to` did not list `sealed` in its relayFeatures
  TARGET_TIMEOUT: 'target-timeout' // delivered, and `to` did not acknowledge within SEALED_DELIVERY_TIMEOUT_MS
})

/**
 * relay:sealed as a server emits it to the hub: `envelope` is sealed for the peer `to` by the sender (encrypted
 * to the peer's key and signed with the sender's), so the hub can route it but neither read nor change it.
 * The hub delivers it to `to` as { from, envelope, messageId } (`from` being the sender as the hub knows it)
 * and acknowledges the sender with { success: true, answer } (the peer's acknowledgement) or
 * { success: false, code, error } (SEALED_REFUSALS).
 */
const sealedRequest = (to, envelope, messageId) => ({ to, envelope, messageId })

/** The socket.io URL of the hub's relay namespace: the hub URL with ws(s) for http(s). */
const relaySocketUrl = (relayUrl) => `${String(relayUrl).replace(/^http/, 'ws')}${RELAY_NAMESPACE}`

/**
 * The text a wallet signs to sign in to the hub (sent with `relay:auth` as { publicKey, signature,
 * message }). The hub checks the wallet's signature and its token balance.
 */
const relayAuthMessage = (serverId, timestamp = Date.now()) =>
  JSON.stringify({ action: 'federation:auth', timestamp, serverId })

/** The endpoint recorded for a peer known only through the hub: it has no address to send requests to. */
const relayOnlyEndpoint = (serverId) => `relay://${serverId}`

/** True for an endpoint of the form relay://<serverId>. */
const isRelayOnly = (endpoint) => /^relay:\/\//i.test(String(endpoint || '').trim())

module.exports = {
  DEFAULT_RELAY_URL,
  RELAY_NAMESPACE,
  RELAY_EVENTS,
  RELAY_FEATURES,
  MAX_SEALED_BYTES,
  SEALED_DELIVERY_TIMEOUT_MS,
  SEALED_SEND_TIMEOUT_MS,
  SEALED_REFUSALS,
  sealedRequest,
  relaySocketUrl,
  relayAuthMessage,
  relayOnlyEndpoint,
  isRelayOnly
}
