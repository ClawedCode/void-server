// Token gate: configuration, wallet access checks and wallet ownership challenges

const express = require('express');
const { getFederationService } = require('../../services/federation-service');
const { requireFederationRole } = require('../../middleware/federation-auth');
const tokenGate = require('../../services/token-gate-service');

const router = express.Router();

// GET /api/federation/token-gate/config - Get token gate configuration
router.get('/token-gate/config', (req, res) => {
  res.json({
    success: true,
    config: tokenGate.getConfig()
  });
});

// GET /api/federation/token-gate/check - Check wallet access level
router.get('/token-gate/check', async (req, res) => {
  const { wallet, feature } = req.query;

  if (!wallet) {
    return res.status(400).json({ success: false, error: 'wallet query param required' });
  }

  if (!tokenGate.isValidWallet(wallet)) {
    return res.status(400).json({ success: false, error: 'Invalid wallet address format' });
  }

  const balance = await tokenGate.getClawedBalance(wallet);
  const tier = tokenGate.getTierForBalance(balance);

  const result = {
    success: true,
    wallet,
    balance,
    tier,
    token: tokenGate.CLAWED_TOKEN
  };

  // If feature specified, check access
  if (feature) {
    const access = await tokenGate.checkAccess(wallet, feature);
    result.feature = feature;
    result.allowed = access.allowed;
    result.required = access.required;
    result.requiredTier = access.requiredTier;
    if (access.error) {
      result.error = access.error;
    }
  }

  res.json(result);
});

// POST /api/federation/token-gate/challenge - Issue a challenge a wallet signs to prove ownership (gated routes)
router.post('/token-gate/challenge', async (req, res) => {
  const { wallet } = req.body;

  if (!tokenGate.isValidWallet(wallet)) {
    return res.status(400).json({ success: false, error: 'Valid wallet address required' });
  }

  const federation = getFederationService();
  res.json({ success: true, ...await tokenGate.createWalletChallenge(wallet, federation.identity.serverId) });
});

// POST /api/federation/token-gate/clear-cache - Clear balance cache
router.post('/token-gate/clear-cache', requireFederationRole('admin'), (req, res) => {
  const { wallet } = req.body;

  tokenGate.clearCache(wallet);

  res.json({ success: true, cleared: wallet || 'all' });
});

module.exports = router;
