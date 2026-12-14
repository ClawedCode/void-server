// Published records: status, own list and publishing a shared memory as an immutable signed record
//
// GET  /api/federation/records/status               whether publishing is available, and why not
// GET  /api/federation/records/own                  records this server published; a publish record carries memoryId (null when no memory points at it)
// GET  /api/federation/records/head                 the head of each author's own record chain on this server (peers: verified or trusted)
// GET  /api/federation/records/:cid                 the canonical bytes of an own record (peers: verified or trusted; 404 for any other CID)
// POST /api/federation/records/publish/:memoryId    publish a shared memory (201; 200 when it reuses the record already published)
// POST /api/federation/records/republish/:memoryId  publish a memory whose record was withdrawn again, as a new root record (201; 200 when a retry reuses it)
// GET  /api/federation/records/history/:root        the lineage of a root record: patches, withdrawal, annotations, unavailable and dropped records
// POST /api/federation/records/restore/:root        restore an own record no memory points at to the graph as a shared memory (201)
// POST /api/federation/records/patch-record/:root   patch an own record no memory points at from its current version (201), body { memory: { text?, context?, category?, tags?, importance? }, note? }
// POST /api/federation/records/patch/:memoryId      publish the memory's current text as a patch of its record (201; 200 when it re-points at the patch already published), body { note? }
// POST /api/federation/records/withdraw/:root       withdraw a published record (201; 200 when already withdrawn), body { note? }
// POST /api/federation/records/annotate/:cid        add a note to the root, an accepted version or the withdrawal of a record (201), body { note }
// POST /api/federation/records/import/:cid          fetch, verify and import another author's record by CID (201 when held for review; 200 for a withdrawal or a stored annotation)
// POST /api/federation/records/keep/:memoryId       keep an imported memory whose record was withdrawn
// GET  /api/federation/records/mirror               the mirror's settings, usage, peers, own records and mirrored authors
// PUT  /api/federation/records/mirror/settings      change the mirror settings, body any of { mode, maxBytes, maxPerPeer, fetchTimeoutMs, autoPropose }
// GET  /api/federation/records/mirrored             the records mirrored from peers, newest first (at most 500), ?author= narrows them
// POST /api/federation/records/drop/:cid            drop one mirrored record (404 when not held; 409 when not a mirrored record or a memory depends on it)
// POST /api/federation/records/drop-author/:author  drop every mirrored record by an author but those a memory depends on (kept counts them)
// POST /api/federation/records/block/:author       stop mirroring an author
// DELETE /api/federation/records/block/:author     mirror an author again; their mirrored corrections and withdrawals are applied by the next run
// GET  /api/federation/records/remote-pins          remote pins on Pinata: whether Pinata is set up and its key may pin by CID, and every job
// POST /api/federation/records/remote-pins/:cid     ask Pinata to pin a held record by its CID (202; 200 when a job for it is active or pinned)
// POST /api/federation/records/remote-pins/:cid/check  ask Pinata now how a record's remote pin is doing

const express = require('express');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { getRecordService } = require('../../services/federation/records/record-service');
// Loaded at startup so the inbox approval hook for the record kind is registered before any item is approved
const { getRecordImporter } = require('../../services/federation/records/record-import');
const { getRecordMirror } = require('../../services/federation/records/record-mirror');
const { getRemotePins } = require('../../services/federation/records/record-remote-pin');
const { isRecordCid } = require('../../services/federation/records/record-format');
const audit = require('../../services/audit-log');
const { HttpError } = require('../../lib/http-error');

const router = express.Router();

router.get('/records/status', requireFederationRole('admin'), (req, res) => {
  const { available, reason, author } = getRecordService().availability();
  res.json({ success: true, available, reason, author });
});

router.get('/records/own', requireFederationRole('admin'), async (req, res) => {
  const service = getRecordService();
  const entries = await service.listOwn();
  // Which roots a memory points at; left out when the graph cannot say
  const memories = await service.ownRootMemories(entries.filter((e) => e.kind === 'publish').map((e) => e.cid));
  const records = entries.map(({ cid, kind, author, root, target, at }) => ({
    cid, kind, author, root, target, at,
    ...(kind === 'publish' && memories ? { memoryId: memories.get(cid) ?? null } : {})
  }));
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

router.post('/records/republish/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { cid, record, reused } = await getRecordService().republishMemory(memoryId);
  audit.record(req, 'federation.record.republish', memoryId, { cid, reused });
  res.status(reused ? 200 : 201).json({ success: true, cid, reused, record });
});

router.get('/records/history/:root', requireFederationRole('admin'), async (req, res) => {
  const service = getRecordService();
  const history = await service.history(req.params.root);
  // For an own root: the memory that points at it (null: none, so it can be restored or patched from the record)
  const own = await service.ownRootMemory(history.root);
  res.json({ success: true, ...history, ...(own?.memoryId !== undefined ? { memoryId: own.memoryId } : {}) });
});

router.post('/records/restore/:root', requireFederationRole('admin'), async (req, res) => {
  const { root } = req.params;
  const { id, head } = await getRecordService().restore(root);
  audit.record(req, 'federation.record.restore', root, { memoryId: id, head });
  res.status(201).json({ success: true, id, root, head });
});

router.post('/records/patch-record/:root', requireFederationRole('admin'), async (req, res) => {
  const { root } = req.params;
  const note = optionalNote(req);
  const { cid, record } = await getRecordService().patchRecord(root, { fields: req.body?.memory, note });
  audit.record(req, 'federation.record.patch-record', root, { cid, noteLength: note?.length ?? 0 });
  res.status(201).json({ success: true, cid, record });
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

const MAX_MIRROR_AUTHORS = 200;
const MAX_MIRRORED_LIST = 500;

router.get('/records/mirror', requireFederationRole('admin'), async (req, res) => {
  const mirror = getRecordMirror();
  const status = await mirror.status();
  const own = await getRecordService().listOwn();
  const authors = (await mirror.authors({ limit: MAX_MIRROR_AUTHORS })).map((entry) => ({ ...entry, blocked: status.blockedAuthors.includes(entry.author) }));
  const latest = own.reduce((newest, { at }) => (newest === null || at > newest ? at : newest), null);
  res.json({ success: true, ...status, own: { count: own.length, latest }, authors });
});

router.put('/records/mirror/settings', requireFederationRole('admin'), async (req, res) => {
  const settings = await getRecordMirror().updateSettings(req.body);
  audit.record(req, 'federation.record.mirror.settings', 'mirror', settings);
  res.json({ success: true, settings });
});

router.get('/records/mirrored', requireFederationRole('admin'), async (req, res) => {
  const author = typeof req.query.author === 'string' && req.query.author ? req.query.author : undefined;
  const entries = await getRecordMirror().mirrored({ author, limit: MAX_MIRRORED_LIST });
  const records = entries.map(({ cid, kind, author, root, target, origin, at }) => ({ cid, kind, author, root, target, origin, at }));
  res.json({ success: true, count: records.length, records });
});

router.post('/records/drop/:cid', requireFederationRole('admin'), async (req, res) => {
  const { cid } = req.params;
  const { bytes, unpinned } = await getRecordMirror().dropRecord(cid);
  audit.record(req, 'federation.record.drop', cid, { bytes, unpinned });
  res.json({ success: true, cid, bytes, unpinned });
});

router.post('/records/drop-author/:author', requireFederationRole('admin'), async (req, res) => {
  const { author } = req.params;
  const { count, bytes, kept } = await getRecordMirror().dropAuthor(author);
  audit.record(req, 'federation.record.drop-author', author, { count, bytes, kept });
  res.json({ success: true, count, bytes, kept });
});

router.post('/records/block/:author', requireFederationRole('admin'), async (req, res) => {
  const { author } = req.params;
  const blockedAuthors = await getRecordMirror().blockAuthor(author);
  audit.record(req, 'federation.record.block', author, {});
  res.json({ success: true, blockedAuthors });
});

router.delete('/records/block/:author', requireFederationRole('admin'), async (req, res) => {
  const { author } = req.params;
  const blockedAuthors = await getRecordMirror().unblockAuthor(author);
  audit.record(req, 'federation.record.unblock', author, {});
  res.json({ success: true, blockedAuthors });
});

router.get('/records/remote-pins', requireFederationRole('admin'), async (req, res) => {
  res.json({ success: true, ...(await getRemotePins().status()) });
});

router.post('/records/remote-pins/:cid', requireFederationRole('admin'), async (req, res) => {
  const { cid } = req.params;
  const { job, reused } = await getRemotePins().pin(cid);
  audit.record(req, 'federation.record.remote-pin', cid, { api: job.api, state: job.state, reused });
  res.status(reused ? 200 : 202).json({ success: true, reused, job });
});

router.post('/records/remote-pins/:cid/check', requireFederationRole('admin'), async (req, res) => {
  const job = await getRemotePins().checkNow(req.params.cid);
  res.json({ success: true, job });
});

// The /records/:cid route must stay last among the /records/... GET routes: it matches any single segment
router.get('/records/:cid', requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted']), async (req, res) => {
  const { cid } = req.params;
  const bytes = isRecordCid(cid) ? await getRecordService().ownBytes(cid) : null;
  if (!bytes) return res.status(404).json({ success: false, error: 'Record not found' });
  res.set('Cache-Control', 'no-store').type('application/json').send(bytes);
});

module.exports = router;
