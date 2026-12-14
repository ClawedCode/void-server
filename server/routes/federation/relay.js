// Relay connection status, reconnect and auth wallet, and the overall federation status

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const { getPeerService } = require('../../services/federation/peer-service');
const { requireFederationRole, isFederationAdmin } = require('../../middleware/federation-auth');
const tokenGate = require('../../services/federation/token-gate-service');
const { relayClientOr400 } = require('./shared');

const router = express.Router();

// The $CLAWED balance and tier of the relay's auth wallet, or null without one. A balance the RPC could
// not give is the last one read (stale); with none, the balance and tier are unknown (unavailable), never 0.
async function discipleInfo(authWallet) {
  if (!authWallet?.publicKey) return null;
  // This server's own relay wallet: its balance may stand in for a failed read later
  const read = await tokenGate.readClawedBalance(authWallet.publicKey, { remember: true }).catch(() => null);
  if (!read) return { balance: null, tier: null, isDisciple: false, unavailable: true };
  const tier = tokenGate.getTierForBalance(read.balance);
  return {
    balance: read.balance,
    tier,
    isDisciple: ['DISCIPLE', 'ACOLYTE', 'ASCENDED', 'ARCHITECT'].includes(tier),
    stale: read.stale,
    checkedAt: read.at
  };
}

// The relay status as `req`'s caller may see it. The wallets this server holds (addresses and labels) and
// the one it signs in to the relay with are the owner's: any other caller gets the connection state and
// the connected peers only.
function relayStatusFor(req) {
  const { authWallet, availableWallets, ...connection } = getFederationService().getRelayStatus();
  return isFederationAdmin(req) ? { ...connection, authWallet, availableWallets } : connection;
}

// GET /api/federation/relay/status - Get relay connection status (wallets, balance and tier for admin callers only)
router.get('/relay/status', async (req, res) => {
  const relayStatus = relayStatusFor(req);

  res.json({
    success: true,
    ...relayStatus,
    // No balance lookup for a caller who is not shown the wallet
    ...(isFederationAdmin(req) ? { discipleInfo: await discipleInfo(relayStatus.authWallet) } : {})
  });
});

// POST /api/federation/relay/reconnect - Force re-authentication with relay
router.post('/relay/reconnect', requireFederationRole('admin'), (req, res) => {
  const relayClient = relayClientOr400(res);
  if (!relayClient) return;

  // Disconnect and reconnect (connect is async, status updates via WebSocket)
  relayClient.disconnect();
  relayClient.connect();

  res.json({
    success: true,
    message: 'Reconnecting to relay...',
    status: relayClient.getStatus()
  });
});

// PUT /api/federation/relay/auth-wallet - Set the wallet for federation auth
router.put('/relay/auth-wallet', requireFederationRole('admin'), async (req, res) => {
  const { publicKey } = req.body;

  if (!publicKey) {
    return res.status(400).json({ success: false, error: 'publicKey required' });
  }

  const relayClient = relayClientOr400(res);
  if (!relayClient) return;

  // Update the auth wallet setting, and drop the persisted session so the next connect signs in with it
  relayClient.setAuthWallet(publicKey);
  relayClient.clearPersistedSession();

  // Disconnect from relay - user must reconnect with new wallet
  relayClient.disconnect();
  console.log('🌐 Relay: Disconnected - wallet changed');

  // Get updated status with tier info
  const status = relayClient.getStatus();

  res.json({
    success: true,
    message: 'Wallet changed. Click Connect to authenticate with new wallet.',
    status: { ...status, discipleInfo: await discipleInfo(status.authWallet) }
  });
});

// GET /api/federation/status - Get federation status
router.get('/status', async (req, res) => {

  const federation = getFederationService();
  const peers = federation.getAllPeers();

  const trustedCount = peers.filter(p => p.trustLevel === 'trusted').length;
  const verifiedCount = peers.filter(p => p.trustLevel === 'verified').length;
  const healthyCount = peers.filter(p => p.healthScore > 0.5).length;

  // Get DHT status if initialized (legacy mode)
  let dhtStatus = null;
  if (federation.dht) {
    dhtStatus = federation.dht.getStatus();
  }

  // Get relay status if initialized (default mode)
  const relayStatus = relayStatusFor(req);

  // Get Neo4j peer stats if available
  let neo4jPeerStats = null;
  const peerService = getPeerService();
  if (peerService.federationService) {
    neo4jPeerStats = await peerService.getStats().catch(() => null);
  }

  res.json({
    success: true,
    status: {
      serverId: federation.identity.serverId,
      publicKey: federation.identity.publicKey,
      capabilities: federation.capabilities,
      peers: {
        memory: {
          total: peers.length,
          trusted: trustedCount,
          verified: verifiedCount,
          healthy: healthyCount
        },
        neo4j: neo4jPeerStats
      },
      dht: dhtStatus,
      relay: relayStatus,
      uptime: process.uptime()
    }
  });
});

module.exports = router;
