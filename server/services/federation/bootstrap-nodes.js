// Federation network defaults (mode, relay URL) and the bootstrap node list. The built-in node is
// the relay hub (RELAY_URL, or the default hub) and lives here only; data/federation/bootstrap-nodes.json
// holds custom nodes and nothing else. Relay discovery and the DHT both read the list through
// getBootstrapNodes().
const fs = require('fs');
const { dataPath } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');

const DEFAULT_RELAY_URL = 'https://void-mud.onrender.com';
const BOOTSTRAP_PATH = dataPath('federation', 'bootstrap-nodes.json');

const getRelayUrl = () => process.env.RELAY_URL || DEFAULT_RELAY_URL;

// 'relay' (default, NAT-friendly) or 'dht'. Reading it never creates the federation service.
const getFederationMode = () => process.env.FEDERATION_MODE || 'relay';

const endpointKey = (endpoint) => String(endpoint || '').trim().replace(/\/+$/, '').toLowerCase();

/**
 * The built-in node: the relay hub this server is configured with, at its origin. It is a trusted
 * network anchor that cannot be blocked or deleted, and the owner chose it, so a hub on a private
 * address is kept (requests to it still need FEDERATION_ALLOW_PRIVATE_ENDPOINTS or the allowlist).
 * A RELAY_URL that is not an http(s) URL gives no built-in node.
 */
function getBuiltInBootstrapNodes() {
  const relay = validateFederationEndpoint(getRelayUrl(), { allowPrivate: true });
  if (!relay.ok) return [];
  const name = endpointKey(relay.origin) === endpointKey(DEFAULT_RELAY_URL) ? 'ClawedCode Primary' : 'Relay hub';
  return [{ endpoint: relay.origin, name, trusted: true, protected: true }];
}

// Older versions persisted the default hub in the file; such copies are dropped from it for good.
const LEGACY_KEY = endpointKey(DEFAULT_RELAY_URL);

// Drops entries without an endpoint, those whose key is in `skip`, and repeats (first one wins).
function dedupe(nodes, skip) {
  const seen = new Set(skip);
  return nodes.filter(node => {
    const key = endpointKey(node?.endpoint);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function readFile() {
  if (!fs.existsSync(BOOTSTRAP_PATH)) return [];
  const text = fs.readFileSync(BOOTSTRAP_PATH, 'utf8');
  const parsed = (() => {
    try { return JSON.parse(text); } catch (err) {
      console.error(`🌐 Ignoring unreadable bootstrap-nodes.json: ${err.message}`);
      return null;
    }
  })();
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Custom bootstrap nodes from disk. Older versions persisted the default hub (and a fresh copy of
 * it on every add); those copies and repeats are removed and the file rewritten once.
 */
function loadCustomBootstrapNodes() {
  const stored = readFile();
  const custom = dedupe(stored, [LEGACY_KEY]);
  if (custom.length !== stored.length) {
    writeJsonAtomicSync(BOOTSTRAP_PATH, custom);
    console.log(`🌐 Removed ${stored.length - custom.length} duplicate bootstrap node(s) from bootstrap-nodes.json`);
  }
  return custom;
}

/**
 * The built-in node followed by custom ones, each endpoint once. A custom node at the relay hub's
 * address is left out while RELAY_URL points there, and kept on disk for when it no longer does.
 */
function getBootstrapNodes() {
  const builtIn = getBuiltInBootstrapNodes();
  return [...builtIn, ...dedupe(loadCustomBootstrapNodes(), builtIn.map(n => endpointKey(n.endpoint)))];
}

/**
 * Persist a custom bootstrap node. Returns false when the endpoint is already known (built-in or
 * custom) or is the default hub (copies of it are dropped from the file, see above), true when it
 * was added.
 */
function addBootstrapNode(endpoint, name = null) {
  const key = endpointKey(endpoint);
  if (!key || key === LEGACY_KEY || getBootstrapNodes().some(n => endpointKey(n.endpoint) === key)) return false;
  const custom = loadCustomBootstrapNodes();
  writeJsonAtomicSync(BOOTSTRAP_PATH, [...custom, { endpoint, name }]);
  return true;
}

module.exports = {
  DEFAULT_RELAY_URL,
  getBuiltInBootstrapNodes,
  BOOTSTRAP_PATH,
  getRelayUrl,
  getFederationMode,
  getBootstrapNodes,
  loadCustomBootstrapNodes,
  addBootstrapNode
};
