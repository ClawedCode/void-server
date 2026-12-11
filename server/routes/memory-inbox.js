/**
 * Memory review inbox routes, mounted at /api/memories/inbox (owner-only like all of /api)
 *
 * GET  /                 pending items, count, cap and settings
 * GET  /settings         { autoApproveModel }
 * PUT  /settings         { autoApproveModel: boolean }
 * POST /:id/approve      { content?, category?, scope? } owner edits, then write to the graph
 * POST /:id/dismiss      drop the item (a hash tombstone stops it being held again soon)
 * POST /bulk             { action: 'approve' | 'dismiss', ids: [...] }
 *
 * Approvals, dismissals and settings changes are audited with ids and counts only, never memory text.
 */

const express = require('express')
const { HttpError, asyncRoute } = require('../lib/http-error')
const { getMemoryInbox, isInboxId, validateBulk } = require('../services/memory-inbox')
const audit = require('../services/audit-log')

const itemId = (req) => {
  if (!isInboxId(req.params.id)) throw new HttpError(400, 'id must be an inbox id (inbox_ followed by 16 hex digits)')
  return req.params.id
}

function createInboxRouter({ inbox, audit: auditLog = audit } = {}) {
  const router = express.Router()
  const service = () => inbox || getMemoryInbox()

  router.get('/', asyncRoute(async (req, res) => {
    console.log('📋 GET /api/memories/inbox')
    res.json({ success: true, ...await service().list() })
  }))

  router.get('/settings', asyncRoute(async (req, res) => {
    res.json({ success: true, settings: await service().getSettings() })
  }))

  router.put('/settings', asyncRoute(async (req, res) => {
    if (typeof req.body?.autoApproveModel !== 'boolean') throw new HttpError(400, 'autoApproveModel must be true or false')
    const settings = await service().updateSettings({ autoApproveModel: req.body.autoApproveModel })
    console.log(`✏️ PUT /api/memories/inbox/settings autoApproveModel=${settings.autoApproveModel}`)
    auditLog.record(req, 'memory.inbox.settings', null, { autoApproveModel: settings.autoApproveModel })
    res.json({ success: true, settings })
  }))

  router.post('/bulk', asyncRoute(async (req, res) => {
    const body = validateBulk(req.body)
    console.log(`📥 POST /api/memories/inbox/bulk action=${body.action} ids=${body.ids.length}`)
    const result = await service().bulk(body)
    const doneIds = result.done.map(d => d.id)
    auditLog.record(req, 'memory.inbox.bulk', null, { action: body.action, ids: doneIds, done: doneIds.length, failed: result.failed.length })
    res.json({ success: true, ...result })
  }))

  router.post('/:id/approve', asyncRoute(async (req, res) => {
    const id = itemId(req)
    console.log(`✅ POST /api/memories/inbox/${id}/approve`)
    const result = await service().approve(id, req.body || {})
    auditLog.record(req, 'memory.inbox.approve', id, { memoryId: result.memory.id, kind: result.kind, edited: result.edited })
    res.json({ success: true, ...result })
  }))

  router.post('/:id/dismiss', asyncRoute(async (req, res) => {
    const id = itemId(req)
    console.log(`🗑️ POST /api/memories/inbox/${id}/dismiss`)
    const result = await service().dismiss(id)
    auditLog.record(req, 'memory.inbox.dismiss', id, { kind: result.kind })
    res.json({ success: true, ...result })
  }))

  return router
}

module.exports = { createInboxRouter }
