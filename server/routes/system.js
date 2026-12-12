// System health and API explorer (owner-only; owner-gate covers /api/* and the router checks again).
//   GET    /api/system/health              aggregate report, one row per subsystem
//   POST   /api/system/health/dismiss/:id  hide a warning until its message changes
//   DELETE /api/system/health/dismiss/:id  show it again
//   GET    /api/system/routes              { routes }: every route with source, auth, body limit and summary
//   GET    /api/system/openapi.json        the same route graph as an OpenAPI 3.1 document
//   GET    /api/system/exposure            bind address, reachable interfaces, TLS, auth and warnings
//   GET    /api/system/tailscale           Tailscale CLI state and the HTTPS (serve) state
//   POST   /api/system/tailscale/serve     turn Tailscale HTTPS on (audited)
//   DELETE /api/system/tailscale/serve     turn it off (audited)
const express = require('express')
const path = require('path')
const { requireOwner } = require('../middleware/require-owner')
const { publicRoutes } = require('../middleware/owner-gate')
const { createHealthService } = require('../services/health-service')
const { createHealthProbes } = require('../services/health-probes')
const { createApiCatalog } = require('../services/api-catalog')
const { createExposureService } = require('../services/exposure-service')
const { createTailscaleService } = require('../services/tailscale-service')
const { tailscaleTestSeam } = require('../services/tailscale-fake')
const { getFeatureRegistry } = require('../services/feature-registry')
const { readGitInfo } = require('../lib/git-info')
const { dataPath } = require('../utils/data-dir')
const audit = require('../services/audit-log')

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

// Read at each report: in-tree plugins open and close their public routes as they load and are disabled
const publicRouteList = () => publicRoutes().map(([methods, pattern]) => ({
  methods: methods === '*' ? ['*'] : methods,
  pattern: pattern.source
}))

const createDefaultHealthService = ({ bootstrap = false } = {}) => createHealthService({
  probes: createHealthProbes({ bootstrap }),
  dismissedFile: dataPath('health', 'dismissed.json'),
  getVersion,
  publicRoutes: publicRouteList,
  features: getFeatureRegistry()
})

// The exposure report and Tailscale HTTPS for the server listening on bindHost:port. listenAddress() is the
// http server's address() (null before it listens). VOID_TAILSCALE_FAKE swaps in a simulated CLI for tests.
const createDefaultNetworkServices = ({ listenAddress, port, bindHost }) => {
  const currentPort = () => listenAddress()?.port ?? port
  const tailscale = createTailscaleService({ port: currentPort, ...tailscaleTestSeam(currentPort) })
  const exposure = createExposureService({ listenAddress, port, bindHost, tailscaleStatus: tailscale.status })
  return { exposure, tailscale }
}

// The route graph is read from the app this router is mounted in (req.app), so it is always the live one.
// exposure and tailscale come from createDefaultNetworkServices; their routes exist only when given.
const createSystemRoutes = ({ health = createDefaultHealthService(), catalog = createApiCatalog(), exposure, tailscale } = {}) => {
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

  if (exposure) {
    router.get('/exposure', async (req, res) => {
      res.json({ success: true, ...(await exposure.report()) })
    })
  }

  if (tailscale) {
    router.get('/tailscale', async (req, res) => {
      res.json({ success: true, status: await tailscale.status() })
    })

    // Audited whether it worked or not: target is the tailnet name, detail the port and outcome.
    const serveRoute = (action) => async (req, res) => {
      const result = await tailscale[action]().catch(err => {
        audit.record(req, `tailscale.serve.${action}`, null, { success: false, status: err.status || 500 })
        throw err
      })
      audit.record(req, `tailscale.serve.${action}`, result.hostname, { success: true, port: result.port, changed: result.changed })
      res.json({ success: true, status: result })
    }
    router.post('/tailscale/serve', serveRoute('enable'))
    router.delete('/tailscale/serve', serveRoute('disable'))
  }

  // HttpError status (400/404/409/502/504) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/system${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'System request failed' : err.message })
  })

  return router
}

module.exports = { createSystemRoutes, createDefaultHealthService, createDefaultNetworkServices }
