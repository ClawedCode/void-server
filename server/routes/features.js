/**
 * Features API (owner-only): the optional features of Settings › Features.
 *
 * GET /api/features        [{ id, label, description, enabled, source, locked, reason, overridden, hasData, dataPaths }]
 * PUT /api/features/:id    { enabled: true | false } stores an override; { enabled: null } clears it
 *
 * source is 'override', 'detected' or 'default' (services/feature-registry.js). Changes are audited
 * as feature.enable, feature.disable or feature.reset. Turning a feature off never deletes its data.
 */
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { HttpError, asyncRoute } = require('../lib/http-error')
const { getFeatureRegistry } = require('../services/feature-registry')

const auditAction = (enabled) => (enabled === null ? 'feature.reset' : enabled ? 'feature.enable' : 'feature.disable')

const createFeatureRoutes = ({ registry = getFeatureRegistry(), audit = require('../services/audit-log') } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/', (req, res) => {
    res.json({ success: true, features: registry.list() })
  })

  router.put('/:id', asyncRoute(async (req, res) => {
    const { id } = req.params
    if (!req.body || !Object.prototype.hasOwnProperty.call(req.body, 'enabled')) {
      throw new HttpError(400, 'Body must be { enabled: true | false | null }')
    }
    const { enabled } = req.body
    console.log(`✏️ PUT /api/features/${id} enabled=${enabled}`)
    const previous = registry.isEnabled(id)
    const feature = await registry.set(id, enabled)
    audit.record(req, auditAction(enabled), id, { enabled: feature.enabled, previous, source: feature.source })
    res.json({ success: true, feature })
  }))

  // HttpErrors (400/404/409, and 500 for an unreadable features.json) answer with their message
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    const known = err instanceof HttpError
    if (!known) console.log(`❌ ${req.method} /api/features${req.path}: ${err.message}`)
    res.status(status).json({ success: false, error: known ? err.message : 'Internal server error' })
  })

  return router
}

module.exports = { createFeatureRoutes }
