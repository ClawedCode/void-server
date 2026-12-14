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
  // Sent by the hub
  PEER_JOINED: 'relay:peer-joined',
  PEER_LEFT: 'relay:peer-left',
  MESSAGE: 'relay:message',
  MEMORIES_UPDATED: 'relay:memories-updated',
  AUDIO_UPDATED: 'relay:audio-updated'
})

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
  relaySocketUrl,
  relayAuthMessage,
  relayOnlyEndpoint,
  isRelayOnly
}
