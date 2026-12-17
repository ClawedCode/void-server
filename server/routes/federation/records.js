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
// PUT  /api/federation/records/mirror/settings      change the mirror settings, body any of { mode, maxBytes, maxPerPeer, fetchTimeoutMs, autoPropose, burnToPropose }
// GET  /api/federation/records/mirrored             the records mirrored from peers with their verified burn and endorsements: burned first, then backed, then newest (at most 500), ?author= narrows them
// POST /api/federation/records/drop/:cid            drop one mirrored record (404 when not held; 409 when not a mirrored record or a memory depends on it)
// POST /api/federation/records/drop-author/:author  drop every mirrored record by an author but those a memory depends on (kept counts them)
// POST /api/federation/records/block/:author       stop mirroring an author
// DELETE /api/federation/records/block/:author     mirror an author again; their mirrored corrections and withdrawals are applied by the next run
// GET  /api/federation/records/remote-pins          remote pins on Pinata: whether Pinata is set up and its key may pin by CID, and every job
// POST /api/federation/records/remote-pins/:cid     ask Pinata to pin a held record by its CID (202; 200 when a job for it is active or pinned)
// POST /api/federation/records/remote-pins/:cid/check  ask Pinata now how a record's remote pin is doing
// GET  /api/federation/records/burns/settings       the record burn settings, the network the Solana RPC is on, whether the wallet can burn and (owner only) its addresses
// PUT  /api/federation/records/burns/settings       change the record burn settings (owner only), body any of { burning, verify, network, mint, decimals, amounts }
// POST /api/federation/records/burns/scan/:author   read the chain for burns by an author of held records (for any held record) and verify them
// GET  /api/federation/records/burns/:cid           a held record's verified burn weight and endorsements, and every burn proof known for it
// POST /api/federation/records/burns/:cid/quote     the exact burn to confirm (amount, mint, wallet, network, memo, balance; owner only), body { amount?, backer? }; backer backs another author's record from a wallet here; burning must be on
// POST /api/federation/records/burns/:cid/burn      burn $CLAWED for an own record, or back another author's, as quoted (201; owner only), body { quoteId, confirm: { amount, mint, wallet, network } }
// POST /api/federation/records/burns/:cid/proofs    name a transaction as a burn for a held record; it is verified on chain (201), body { tx }

const express = require('express');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { requireOwner, isOwner } = require('../../middleware/require-owner');
const { getRecordService } = require('../../services/federation/records/record-service');
// Loaded at startup so the inbox approval hook for the record kind is registered before any item is approved
const { getRecordImporter } = require('../../services/federation/records/record-import');
const { getRecordMirror } = require('../../services/federation/records/record-mirror');
const { getRemotePins } = require('../../services/federation/records/record-remote-pin');
const { getRecordBurns } = require('../../services/federation/records/record-burns');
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
  // The verified burn of every record in the history (ADR 0027), from the burn ledger alone
  const cids = [...history.versions, ...history.annotations, ...(history.withdrawn ? [history.withdrawn] : [])].map((e) => e.cid);
  const burns = Object.fromEntries(await getRecordBurns().weights(cids));
  res.json({ success: true, ...history, burns, ...(own?.memoryId !== undefined ? { memoryId: own.memoryId } : {}) });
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

// Burned records first (meeting the minimum for their kind, then any verified burn), by the author's amount, then by
// what other wallets burned to back them (ADR 0036), then newest
const byBurnThenNewest = (a, b) =>
  Number(b.burn.meetsMinimum) - Number(a.burn.meetsMinimum) ||
  b.burn.amount - a.burn.amount ||
  b.burn.endorsements.amount - a.burn.endorsements.amount ||
  String(b.at).localeCompare(String(a.at));

// author -> the whole tokens verifiably burned for their records among `entries`
const burnedByAuthor = async (entries) => {
  const weights = await getRecordBurns().weights(entries.map((e) => e.cid));
  const totals = new Map();
  for (const { cid, author } of entries) totals.set(author, (totals.get(author) ?? 0) + (weights.get(cid)?.amount ?? 0));
  return totals;
};

router.get('/records/mirror', requireFederationRole('admin'), async (req, res) => {
  const mirror = getRecordMirror();
  const status = await mirror.status();
  const own = await getRecordService().listOwn();
  // Each author's verified burns over their mirrored records (ADR 0027); authors who burned are listed first
  const burned = await burnedByAuthor(await mirror.mirrored({ limit: Infinity }));
  const authors = (await mirror.authors({ limit: MAX_MIRROR_AUTHORS }))
    .map((entry) => ({ ...entry, blocked: status.blockedAuthors.includes(entry.author), burned: burned.get(entry.author) ?? 0 }))
    .sort((a, b) => b.burned - a.burned);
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
  const entries = await getRecordMirror().mirrored({ author, limit: Infinity });
  // Ranked by verified burn (ADR 0027), then endorsements (ADR 0036): an unburned record stays valid, it only ranks lower
  const weights = await getRecordBurns().weights(entries.map((e) => e.cid));
  const records = entries
    .map(({ cid, kind, author, root, target, origin, at }) => {
      const weight = weights.get(cid);
      const burn = {
        amount: weight?.amount ?? 0,
        meetsMinimum: weight?.meetsMinimum ?? false,
        endorsements: { amount: weight?.endorsements.amount ?? 0, wallets: weight?.endorsements.wallets ?? 0 },
      };
      return { cid, kind, author, root, target, origin, at, burn };
    })
    .sort(byBurnThenNewest)
    .slice(0, MAX_MIRRORED_LIST);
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

router.get('/records/burns/settings', requireFederationRole('admin'), async (req, res) => {
  // The wallet addresses a record can be backed from are the owner's to see, not the federation admin's
  res.json({ success: true, ...(await getRecordBurns().overview({ withAddresses: isOwner(req) })) });
});

// Spending is the owner's alone (ADR 0027): turning burning on, quoting and burning take the owner key or an owner
// sign-in, never FEDERATION_ADMIN_TOKEN or a local caller without the key
router.put('/records/burns/settings', requireOwner, async (req, res) => {
  const settings = await getRecordBurns().updateSettings(req.body);
  audit.record(req, 'federation.record.burns.settings', 'record-burns', settings);
  res.json({ success: true, settings });
});

router.post('/records/burns/scan/:author', requireFederationRole('admin'), async (req, res) => {
  const { author } = req.params;
  const result = await getRecordBurns().discover(author);
  res.json({ success: true, author, ...result });
});

router.get('/records/burns/:cid', requireFederationRole('admin'), async (req, res) => {
  res.json({ success: true, ...(await getRecordBurns().recordBurns(req.params.cid)) });
});

router.post('/records/burns/:cid/quote', requireOwner, async (req, res) => {
  const quote = await getRecordBurns().quote(req.params.cid, { amount: req.body?.amount, backer: req.body?.backer });
  res.json({ success: true, quote });
});

// Real money: the audit entry names the record, the transaction, and the amount, mint, wallet and network burned
router.post('/records/burns/:cid/burn', requireOwner, async (req, res) => {
  const { cid } = req.params;
  const result = await getRecordBurns().burn(cid, { quoteId: req.body?.quoteId, confirm: req.body?.confirm });
  const { mint, wallet, network } = req.body.confirm;
  audit.record(req, 'federation.record.burn', cid, { tx: result.tx, amount: result.amount, sent: result.sent, state: result.state, mint, wallet, network, ...(result.backing && { backing: true }) });
  res.status(201).json({ success: true, ...result });
});

router.post('/records/burns/:cid/proofs', requireFederationRole('admin'), async (req, res) => {
  const { cid } = req.params;
  const proof = await getRecordBurns().addProof(cid, req.body?.tx);
  audit.record(req, 'federation.record.burn-proof', cid, { tx: proof.tx, state: proof.state });
  res.status(201).json({ success: true, proof });
});

// The /records/:cid route must stay last among the /records/... GET routes: it matches any single segment
router.get('/records/:cid', requireFederationRole('peer'), requirePeerTrustLevel(['verified', 'trusted']), async (req, res) => {
  const { cid } = req.params;
  const bytes = isRecordCid(cid) ? await getRecordService().ownBytes(cid) : null;
  if (!bytes) return res.status(404).json({ success: false, error: 'Record not found' });
  res.set('Cache-Control', 'no-store').type('application/json').send(bytes);
});

module.exports = router;
