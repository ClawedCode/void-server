// Named secrets (owner only). Responses carry metadata only: no route ever returns a value.
//   GET    /api/secrets        -> { secrets: [{ name, description, createdAt, updatedAt }] }
//   PUT    /api/secrets/:name  { value, description? } -> { secret: metadata }
//   DELETE /api/secrets/:name
// :name is a core name or, URL-encoded, "<plugin>/<name>" to manage a plugin's secret.
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute } = require('../lib/http-error')
const { errorHandler } = require('../middleware/error-handler')
const defaultSecrets = require('../services/secrets-service')
const defaultAudit = require('../services/audit-log')

const createSecretsRoutes = ({ secrets = defaultSecrets, audit = defaultAudit } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/', asyncRoute(async (req, res) => {
    res.json({ success: true, secrets: await secrets.list() })
  }))

  router.put('/:name', asyncRoute(async (req, res) => {
    const { value, description } = req.body || {}
    const secret = await secrets.set(req.params.name, value, { description })
    await audit.record(req, 'secret.set', secret.name)
    console.log(`🔐 Secret saved: ${secret.name}`)
    res.json({ success: true, secret })
  }))

  router.delete('/:name', asyncRoute(async (req, res) => {
    if (!await secrets.delete(req.params.name)) {
      return res.status(404).json({ success: false, error: 'Secret not found' })
    }
    await audit.record(req, 'secret.delete', req.params.name)
    console.log(`🗑️ Secret deleted: ${req.params.name}`)
    res.json({ success: true })
  }))

  // Validation errors (HttpError 400) answer with their message; anything else is a generic 500.
  router.use(errorHandler)

  return router
}

module.exports = createSecretsRoutes()
module.exports.createSecretsRoutes = createSecretsRoutes
