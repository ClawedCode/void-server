// Helpers used by more than one federation route file

const { getFederationService } = require('../../services/federation/federation-service');
const { getPeerService } = require('../../services/federation/peer-service');
const { parseLimit } = require('../../lib/pagination');

// ?limit= on federation lists: a limit above 1000 means 1000
const listLimit = (raw, fallback) => parseLimit(raw, { fallback, max: 1000, clamp: true });

/**
 * The peer service, started (health checks, Neo4j copy) if the server has not started it yet
 */
function ensurePeerServiceInitialized() {
  const peerService = getPeerService();
  peerService.start(getFederationService());
  return peerService;
}

// The peer service once its Neo4j copy has caught up with the peer store (for routes that read the graph)
async function reconciledPeerService() {
  const peerService = ensurePeerServiceInitialized();
  await peerService.flush(getFederationService());
  return peerService;
}

// The relay client (DHT mode has none); otherwise answers 400 and returns null
function relayClientOr400(res) {
  const { relayClient } = getFederationService();
  if (!relayClient) res.status(400).json({ success: false, error: 'Relay client not initialized' });
  return relayClient || null;
}

// The relay client once it is connected and authenticated; otherwise answers 400 and returns null
function connectedRelayClient(res) {
  const relayClient = relayClientOr400(res);
  if (!relayClient) return null;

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

// Send what a @clawedcode/federation-bootstrap protocol handler answered ({ status, body })
const sendAnswer = (res, { status, body }) => res.status(status).json(body);

module.exports = { listLimit, ensurePeerServiceInitialized, reconciledPeerService, relayClientOr400, connectedRelayClient, sendAnswer };
