/**
 * Memory review inbox routes, mounted at /api/memories/inbox (owner-only like all of /api)
 *
 * GET  /                 pending items, count, cap and settings; with record items also recordBurns: { mint, weights: { cid: weight } }
 * GET  /settings         { autoApproveModel }
 * PUT  /settings         { autoApproveModel: boolean }
 * POST /:id/approve      { content?, category?, scope? } owner edits, then write to the graph
 * POST /:id/dismiss      drop the item (a hash tombstone stops it being held again soon)
 * POST /bulk             { action: 'approve' | 'dismiss', ids: [...] }
 *
 * Approvals, dismissals and settings changes are audited with ids and counts only, never memory text.
 */

const express = require('express')
const { HttpError } = require('../lib/http-error')
const { getMemoryInbox, isInboxId, validateBulk } = require('../services/memory-inbox')
const audit = require('../services/audit-log')

const itemId = (req) => {
  if (!isInboxId(req.params.id)) throw new HttpError(400, 'id must be an inbox id (inbox_ followed by 16 hex digits)')
  return req.params.id
}

// The verified burn of each record item (ADR 0027), from the burn ledger alone (no Solana RPC). A ledger that cannot be
// read leaves the list as it is, with an error in place of the weights.
const recordBurnsOf = async (items, burnService) => {
  const cids = [...new Set(items.filter((i) => i.kind === 'record' && typeof i.source?.cid === 'string').map((i) => i.source.cid))]
  if (cids.length === 0) return null
  return Promise.resolve()
    .then(() => {
      const burns = burnService()
      return Promise.all([burns.weights(cids), burns.getSettings()])
    })
    .then(
      ([weights, settings]) => ({ mint: settings.mint, weights: Object.fromEntries(weights) }),
      (err) => {
        console.log(`⚠️ Memory inbox: record burns could not be read (${err?.code || err?.name || 'error'})`)
        return { error: 'Record burns could not be read' }
      }
    )
}

function createInboxRouter({ inbox, audit: auditLog = audit, burns } = {}) {
  const router = express.Router()
  const service = () => inbox || getMemoryInbox()
  const burnService = () => burns || require('../services/federation/records/record-burns').getRecordBurns()

  router.get('/', async (req, res) => {
    const list = await service().list()
    const recordBurns = await recordBurnsOf(list.items, burnService)
    res.json({ success: true, ...list, ...(recordBurns && { recordBurns }) })
  })

  router.get('/settings', async (req, res) => {
    res.json({ success: true, settings: await service().getSettings() })
  })

  router.put('/settings', async (req, res) => {
    if (typeof req.body?.autoApproveModel !== 'boolean') throw new HttpError(400, 'autoApproveModel must be true or false')
    const settings = await service().updateSettings({ autoApproveModel: req.body.autoApproveModel })
    auditLog.record(req, 'memory.inbox.settings', null, { autoApproveModel: settings.autoApproveModel })
    res.json({ success: true, settings })
  })

  router.post('/bulk', async (req, res) => {
    const body = validateBulk(req.body)
    const result = await service().bulk(body)
    const doneIds = result.done.map(d => d.id)
    auditLog.record(req, 'memory.inbox.bulk', null, { action: body.action, ids: doneIds, done: doneIds.length, failed: result.failed.length })
    res.json({ success: true, ...result })
  })

  router.post('/:id/approve', async (req, res) => {
    const id = itemId(req)
    const result = await service().approve(id, req.body || {})
    auditLog.record(req, 'memory.inbox.approve', id, { memoryId: result.memory.id, kind: result.kind, edited: result.edited })
    res.json({ success: true, ...result })
  })

  router.post('/:id/dismiss', async (req, res) => {
    const id = itemId(req)
    const result = await service().dismiss(id)
    auditLog.record(req, 'memory.inbox.dismiss', id, { kind: result.kind })
    res.json({ success: true, ...result })
  })

  return router
}

module.exports = { createInboxRouter }
