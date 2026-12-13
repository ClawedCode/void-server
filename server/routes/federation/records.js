// Published records: status, own list and publishing a shared memory as an immutable signed record
//
// GET  /api/federation/records/status               whether publishing is available, and why not
// GET  /api/federation/records/own                  records this server published
// GET  /api/federation/records/head                 the head of each author's own record chain on this server (peers: verified or trusted)
// GET  /api/federation/records/:cid                 the canonical bytes of an own record (peers: verified or trusted; 404 for any other CID)
// POST /api/federation/records/publish/:memoryId    publish a shared memory (201; 200 when it reuses the record already published)
// GET  /api/federation/records/history/:root        the lineage of a root record: patches, withdrawal and annotations
// POST /api/federation/records/patch/:memoryId      publish the memory's current text as a patch of its record (201; 200 when it re-points at the patch already published), body { note? }
// POST /api/federation/records/withdraw/:root       withdraw a published record (201; 200 when already withdrawn), body { note? }
// POST /api/federation/records/annotate/:cid        add a note to the root, an accepted version or the withdrawal of a record (201), body { note }
// POST /api/federation/records/import/:cid          fetch, verify and import another author's record by CID (201 when held for review; 200 for a withdrawal or a stored annotation)
// POST /api/federation/records/keep/:memoryId       keep an imported memory whose record was withdrawn

const express = require('express');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { getRecordService } = require('../../services/federation/records/record-service');
// Loaded at startup so the inbox approval hook for the record kind is registered before any item is approved
const { getRecordImporter } = require('../../services/federation/records/record-import');
const { isRecordCid } = require('../../services/federation/records/record-format');
const audit = require('../../services/audit-log');
const { HttpError } = require('../../lib/http-error');

const router = express.Router();

router.get('/records/status', requireFederationRole('admin'), (req, res) => {
  const { available, reason, author } = getRecordService().availability();
  res.json({ success: true, available, reason, author });
});

router.get('/records/own', requireFederationRole('admin'), async (req, res) => {
  const entries = await getRecordService().listOwn();
  const records = entries.map(({ cid, kind, author, root, target, at }) => ({ cid, kind, author, root, target, at }));
  res.json({ success: true, count: records.length, records });
});

// Read by other servers that mirror this server's own records; read-only peer traffic, so no audit entry
router.get('/records/head', requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted']), async (req, res) => {
  const heads = await getRecordService().ownHeads();
  res.json({ success: true, heads });
});

router.post('/records/publish/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { cid, record, reused } = await getRecordService().publishMemory(memoryId);
  audit.record(req, 'federation.record.publish', memoryId, { cid, reused });
  res.status(reused ? 200 : 201).json({ success: true, cid, reused, record });
});

// The note from the body: undefined when absent, a string otherwise. Anything else is the caller's mistake.
const bodyNote = (req) => {
  const note = req.body?.note;
  if (note !== undefined && typeof note !== 'string') throw new HttpError(400, 'note must be a string');
  return note;
};

// Patch and withdraw take an optional note: an empty or whitespace-only one means no note
const optionalNote = (req) => {
  const note = bodyNote(req);
  return note === undefined || !note.trim() ? null : note;
};

router.get('/records/history/:root', requireFederationRole('admin'), async (req, res) => {
  const history = await getRecordService().history(req.params.root);
  res.json({ success: true, ...history });
});

router.post('/records/patch/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const note = optionalNote(req);
  const { cid, record, reused } = await getRecordService().patchMemory(memoryId, { note });
  audit.record(req, 'federation.record.patch', memoryId, { cid, reused, noteLength: note?.length ?? 0 });
  res.status(reused ? 200 : 201).json({ success: true, cid, reused, record });
});

router.post('/records/withdraw/:root', requireFederationRole('admin'), async (req, res) => {
  const { root } = req.params;
  const note = optionalNote(req);
  const { cid, record, reused } = await getRecordService().withdraw(root, { note });
  audit.record(req, 'federation.record.withdraw', root, { cid, reused, noteLength: note?.length ?? 0 });
  res.status(reused ? 200 : 201).json({ success: true, cid, reused, record });
});

router.post('/records/annotate/:cid', requireFederationRole('admin'), async (req, res) => {
  const target = req.params.cid;
  const note = bodyNote(req);
  const { cid, record } = await getRecordService().annotate(target, { note });
  audit.record(req, 'federation.record.annotate', target, { cid, noteLength: note?.length ?? 0 });
  res.status(201).json({ success: true, cid, record });
});

router.post('/records/import/:cid', requireFederationRole('admin'), async (req, res) => {
  const { cid: requested } = req.params;
  const result = await getRecordImporter().importByCid(requested);
  const { cid, kind, root, outcome } = result;
  audit.record(req, 'federation.record.import', requested, { kind, root, outcome });
  res.status(outcome === 'held' || outcome === 'edit-held' ? 201 : 200).json({ success: true, ...result, cid });
});

router.post('/records/keep/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { id, keptAt } = await getRecordService().keepImported(memoryId);
  audit.record(req, 'federation.record.keep', memoryId, {});
  res.json({ success: true, id, keptAt });
});

// The /records/:cid route must stay last among the /records/... GET routes: it matches any single segment
router.get('/records/:cid', requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted']), async (req, res) => {
  const { cid } = req.params;
  const bytes = isRecordCid(cid) ? await getRecordService().ownBytes(cid) : null;
  if (!bytes) return res.status(404).json({ success: false, error: 'Record not found' });
  res.set('Cache-Control', 'no-store').type('application/json').send(bytes);
});

module.exports = router;
