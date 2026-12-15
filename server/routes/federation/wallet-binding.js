// This server's wallet binding for peers: the wallets that sign what it serves, bound to its server key in both
// directions (ADR 0023, server/services/federation/wallet-binding.js)
//
// GET  /api/federation/wallet-binding   { binding } (null when no wallet has signed anything served) (peers: verified or trusted)

const express = require('express');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { getPluginDirectory } = require('../../services/plugin-manager/statements/plugin-directory');

const router = express.Router();

// Read by peers before they pull plugin statements; read-only peer traffic, so no audit entry
router.get('/wallet-binding', requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted']), async (req, res) => {
  res.json({ success: true, binding: await getPluginDirectory().ownBinding() });
});

module.exports = router;
