// Helpers used by more than one federation route file

const { getFederationService } = require('../../services/federation/federation-service');
const { getPeerService } = require('../../services/federation/peer-service');
const { parseLimit } = require('../../lib/pagination');

// ?limit= on federation lists: a limit above 1000 means 1000
const listLimit = (raw, fallback) => parseLimit(raw, { fallback, max: 1000, clamp: true });

/**
 * Ensure peer service is initialized
 */
function ensurePeerServiceInitialized() {
  const federation = getFederationService();
  const peerService = getPeerService();

  if (!peerService.federationService) {
    peerService.initialize(federation);
  }

  return peerService;
}

// The peer service once its Neo4j copy has caught up with the peer store (for routes that read the graph)
async function reconciledPeerService() {
  const peerService = ensurePeerServiceInitialized();
  await peerService.flush(getFederationService());
  return peerService;
}

// The relay client once it is connected and authenticated; otherwise answers 400 and returns null
function connectedRelayClient(res) {
  const relayClient = getFederationService().relayClient;

  if (!relayClient) {
    res.status(400).json({ success: false, error: 'Relay client not initialized' });
    return null;
  }

  if (!relayClient.isConnected || !relayClient.isAuthenticated) {
    res.status(400).json({
      success: false,
      error: 'Not connected to relay. Connect and authenticate first.',
      connected: relayClient.isConnected,
      authenticated: relayClient.isAuthenticated
    });
    return null;
  }

  return relayClient;
}

module.exports = { listLimit, ensurePeerServiceInitialized, reconciledPeerService, connectedRelayClient };
