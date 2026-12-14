/**
 * DHT Service
 *
 * The Kademlia DHT of @clawedcode/federation-bootstrap (packages/federation-bootstrap/src/dht/dht.js:
 * routing table, bootstrap, lookups, signed announcements and the answers to other nodes), wired into
 * this server: identity and signatures from the federation service, requests through peer-http.js,
 * endpoints checked with the owner's settings, the routing table in data/federation/dht-state.json,
 * the refresh as a scheduler job, progress to the owner's sockets, and every node that announces
 * itself recorded in the peer list.
 */

const fs = require('fs');
const path = require('path');
const { Dht, generateNodeId, K, ALPHA, MAX_LOOKUP_ROUNDS, REFRESH_INTERVAL } = require('@clawedcode/federation-bootstrap');
const { broadcast } = require('../../utils/broadcast');
const { DATA_DIR } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { getScheduler } = require('../scheduler');
const bootstrapConfig = require('./bootstrap-nodes');
const { peerRequest } = require('./peer-http');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');

const DHT_DIR = path.join(DATA_DIR, 'federation');
const DHT_STATE_PATH = path.join(DHT_DIR, 'dht-state.json');
const REFRESH_JOB = 'dht-refresh';

class DHTService extends Dht {
  constructor() {
    super();
    this.federationService = null;
    this.refreshJob = null;
    // Set when switching federation off cancelled the pending initial bootstrap (see setActive)
    this.bootstrapCancelled = false;
  }

  /**
   * Initialize the DHT service. Only the first call does anything: the federation service starts
   * it in DHT mode and the DHT routes on first use, whichever comes first.
   */
  initialize(federationService) {
    if (this.nodeId) return this;
    this.federationService = federationService;
    return super.initialize();
  }

  // --- hooks of the package's Dht --------------------------------------------------------------------

  getIdentity() { return this.federationService.identity; }

  getCapabilities() { return this.federationService.capabilities; }

  /** PUBLIC_URL, else this machine (which other servers refuse: set PUBLIC_URL in DHT mode) */
  getLocalEndpoint() {
    const port = process.env.PORT || 4401;
    return process.env.PUBLIC_URL || `http://localhost:${port}`;
  }

  sign(payload) { return this.federationService.sign(payload); }

  verify(payload, signature, publicKey) { return this.federationService.verify(payload, signature, publicKey); }

  checkEndpoint(endpoint) { return validateFederationEndpoint(endpoint); }

  request(endpoint, requestPath, options) { return peerRequest(endpoint, requestPath, options); }

  readState() {
    return fs.existsSync(DHT_STATE_PATH) ? JSON.parse(fs.readFileSync(DHT_STATE_PATH, 'utf8')) : null;
  }

  writeState(data) { writeJsonAtomicSync(DHT_STATE_PATH, data); }

  /** Built-in plus custom nodes, from the shared bootstrap-nodes module */
  readBootstrapNodes() { return bootstrapConfig.getBootstrapNodes(); }

  notify(event, data) { broadcast(`federation:${event}`, data); }

  log(message) { console.log(message); }

  logError(error) { console.error(error); }

  /** Also add the bootstrap node to the federation peers (trust and protection from this server's configuration) */
  onBootstrapPeer(info, bootstrapNode) {
    this.federationService.addBootstrapPeer(info, bootstrapNode);
  }

  /**
   * Also add the node to the federation peers. A signed announcement is the peer's own word for its
   * endpoint: a known peer moves to it when the signing key is the one on record for that peer.
   */
  onAnnouncedPeer(info, endpoint, { signed }) {
    this.federationService.addPeer(info, endpoint, { signedEndpoint: signed });
  }

  /** The initial bootstrap after a short delay, then the periodic refresh as a scheduler job */
  startRefreshLoop() {
    this.scheduleBootstrap();

    this.refreshJob = getScheduler().register({
      id: REFRESH_JOB,
      name: 'DHT routing table refresh',
      owner: 'core',
      feature: 'federation',
      schedule: { type: 'interval', everyMs: REFRESH_INTERVAL },
      run: () => this.refresh()
    }).id;
  }

  /** Stop the refresh loop and any pending initial bootstrap */
  stopRefreshLoop() {
    super.stopRefreshLoop();
    this.bootstrapCancelled = false;
    if (this.refreshJob) {
      getScheduler().unregister(this.refreshJob);
      this.refreshJob = null;
    }
  }

  // --- this server only --------------------------------------------------------------------------------

  /**
   * Federation switched off or on in Settings › Features. Off cancels a pending initial bootstrap
   * (the scheduler suspends the refresh job itself); on schedules it again if off cancelled it.
   */
  setActive(active) {
    if (!active) {
      this.bootstrapCancelled = this.bootstrapCancelled || Boolean(this.bootstrapTimer);
      clearTimeout(this.bootstrapTimer);
      this.bootstrapTimer = null;
    } else if (this.bootstrapCancelled) {
      this.bootstrapCancelled = false;
      this.scheduleBootstrap();
    }
  }

  /**
   * Connect to a peer by node ID: look the node up and add it as a peer
   */
  async connectByNodeId(nodeId) {
    const lookup = await this.lookupNode(nodeId, true);

    if (!lookup.found) {
      return {
        success: false,
        error: lookup.error || 'Node not found',
        closestNodes: lookup.closestNodes
      };
    }

    const node = lookup.node;

    // Verify the node is reachable
    const pingResult = await this.pingNode(node.endpoint).catch(err => ({
      error: err.message
    }));

    if (pingResult.error) {
      return {
        success: false,
        error: `Node found but unreachable: ${pingResult.error}`,
        node
      };
    }

    // Add to federation peers. The node's endpoint is the DHT's word, not the owner's: it gives a
    // new peer its address and leaves a peer this server already knows where it is. The key is the
    // one the node ID was derived from.
    const peer = this.federationService.addPeer({
      serverId: pingResult.serverId || node.serverId,
      publicKey: node.publicKey || pingResult.publicKey,
      capabilities: pingResult.capabilities || []
    }, node.endpoint);

    if (!peer) {
      return { success: false, error: 'Node found but its endpoint or server ID cannot be recorded', node };
    }

    // The node answered: keep its routing table entry fresh (an entry found by a lookup is added)
    (this.routingTable.getNode(node.nodeId) || this.learnNode(node))?.touch();
    this.saveState();

    return {
      success: true,
      source: lookup.source,
      peer: {
        serverId: peer.serverId,
        nodeId: node.nodeId,
        endpoint: peer.endpoint,
        capabilities: pingResult.capabilities || []
      }
    };
  }
}

// Singleton instance
let instance = null;

function getDHTService() {
  if (!instance) {
    instance = new DHTService();
  }
  return instance;
}

// Shutdown hook: stops the refresh loop without creating the service.
const stop = () => instance?.stopRefreshLoop();

// Feature toggle hook: like stop, never creates the service.
const setActive = (active) => instance?.setActive(active);

module.exports = {
  DHTService,
  getDHTService,
  stop,
  setActive,
  generateNodeId,
  K,
  ALPHA,
  MAX_LOOKUP_ROUNDS
};
