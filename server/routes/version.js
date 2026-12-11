/**
 * Version API Routes
 * Check for updates and trigger the update. Owner-only (owner-gate) except GET /api/version; the update
 * routes also check the owner themselves.
 */

const express = require('express');
const { requireOwner } = require('../middleware/require-owner');
const defaultAudit = require('../services/audit-log');
const defaultVersionService = require('../services/version-service');
const { createUpdateControl } = require('../services/update-control');

function createVersionRoutes({
  versionService = defaultVersionService,
  updateControl = createUpdateControl(),
  audit = defaultAudit
} = {}) {
  const router = express.Router();

  /**
   * GET /api/version
   * Get current version info
   */
  router.get('/', (req, res) => {
    res.json({
      success: true,
      version: versionService.getCurrentVersion()
    });
  });

  /**
   * GET /api/version/check
   * Check for updates against GitHub releases
   */
  router.get('/check', async (req, res) => {
    const result = await versionService.checkForUpdate();
    res.json({
      success: true,
      ...result
    });
  });

  /**
   * GET /api/version/environment
   * Get environment info (Docker vs native)
   */
  router.get('/environment', (req, res) => {
    res.json({
      success: true,
      isDocker: versionService.isDocker(),
      updateMethod: versionService.isDocker() ? 'watchtower' : 'script'
    });
  });

  /**
   * POST /api/version/update
   * Docker: asks Watchtower to update the container. Native: starts the safe updater (scripts/update.js)
   * in a detached process and answers 202 with the run id; progress is at GET /update/status.
   * 409 while another update runs.
   */
  router.post('/update', requireOwner, async (req, res) => {
    console.log('🔄 Update requested via API');

    if (versionService.isDocker()) {
      console.log('🐳 Docker detected, trying Watchtower...');
      audit.record(req, 'system.update', null, { mode: 'docker' });
      const result = await versionService.triggerWatchtowerUpdate().catch(err => ({
        success: false,
        error: err.message
      }));
      return res.json(result);
    }

    const result = await updateControl.start();
    if (!result.started) {
      console.log(`⚠️ Update not started: ${result.error}`);
      return res.status(result.reason === 'running' ? 409 : 500).json({ success: false, error: result.error, status: result.status });
    }
    console.log(`✅ Updater started (run ${result.id})`);
    audit.record(req, 'system.update', result.id, { mode: 'native' });
    res.status(202).json({
      success: true,
      mode: 'native',
      id: result.id,
      message: 'Update started. Follow its progress at /api/version/update/status.'
    });
  });

  /**
   * GET /api/version/update/status
   * The current or last update run: steps, current step, from/to versions and commits, result.
   */
  router.get('/update/status', requireOwner, async (req, res) => {
    res.json({ success: true, ...(await updateControl.status()) });
  });

  /**
   * POST /api/version/update/docker
   * Trigger Watchtower to update Docker container
   */
  router.post('/update/docker', async (req, res) => {
    console.log('🐳 Docker update requested via API');

    if (!versionService.isDocker()) {
      return res.status(400).json({
        success: false,
        error: 'Not running in Docker. Use /api/version/update endpoint instead.'
      });
    }

    const result = await versionService.triggerWatchtowerUpdate();
    res.json(result);
  });

  /**
   * POST /api/version/client/rebuild
   * Rebuild the client bundle (for Docker plugin installations)
   */
  router.post('/client/rebuild', async (req, res) => {
    console.log('🔨 Client rebuild requested via API');

    const result = await versionService.rebuildClient();
    res.json(result);
  });

  return router;
}

module.exports = { createVersionRoutes };
