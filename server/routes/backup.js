/**
 * Backup API Routes
 *
 * Neo4j backups and full data/ snapshots. The owner gate covers all of /api; write routes and
 * every snapshot route also check the owner here.
 */

const express = require('express');
const router = express.Router();
const BackupService = require('../services/backup-service');
const { assertSnapshotId } = require('../services/backup-snapshots');
const { requireOwner } = require('../middleware/require-owner');
const { errorBody } = require('../lib/async-route');
const audit = require('../services/audit-log');

const backupService = new BackupService();

// GET /api/backup/status - Get backup service status
router.get('/status', async (req, res) => {
  console.log('📦 GET /api/backup/status');
  const status = await backupService.getStatus();
  res.json(status);
});

// POST /api/backup/toggle - Enable/disable automated backups
router.post('/toggle', requireOwner, async (req, res) => {
  const enabled = req.body?.enabled === true;
  console.log(`📦 POST /api/backup/toggle enabled=${enabled}`);
  const result = await backupService.toggle(enabled);
  audit.record(req, 'config.backup.toggle', null, { enabled });
  res.json(result);
});

// POST /api/backup/config - Update backup configuration
router.post('/config', requireOwner, async (req, res) => {
  console.log('📦 POST /api/backup/config');
  const result = await backupService.updateConfig(req.body);
  if (result.success) audit.record(req, 'config.backup', null, { fields: Object.keys(req.body || {}) });
  res.status(result.success ? 200 : 400).json(result);
});

// A refused (busy) backup or restore answers 409 with the reason
const statusOf = (result) => (result?.busy ? 409 : 200);

// POST /api/backup/run - Manually trigger a backup (409 while a backup, snapshot or restore runs)
router.post('/run', requireOwner, async (req, res) => {
  console.log('📦 POST /api/backup/run');
  const result = await backupService.runBackup();
  audit.record(req, 'backup.run', null, { success: result?.success === true });
  res.status(statusOf(result)).json(result);
});

// GET /api/backup/history - Get backup history
router.get('/history', async (req, res) => {
  const limit = parseInt(req.query.limit) || 10;
  console.log(`📦 GET /api/backup/history limit=${limit}`);
  const history = await backupService.getBackupHistory(limit);
  res.json(history);
});

// GET /api/backup/health - Run Neo4j health check
router.get('/health', async (req, res) => {
  console.log('📦 GET /api/backup/health');
  const result = await backupService.runHealthCheck();
  res.json(result);
});

// GET /api/backup/list - List available backups
router.get('/list', async (req, res) => {
  console.log('📦 GET /api/backup/list');
  const result = await backupService.listBackups();
  res.json(result);
});

// POST /api/backup/restore - Restore from a backup file
router.post('/restore', requireOwner, async (req, res) => {
  const { fileName, clearExisting } = req.body;
  console.log(`📦 POST /api/backup/restore fileName=${fileName} clearExisting=${clearExisting}`);

  if (!fileName) {
    return res.status(400).json({ success: false, error: 'fileName is required' });
  }

  // Reject path traversal attempts at the route level
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
    return res.status(400).json({ success: false, error: 'Invalid fileName' });
  }

  const result = await backupService.restoreFromFile(fileName);
  audit.record(req, 'backup.restore', fileName, { success: result?.success === true });
  res.status(statusOf(result)).json(result);
});

// A Neo4j export (memories with their embeddings) of tens of thousands of nodes. Parsed here, after
// the owner check, rather than by the app-wide parser (middleware/body-parser.js skips this path).
const RESTORE_UPLOAD_LIMIT = '64mb';

// POST /api/backup/restore/upload - Restore from uploaded JSON
router.post('/restore/upload', requireOwner, express.json({ limit: RESTORE_UPLOAD_LIMIT }), async (req, res) => {
  console.log('📦 POST /api/backup/restore/upload');

  const backupData = req.body;
  if (!backupData || !backupData.metadata) {
    return res.status(400).json({ success: false, error: 'Invalid backup data' });
  }

  const result = await backupService.restoreBackup(backupData, { clearExisting: false });
  audit.record(req, 'backup.restore', 'upload', { success: result?.success === true });
  res.status(statusOf(result)).json(result);
});

// ---- full snapshots ---------------------------------------------------------

// Async handler whose errors answer with their HttpError status (400 bad id, 404, 409 busy, 422).
const snapshotRoute = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((err) => {
  console.log(`❌ ${req.method} ${req.originalUrl} failed: ${err.message}`);
  if (!res.headersSent) res.status(err.status || 500).json(errorBody(err));
});

// GET /api/backup/snapshots - List snapshots with size, counts and verified state
router.get('/snapshots', requireOwner, snapshotRoute(async (req, res) => {
  console.log('📋 GET /api/backup/snapshots');
  res.json(await backupService.listSnapshots());
}));

// POST /api/backup/snapshots - Take a full snapshot now (data/ + Neo4j export)
router.post('/snapshots', requireOwner, snapshotRoute(async (req, res) => {
  console.log('➕ POST /api/backup/snapshots');
  const result = await backupService.runSnapshot({ reason: 'manual' });
  audit.record(req, 'backup.snapshot.create', result.id || null, {
    success: result.success === true,
    files: result.totals?.files,
    linked: result.totals?.linked,
    copied: result.totals?.copied,
    neo4j: result.neo4j?.status,
    mirror: result.mirror ? result.mirror.ok === true : null
  });
  res.status(result.busy ? 409 : result.success ? 200 : 500).json(result);
}));

// GET /api/backup/snapshots/:id/verify - Re-hash every file against the manifest
router.get('/snapshots/:id/verify', requireOwner, snapshotRoute(async (req, res) => {
  const id = assertSnapshotId(req.params.id);
  console.log(`📋 GET /api/backup/snapshots/${id}/verify`);
  res.json({ success: true, ...await backupService.verifySnapshot(id) });
}));

// POST /api/backup/snapshots/:id/restore - { dryRun = true, deleteExtra = false }
router.post('/snapshots/:id/restore', requireOwner, snapshotRoute(async (req, res) => {
  const id = assertSnapshotId(req.params.id);
  const dryRun = req.body?.dryRun !== false;
  const deleteExtra = req.body?.deleteExtra === true;
  console.log(`📥 POST /api/backup/snapshots/${id}/restore dryRun=${dryRun} deleteExtra=${deleteExtra}`);
  const result = await backupService.restoreSnapshot(id, { dryRun, deleteExtra }).catch((err) => {
    audit.record(req, 'backup.snapshot.restore', id, { dryRun, deleteExtra, success: false, error: err.message });
    throw err;
  });
  audit.record(req, 'backup.snapshot.restore', id, dryRun
    ? { dryRun, deleteExtra, success: true, add: result.add.length, update: result.update.length, extra: result.extra.length }
    : {
      dryRun,
      deleteExtra,
      success: result.success,
      added: result.added,
      updated: result.updated,
      deleted: result.deleted,
      errors: result.errors.length,
      safetySnapshotId: result.safetySnapshotId
    });
  res.json(result);
}));

// DELETE /api/backup/snapshots/:id - Delete one snapshot
router.delete('/snapshots/:id', requireOwner, snapshotRoute(async (req, res) => {
  const id = assertSnapshotId(req.params.id);
  console.log(`🗑️ DELETE /api/backup/snapshots/${id}`);
  await backupService.deleteSnapshot(id);
  audit.record(req, 'backup.snapshot.delete', id, {});
  res.json({ success: true, id });
}));

module.exports = router;
// The shared service instance (tests stub its Neo4j export).
module.exports.backupService = backupService;
// Boot hook: registers the backup job from backup.json with the scheduler.
module.exports.start = () => backupService.startSchedule();
// Shutdown hook: removes the backup job.
module.exports.stop = () => backupService.stopSchedule();
