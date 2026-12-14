// Federation network defaults (mode, relay URL) and the bootstrap node list. The built-in node is
// the relay hub (RELAY_URL, or the default hub) and lives in code only; data/federation/bootstrap-nodes.json
// holds custom nodes and nothing else. Relay discovery and the DHT both read the list through
// getBootstrapNodes(). The list itself is @clawedcode/federation-bootstrap's (createBootstrapNodeList).
const { createBootstrapNodeList, DEFAULT_RELAY_URL } = require('@clawedcode/federation-bootstrap');
const { dataPath } = require('../../utils/data-dir');

const BOOTSTRAP_PATH = dataPath('federation', 'bootstrap-nodes.json');

const getRelayUrl = () => process.env.RELAY_URL || DEFAULT_RELAY_URL;

// 'relay' (default, NAT-friendly) or 'dht'. Reading it never creates the federation service.
const getFederationMode = () => process.env.FEDERATION_MODE || 'relay';

// The built-in node is a trusted network anchor that cannot be blocked or deleted; a hub on a private
// address is kept (requests to it still need FEDERATION_ALLOW_PRIVATE_ENDPOINTS or the allowlist).
const list = createBootstrapNodeList({ file: BOOTSTRAP_PATH, relayUrl: getRelayUrl, logger: console });

module.exports = {
  DEFAULT_RELAY_URL,
  getBuiltInBootstrapNodes: list.getBuiltInBootstrapNodes,
  BOOTSTRAP_PATH,
  getRelayUrl,
  getFederationMode,
  getBootstrapNodes: list.getBootstrapNodes,
  loadCustomBootstrapNodes: list.loadCustomBootstrapNodes,
  addBootstrapNode: list.addBootstrapNode
};
