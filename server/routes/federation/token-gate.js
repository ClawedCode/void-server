// Token gate: configuration, wallet access checks and wallet ownership challenges

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const tokenGate = require('../../services/federation/token-gate-service');
const { balanceCheckRateLimiter } = require('./rate-limits');

const router = express.Router();

// GET /api/federation/token-gate/config - Get token gate configuration
router.get('/token-gate/config', (req, res) => {
  res.json({
    success: true,
    config: tokenGate.getConfig()
  });
});

// GET /api/federation/token-gate/check - Check wallet access level
// Anyone may ask, so it is rate-limited more tightly and never makes a balance the last known one
router.get('/token-gate/check', balanceCheckRateLimiter, async (req, res) => {
  const { wallet, feature } = req.query;

  if (!wallet) {
    return res.status(400).json({ success: false, error: 'wallet query param required' });
  }

  if (!tokenGate.isValidWallet(wallet)) {
    return res.status(400).json({ success: false, error: 'Invalid wallet address format' });
  }

  // 503 when the RPC cannot be read and no balance was read before; stale when the last one is answered
  const { balance, stale, at } = await tokenGate.readClawedBalance(wallet);
  const tier = tokenGate.getTierForBalance(balance);

  const result = {
    success: true,
    wallet,
    balance,
    tier,
    stale,
    checkedAt: at,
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

module.exports = router;
