// System health API (owner-only; owner-gate covers /api/* and the router checks again).
//   GET    /api/system/health              aggregate report, one row per subsystem
//   POST   /api/system/health/dismiss/:id  hide a warning until its message changes
//   DELETE /api/system/health/dismiss/:id  show it again
const express = require('express')
const path = require('path')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute } = require('../lib/http-error')
const { PUBLIC_ROUTES } = require('../middleware/owner-gate')
const { createHealthService } = require('../services/health-service')
const { createHealthProbes } = require('../services/health-probes')
const { getFeatureRegistry } = require('../services/feature-registry')
const { readGitInfo } = require('../lib/git-info')
const { dataPath } = require('../utils/data-dir')

const ROOT = path.join(__dirname, '../..')

// Version from package.json plus the checked-out commit, read once per process.
let versionInfo = null
const getVersion = () => {
  if (!versionInfo) {
    const { version } = require('../../package.json')
    versionInfo = { version, ...(readGitInfo(ROOT) || { commit: null, shortCommit: null, branch: null }) }
  }
  return versionInfo
}

const publicRouteList = () => PUBLIC_ROUTES.map(([methods, pattern]) => ({
  methods: methods === '*' ? ['*'] : methods,
  pattern: pattern.source
}))

const createDefaultHealthService = ({ bootstrap = false } = {}) => createHealthService({
  probes: createHealthProbes({ bootstrap }),
  dismissedFile: dataPath('health', 'dismissed.json'),
  getVersion,
  publicRoutes: publicRouteList(),
  features: getFeatureRegistry()
})

const createSystemRoutes = ({ health = createDefaultHealthService() } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/health', asyncRoute(async (req, res) => {
    res.json({ success: true, ...(await health.check()) })
  }))

  router.post('/health/dismiss/:id', asyncRoute(async (req, res) => {
    res.json({ success: true, report: await health.dismiss(req.params.id) })
  }))

  router.delete('/health/dismiss/:id', asyncRoute(async (req, res) => {
    res.json({ success: true, report: await health.restore(req.params.id) })
  }))

  // HttpError status (400/404) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/system${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'Health check failed' : err.message })
  })

  return router
}

module.exports = { createSystemRoutes, createDefaultHealthService }
