// The bootstrap node list: the built-in node (the relay hub, at its origin) followed by custom nodes
// kept in a JSON file (bootstrap-nodes.json), each endpoint once. Only custom nodes are written to the
// file; the built-in node lives in code.
'use strict'

const fs = require('fs')
const { DEFAULT_RELAY_URL } = require('./relay')
const { validateEndpoint } = require('./endpoints')
const { writeJsonFile } = require('./json-file')

const endpointKey = (endpoint) => String(endpoint || '').trim().replace(/\/+$/, '').toLowerCase()

// Older void-server releases persisted the default hub in the file; such copies are dropped from it.
const LEGACY_KEY = endpointKey(DEFAULT_RELAY_URL)

// Drops entries without an endpoint, those whose key is in `skip`, and repeats (first one wins).
function dedupe(nodes, skip) {
  const seen = new Set(skip)
  return nodes.filter(node => {
    const key = endpointKey(node?.endpoint)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * @param {object} options
 * @param {string} [options.file] - JSON file of custom nodes; without one there are no custom nodes
 * @param {() => (string|null)} [options.relayUrl] - The relay hub, read on every call; null for no built-in node
 * @param {{log?: Function, error?: Function}} [options.logger]
 */
function createBootstrapNodeList({ file, relayUrl = () => DEFAULT_RELAY_URL, logger = {} } = {}) {
  // Looked up on every call, so a logger replaced later (a test's mock of console.log) is the one used
  const log = (message) => logger.log?.(message)
  const logError = (message) => logger.error?.(message)

  /**
   * The built-in node: the relay hub at its origin. The operator chose it, so a hub on a private
   * address is kept (requests to it still go through the endpoint check). A relay URL that is not an
   * http(s) URL gives no built-in node.
   */
  function getBuiltInBootstrapNodes() {
    const url = relayUrl()
    const relay = url ? validateEndpoint(url, { allowPrivate: true }) : { ok: false }
    if (!relay.ok) return []
    const name = endpointKey(relay.origin) === LEGACY_KEY ? 'ClawedCode Primary' : 'Relay hub'
    return [{ endpoint: relay.origin, name, trusted: true, protected: true }]
  }

  function readFile() {
    if (!file || !fs.existsSync(file)) return []
    const text = fs.readFileSync(file, 'utf8')
    const parsed = (() => {
      try { return JSON.parse(text) } catch (err) {
        logError(`🌐 Ignoring unreadable bootstrap-nodes.json: ${err.message}`)
        return null
      }
    })()
    return Array.isArray(parsed) ? parsed : []
  }

  /**
   * Custom bootstrap nodes from disk. Persisted copies of the default hub and repeats are removed and
   * the file rewritten once.
   */
  function loadCustomBootstrapNodes() {
    const stored = readFile()
    const custom = dedupe(stored, [LEGACY_KEY])
    if (custom.length !== stored.length) {
      writeJsonFile(file, custom)
      log(`🌐 Removed ${stored.length - custom.length} duplicate bootstrap node(s) from bootstrap-nodes.json`)
    }
    return custom
  }

  /**
   * The built-in node followed by custom ones, each endpoint once. A custom node at the relay hub's
   * address is left out while the relay URL points there, and kept on disk for when it no longer does.
   */
  function getBootstrapNodes() {
    const builtIn = getBuiltInBootstrapNodes()
    return [...builtIn, ...dedupe(loadCustomBootstrapNodes(), builtIn.map(n => endpointKey(n.endpoint)))]
  }

  /**
   * Persist a custom bootstrap node. False when the endpoint is already known (built-in or custom) or
   * is the default hub, true when it was added.
   */
  function addBootstrapNode(endpoint, name = null) {
    const key = endpointKey(endpoint)
    if (!file || !key || key === LEGACY_KEY || getBootstrapNodes().some(n => endpointKey(n.endpoint) === key)) return false
    writeJsonFile(file, [...loadCustomBootstrapNodes(), { endpoint, name }])
    return true
  }

  return { getBuiltInBootstrapNodes, loadCustomBootstrapNodes, getBootstrapNodes, addBootstrapNode }
}

module.exports = { createBootstrapNodeList, endpointKey }
