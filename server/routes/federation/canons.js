// Canons: signed curation lists of published records, their stewards, proposals and the owner's subscriptions (ADR 0028)
//
// GET  /api/federation/canons                         canons held here and subscribed, with whether this server can sign
// POST /api/federation/canons                         create a canon you steward (201), body { name, description?, stewards?, threshold?, records?, note? }
// POST /api/federation/canons/import/:cid             fetch a canon document someone sent (version, approval, proposal) with what it depends on
// POST /api/federation/canons/subscribe/:cid          subscribe to the canon a document belongs to (201), body { mode?: "review" | "auto" }
// GET  /api/federation/canons/doc/:cid                the canonical bytes of a held canon document (peers: verified or trusted)
// GET  /api/federation/canons/:canon                  the canon's state: versions, signatures, proposals with weights, subscription
// GET  /api/federation/canons/:canon/docs             the CIDs of every document held for a canon (peers: verified or trusted)
// POST /api/federation/canons/:canon/unsubscribe      leave a canon: its memories leave recall and stay in the graph
// PUT  /api/federation/canons/:canon/subscription     change the subscription, body { mode: "review" | "auto" }
// POST /api/federation/canons/:canon/sync             fetch the canon's documents from peers and bring its records in now
// POST /api/federation/canons/:canon/versions         sign the next version as a steward (201), body any of { name, description, stewards, threshold, records, accepts, note }
// POST /api/federation/canons/:canon/approve/:version  sign a pending version as a steward (201)
// POST /api/federation/canons/:canon/proposals        sign a proposal to add or remove records (201), body { add?, remove?, note? }

const express = require('express');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { getCanonService } = require('../../services/federation/canons/canon-service');
const audit = require('../../services/audit-log');
const { HttpError } = require('../../lib/http-error');

const router = express.Router();
const admin = requireFederationRole('admin');
const peer = [requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted'])];

const body = (req) => {
  if (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body))) throw new HttpError(400, 'The body must be an object');
  return req.body ?? {};
};

router.get('/canons', admin, async (req, res) => {
  res.json({ success: true, ...(await getCanonService().list()) });
});

router.post('/canons', admin, async (req, res) => {
  const { name, description, stewards, threshold, records, note } = body(req);
  const { cid, doc } = await getCanonService().createCanon({ name, description, stewards, threshold, records, note });
  audit.record(req, 'federation.canon.create', cid, { stewards: doc.stewards.length, threshold: doc.threshold, records: doc.records.length });
  res.status(201).json({ success: true, canon: cid, doc });
});

router.post('/canons/import/:cid', admin, async (req, res) => {
  const result = await getCanonService().importDoc(req.params.cid);
  audit.record(req, 'federation.canon.import', req.params.cid, { kind: result.kind, canon: result.canon });
  res.json({ success: true, ...result });
});

router.post('/canons/subscribe/:cid', admin, async (req, res) => {
  const { mode } = body(req);
  const result = await getCanonService().subscribe(req.params.cid, { mode });
  audit.record(req, 'federation.canon.subscribe', result.canon, { mode: result.mode });
  res.status(201).json({ success: true, ...result });
});

// Read by other servers that sync a canon; read-only peer traffic, so no audit entry
router.get('/canons/doc/:cid', ...peer, async (req, res) => {
  const bytes = await getCanonService().docBytes(req.params.cid);
  if (!bytes) return res.status(404).json({ success: false, error: 'Canon document not found' });
  res.set('Cache-Control', 'no-store').type('application/json').send(bytes);
});

router.get('/canons/:canon', admin, async (req, res) => {
  res.json({ success: true, ...(await getCanonService().view(req.params.canon)) });
});

router.get('/canons/:canon/docs', ...peer, async (req, res) => {
  res.json({ success: true, docs: await getCanonService().docsFor(req.params.canon) });
});

router.post('/canons/:canon/unsubscribe', admin, async (req, res) => {
  const result = await getCanonService().unsubscribe(req.params.canon);
  audit.record(req, 'federation.canon.unsubscribe', req.params.canon, {});
  res.json({ success: true, ...result });
});

router.put('/canons/:canon/subscription', admin, async (req, res) => {
  const { mode } = body(req);
  const result = await getCanonService().setMode(req.params.canon, mode);
  audit.record(req, 'federation.canon.mode', req.params.canon, { mode });
  res.json({ success: true, ...result });
});

router.post('/canons/:canon/sync', admin, async (req, res) => {
  res.json({ success: true, ...(await getCanonService().syncCanon(req.params.canon)) });
});

router.post('/canons/:canon/versions', admin, async (req, res) => {
  const { name, description, stewards, threshold, records, accepts, note } = body(req);
  const { cid, doc } = await getCanonService().draftVersion(req.params.canon, { name, description, stewards, threshold, records, accepts, note });
  audit.record(req, 'federation.canon.version', req.params.canon, { cid, seq: doc.seq, stewards: doc.stewards.length, threshold: doc.threshold, records: doc.records.length, accepts: doc.accepts.length });
  res.status(201).json({ success: true, cid, doc });
});

router.post('/canons/:canon/approve/:version', admin, async (req, res) => {
  const { cid } = await getCanonService().approveVersion(req.params.canon, req.params.version);
  audit.record(req, 'federation.canon.approve', req.params.version, { canon: req.params.canon, cid });
  res.status(201).json({ success: true, cid });
});

router.post('/canons/:canon/proposals', admin, async (req, res) => {
  const { add, remove, note } = body(req);
  const { cid, doc } = await getCanonService().propose(req.params.canon, { add, remove, note });
  audit.record(req, 'federation.canon.propose', req.params.canon, { cid, add: doc.add.length, remove: doc.remove.length });
  res.status(201).json({ success: true, cid, doc });
});

module.exports = router;
