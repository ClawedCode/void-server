// Published records: status, own list and publishing a shared memory as an immutable signed record
//
// GET  /api/federation/records/status               whether publishing is available, and why not
// GET  /api/federation/records/own                  records this server published
// POST /api/federation/records/publish/:memoryId    publish a shared memory (201; 200 when it reuses the record already published)

const express = require('express');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { getRecordService } = require('../../services/federation/records/record-service');
const audit = require('../../services/audit-log');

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

router.post('/records/publish/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { cid, record, reused } = await getRecordService().publishMemory(memoryId);
  audit.record(req, 'federation.record.publish', memoryId, { cid, reused });
  res.status(reused ? 200 : 201).json({ success: true, cid, reused, record });
});

module.exports = router;
