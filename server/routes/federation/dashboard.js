// The Federation page's Overview: peers, network health, sync status and the relay wallet's token standing
//
// GET  /api/federation/dashboard  one read-only snapshot (owner only; see services/federation/federation-dashboard.js)

const express = require('express');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { getFederationDashboard } = require('../../services/federation/federation-dashboard');

const router = express.Router();

// Owner only: it names the relay wallet, its balance and which peers this server syncs with and when
router.get('/dashboard', requireFederationRole('admin'), async (req, res) => {
  const dashboard = await getFederationDashboard().snapshot();
  res.json({ success: true, ...dashboard });
});

module.exports = router;
