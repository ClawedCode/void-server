// Plugin statements for peers: the listings, reviews and retractions this server's own wallets signed (ADR 0023)
//
// GET  /api/federation/plugin-statements   canonical bytes of the statements signed by this server's wallets, newest first, at most 500 (peers: verified or trusted)

const express = require('express');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { getPluginDirectory } = require('../../services/plugin-manager/statements/plugin-directory');

const router = express.Router();

// Read by peers that pull plugin listings and reviews; read-only peer traffic, so no audit entry
router.get('/plugin-statements', requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted']), async (req, res) => {
  const statements = await getPluginDirectory().ownStatements();
  res.json({ success: true, statements });
});

module.exports = router;
