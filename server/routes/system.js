// System health and API explorer (owner-only; owner-gate covers /api/* and the router checks again).
//   GET    /api/system/health              aggregate report, one row per subsystem
//   POST   /api/system/health/dismiss/:id  hide a warning until its message changes
//   DELETE /api/system/health/dismiss/:id  show it again
//   GET    /api/system/routes              { routes }: every route with source, auth, body limit and summary
//   GET    /api/system/openapi.json        the same route graph as an OpenAPI 3.1 document
const express = require('express')
const path = require('path')
const { requireOwner } = require('../middleware/require-owner')
const { PUBLIC_ROUTES } = require('../middleware/owner-gate')
const { createHealthService } = require('../services/health-service')
const { createHealthProbes } = require('../services/health-probes')
const { createApiCatalog } = require('../services/api-catalog')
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

// The route graph is read from the app this router is mounted in (req.app), so it is always the live one.
const createSystemRoutes = ({ health = createDefaultHealthService(), catalog = createApiCatalog() } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/health', async (req, res) => {
    res.json({ success: true, ...(await health.check()) })
  })

  router.post('/health/dismiss/:id', async (req, res) => {
    res.json({ success: true, report: await health.dismiss(req.params.id) })
  })

  router.delete('/health/dismiss/:id', async (req, res) => {
    res.json({ success: true, report: await health.restore(req.params.id) })
  })

  router.get('/routes', (req, res) => {
    res.json({ success: true, routes: catalog.routes(req.app) })
  })

  router.get('/openapi.json', (req, res) => {
    res.json(catalog.openapi(req.app))
  })

  // HttpError status (400/404) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/system${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'System request failed' : err.message })
  })

  return router
}

module.exports = { createSystemRoutes, createDefaultHealthService }
