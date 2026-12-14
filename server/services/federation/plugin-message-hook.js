// Where an opened plugin message goes: the plugin message registry (services/plugin-api/plugin-federation.js)
// sets the dispatcher when it is created, and the /message route and the relay hand plugin messages to it. A
// module of its own so that the federation service and the registry do not require each other.
const PLUGIN_MESSAGE = 'plugin_message';
const RESPONSE_TYPE = 'plugin_message_response';

let dispatcher = null;

const setPluginMessageDispatch = (fn) => { dispatcher = typeof fn === 'function' ? fn : null; };

/** The answer to an opened plugin message from `peer`; refused when no plugin takes plugin messages */
const dispatchPluginMessage = (message, peer, options = {}) => (dispatcher
  ? dispatcher(message, peer, options)
  : Promise.resolve({ type: RESPONSE_TYPE, success: false, code: 'not-accepted', error: 'This server does not take plugin messages' }));

module.exports = { PLUGIN_MESSAGE, RESPONSE_TYPE, setPluginMessageDispatch, dispatchPluginMessage };
