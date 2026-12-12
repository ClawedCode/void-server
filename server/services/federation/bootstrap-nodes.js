// Federation network defaults (mode, relay URL) and the bootstrap node list. The built-in relay/bootstrap node lives
// here only; data/federation/bootstrap-nodes.json holds custom nodes and nothing else. Relay
// discovery and the DHT both read the list through getBootstrapNodes().
const fs = require('fs');
const { dataPath } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');

const DEFAULT_RELAY_URL = 'https://void-mud.onrender.com';
const BOOTSTRAP_PATH = dataPath('federation', 'bootstrap-nodes.json');

// The built-in node is a trusted network anchor: it cannot be blocked or deleted.
const DEFAULT_BOOTSTRAP_NODES = Object.freeze([
  Object.freeze({ endpoint: DEFAULT_RELAY_URL, name: 'ClawedCode Primary', trusted: true, protected: true })
]);

const getRelayUrl = () => process.env.RELAY_URL || DEFAULT_RELAY_URL;

// 'relay' (default, NAT-friendly) or 'dht'. Reading it never creates the federation service.
const getFederationMode = () => process.env.FEDERATION_MODE || 'relay';

const endpointKey = (endpoint) => String(endpoint || '').trim().replace(/\/+$/, '').toLowerCase();
const DEFAULT_KEYS = new Set(DEFAULT_BOOTSTRAP_NODES.map(n => endpointKey(n.endpoint)));

// Drops entries without an endpoint, copies of a built-in node and repeats (first one wins).
function dedupeCustom(nodes) {
  const seen = new Set(DEFAULT_KEYS);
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
 * Custom bootstrap nodes from disk. Older versions persisted the built-in node (and a fresh copy
 * of it on every add); those copies are removed and the file rewritten once.
 */
function loadCustomBootstrapNodes() {
  const stored = readFile();
  const custom = dedupeCustom(stored);
  if (custom.length !== stored.length) {
    writeJsonAtomicSync(BOOTSTRAP_PATH, custom);
    console.log(`🌐 Removed ${stored.length - custom.length} duplicate bootstrap node(s) from bootstrap-nodes.json`);
  }
  return custom;
}

/** Built-in nodes followed by custom ones, each endpoint once. */
const getBootstrapNodes = () => [...DEFAULT_BOOTSTRAP_NODES, ...loadCustomBootstrapNodes()];

/**
 * Persist a custom bootstrap node. Returns false when the endpoint is already known (built-in or
 * custom), true when it was added.
 */
function addBootstrapNode(endpoint, name = null) {
  const custom = loadCustomBootstrapNodes();
  const key = endpointKey(endpoint);
  if (!key || DEFAULT_KEYS.has(key) || custom.some(n => endpointKey(n.endpoint) === key)) return false;
  writeJsonAtomicSync(BOOTSTRAP_PATH, [...custom, { endpoint, name }]);
  return true;
}

module.exports = {
  DEFAULT_RELAY_URL,
  DEFAULT_BOOTSTRAP_NODES,
  BOOTSTRAP_PATH,
  getRelayUrl,
  getFederationMode,
  getBootstrapNodes,
  loadCustomBootstrapNodes,
  addBootstrapNode
};
