// Plugin messages between federation peers (the `federation` plugin capability): their wire types, limits and
// where an opened one goes. The plugin message registry (services/plugin-api/plugin-federation.js) sets the
// dispatcher when it is created, and the /message route and the relay hand plugin messages to it. A module of
// its own so that the federation service, secure-message.js and the registry do not require each other.
const PLUGIN_MESSAGE = 'plugin_message';
const RESPONSE_TYPE = 'plugin_message_response';
// Both are sealed with base64 (not base58) nonce and ciphertext; every other secure message keeps base58
const PLUGIN_TYPES = new Set([PLUGIN_MESSAGE, RESPONSE_TYPE]);

const LIMITS = Object.freeze({
  maxPayloadBytes: 32 * 1024,
  maxReplyBytes: 8 * 1024,
  maxKinds: 10,
  handlerTimeoutMs: 10_000,
  defaultTimeoutMs: 15_000,
  minTimeoutMs: 1000,
  maxTimeoutMs: 60_000
});

// What a sealed plugin message adds around its payload: the type, plugin, kind, sender, time and request
// fields as JSON, and the 16-byte box tag. The base64 ciphertext of a payload at the limit fits under this cap.
const SEALED_OVERHEAD_BYTES = 2048;
const MAX_SEALED_BASE64 = 4 * Math.ceil((LIMITS.maxPayloadBytes + SEALED_OVERHEAD_BYTES) / 3);

let dispatcher = null;

const setPluginMessageDispatch = (fn) => { dispatcher = typeof fn === 'function' ? fn : null; };

/** The answer to an opened plugin message from `peer`; refused when no plugin takes plugin messages */
const dispatchPluginMessage = (message, peer, options = {}) => (dispatcher
  ? dispatcher(message, peer, options)
  : Promise.resolve({ type: RESPONSE_TYPE, success: false, code: 'not-accepted', error: 'This server does not take plugin messages' }));

module.exports = { PLUGIN_MESSAGE, RESPONSE_TYPE, PLUGIN_TYPES, LIMITS, MAX_SEALED_BASE64, setPluginMessageDispatch, dispatchPluginMessage };
