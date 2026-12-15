/**
 * Federation API Routes, mounted at /api/federation
 *
 * Provides REST endpoints for server-to-server federation:
 * - Server manifest/discovery
 * - Peer management
 * - Challenge-response verification
 * - Secure messaging
 *
 * Every route passes the rate limiter and the federation auth gate first; each file below then guards
 * its own routes (admin role, peer trust, token gate). The files are mounted in this order.
 */

const express = require('express');
const { requireFederationAuth } = require('../../middleware/federation-auth');
const { federationRateLimiter } = require('./rate-limits');
const verifyRoutes = require('./verify');

const router = express.Router();

// Body size limits (FEDERATION_MAX_BODY_SIZE, FEDERATION_MAX_MEMORY_IMPORT_SIZE) are enforced by the
// app-wide JSON parser, which reads the body before this router runs: middleware/body-parser.js

const FEDERATION_PUBLIC_PATHS = new Set(['/manifest', '/identity', '/ping']);

// Apply rate limiting and auth middleware to all routes
router.use(federationRateLimiter);
router.use(requireFederationAuth({ allowPaths: FEDERATION_PUBLIC_PATHS }));

router.use(require('./identity'));
router.use(verifyRoutes);
router.use(require('./dht'));
router.use(require('./peers'));
router.use(require('./token-gate'));
router.use(require('./marketplace'));
router.use(require('./memory-ipfs'));
router.use(require('./records'));
router.use(require('./canons'));
router.use(require('./plugin-statements'));
router.use(require('./wallet-binding'));
router.use(require('./memory-sync'));
router.use(require('./audio-sync'));
router.use(require('./relay'));
router.use(require('./dashboard'));

module.exports = router;
module.exports.handleFederationMessage = verifyRoutes.handleFederationMessage; // for unit tests
