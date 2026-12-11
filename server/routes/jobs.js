/**
 * Jobs API (owner-only): status and control of scheduled jobs.
 *
 * GET   /api/jobs            every job's status in one call
 * PATCH /api/jobs/:id        { enabled?, schedule? } toggle and/or reschedule
 * POST  /api/jobs/:id/run    start the job now (202; the outcome lands in its status)
 */
const express = require('express');
const { requireOwner } = require('../middleware/require-owner');
const { HttpError, asyncRoute } = require('../lib/http-error');
const { getScheduler, isJobId } = require('../services/scheduler');

const jobIdOf = (req) => {
  if (!isJobId(req.params.id)) throw new HttpError(400, 'Invalid job id');
  return req.params.id;
};

const createJobsRoutes = ({ scheduler = getScheduler() } = {}) => {
  const router = express.Router();
  router.use(requireOwner);

  router.get('/', (req, res) => {
    // Cron and window times are in the server's zone, which can differ from the browser's
    res.json({ success: true, jobs: scheduler.list(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  });

  router.patch('/:id', asyncRoute(async (req, res) => {
    const id = jobIdOf(req);
    console.log(`✏️ PATCH /api/jobs/${id} ${Object.keys(req.body || {}).join(',')}`);
    const job = await scheduler.update(id, req.body);
    res.json({ success: true, job });
  }));

  router.post('/:id/run', asyncRoute(async (req, res) => {
    const id = jobIdOf(req);
    console.log(`🔄 POST /api/jobs/${id}/run`);
    const { job } = await scheduler.runNow(id);
    res.status(202).json({ success: true, job });
  }));

  // HttpErrors (400/404/409/503) answer with their message; anything else is a logged 500
  router.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.log(`❌ ${req.method} /api/jobs${req.path}: ${err.message}`);
    res.status(status).json({ success: false, error: status === 500 ? 'Internal server error' : err.message });
  });

  return router;
};

module.exports = { createJobsRoutes };
