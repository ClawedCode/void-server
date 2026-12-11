/**
 * Backup API Routes
 *
 * Provides REST endpoints for database backup management.
 * Reads are open; every write route requires the owner key.
 */

const express = require('express');
const router = express.Router();
const BackupService = require('../services/backup-service');
const { requireOwner } = require('../middleware/require-owner');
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

// POST /api/backup/run - Manually trigger a backup
router.post('/run', requireOwner, async (req, res) => {
  console.log('📦 POST /api/backup/run');
  const result = await backupService.runBackup();
  audit.record(req, 'backup.run', null, { success: result?.success === true });
  res.json(result);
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
  res.json(result);
});

// POST /api/backup/restore/upload - Restore from uploaded JSON
router.post('/restore/upload', requireOwner, async (req, res) => {
  console.log('📦 POST /api/backup/restore/upload');

  const backupData = req.body;
  if (!backupData || !backupData.metadata) {
    return res.status(400).json({ success: false, error: 'Invalid backup data' });
  }

  const result = await backupService.restoreBackup(backupData, { clearExisting: false });
  audit.record(req, 'backup.restore', 'upload', { success: result?.success === true });
  res.json(result);
});

module.exports = router;
// Boot hook: registers the backup job from backup.json with the scheduler.
module.exports.start = () => backupService.startSchedule();
// Shutdown hook: removes the backup job.
module.exports.stop = () => backupService.stopSchedule();
