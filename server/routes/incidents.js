// Incidents API (owner only; owner-gate covers /api/* and the router checks again).
//   GET  /api/incidents              { open, recent }: open incidents and resolved/dismissed ones in retention
//   POST /api/incidents/:id/dismiss  hide an open incident; it stays dismissed until its source succeeds
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute } = require('../lib/http-error')
const { getIncidents } = require('../services/incident-service')
const defaultAudit = require('../services/audit-log')

const createIncidentRoutes = ({ incidents = getIncidents(), audit = defaultAudit } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/', asyncRoute(async (req, res) => {
    res.json({ success: true, ...(await incidents.list()) })
  }))

  router.post('/:id/dismiss', asyncRoute(async (req, res) => {
    const incident = await incidents.dismiss(req.params.id)
    audit.record(req, 'incident.dismiss', incident.id, { source: incident.source })
    res.json({ success: true, incident })
  }))

  // HttpError status (400/404) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/incidents${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'Incident request failed' : err.message })
  })

  return router
}

module.exports = { createIncidentRoutes }
