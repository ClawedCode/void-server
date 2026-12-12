/**
 * Queues API (owner-only): the time-slotted queues plugins keep with the `queue` capability.
 *
 * GET    /api/queues                              every queue: owner, name, slotMs, item counts
 * GET    /api/queues/:owner/:name                 one queue with its items
 * POST   /api/queues/:owner/:name/reorder         { ids } new order of the untimed queued items
 * POST   /api/queues/:owner/:name/items/:id/retry put a failed (or stuck running) item back
 * DELETE /api/queues/:owner/:name/items/:id       remove an item
 *
 * Changes answer with the updated queue and are audited (queue.reorder, queue.retry, queue.remove).
 */
const express = require('express');
const { requireOwner } = require('../middleware/require-owner');
const { HttpError, asyncRoute } = require('../lib/http-error');
const { assertSafeId } = require('../lib/safe-path');
const { getSlotQueueStore } = require('../services/slot-queue-store');

const queueOf = (req) => ({
  owner: assertSafeId(req.params.owner, 'queue owner'),
  name: assertSafeId(req.params.name, 'queue name')
});

const createQueuesRoutes = ({ store = getSlotQueueStore(), audit = require('../services/audit-log') } = {}) => {
  const router = express.Router();
  router.use(requireOwner);

  router.get('/', asyncRoute(async (req, res) => {
    res.json({ success: true, queues: await store.list() });
  }));

  router.get('/:owner/:name', asyncRoute(async (req, res) => {
    const { owner, name } = queueOf(req);
    const queue = await store.get(owner, name);
    if (!queue) throw new HttpError(404, 'No such queue');
    res.json({ success: true, queue });
  }));

  router.post('/:owner/:name/reorder', asyncRoute(async (req, res) => {
    const { owner, name } = queueOf(req);
    const ids = req.body?.ids;
    console.log(`🔀 POST /api/queues/${owner}/${name}/reorder ids=${Array.isArray(ids) ? ids.length : 'invalid'}`);
    const queue = await store.reorder(owner, name, ids);
    audit.record(req, 'queue.reorder', `${owner}/${name}`, { count: ids.length });
    res.json({ success: true, queue });
  }));

  router.post('/:owner/:name/items/:id/retry', asyncRoute(async (req, res) => {
    const { owner, name } = queueOf(req);
    const id = assertSafeId(req.params.id, 'item id');
    console.log(`🔄 POST /api/queues/${owner}/${name}/items/${id}/retry`);
    const queue = await store.retry(owner, name, id);
    audit.record(req, 'queue.retry', `${owner}/${name}`, { id });
    res.json({ success: true, queue });
  }));

  router.delete('/:owner/:name/items/:id', asyncRoute(async (req, res) => {
    const { owner, name } = queueOf(req);
    const id = assertSafeId(req.params.id, 'item id');
    console.log(`🗑️ DELETE /api/queues/${owner}/${name}/items/${id}`);
    const queue = await store.remove(owner, name, id);
    audit.record(req, 'queue.remove', `${owner}/${name}`, { id });
    res.json({ success: true, queue });
  }));

  // HttpErrors (400/404/409) answer with their message; anything else is a logged 500
  router.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.log(`❌ ${req.method} /api/queues${req.path}: ${err.message}`);
    res.status(status).json({ success: false, error: status === 500 ? 'Internal server error' : err.message });
  });

  return router;
};

module.exports = { createQueuesRoutes };
