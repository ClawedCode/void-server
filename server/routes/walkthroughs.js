// Walkthrough API: scenarios (user + read-only plugin) and runner sessions.
// Reads are open like other core APIs; every write requires the owner key.
const { DATA_DIR } = require('../utils/data-dir')
const express = require('express')
const { asyncRoute } = require('../lib/http-error')
const { requireOwner } = require('../middleware/require-owner')
const { broadcastToOwner } = require('../utils/broadcast')
const { getLoadedPlugins } = require('../plugin-loader')
const { createWalkthroughService } = require('../services/walkthrough-service')

const defaultService = createWalkthroughService({
  dataRoot: DATA_DIR,
  getPlugins: () => getLoadedPlugins(),
  broadcast: broadcastToOwner
})

const ok = (res, data, status = 200) => res.status(status).json({ success: true, ...data })

const createRouter = (service) => {
  const router = express.Router()
  router.get('/scenarios', asyncRoute(async (req, res) => ok(res, { scenarios: service.listScenarios() })))
  router.post('/scenarios', requireOwner, asyncRoute(async (req, res) =>
    ok(res, { scenario: service.createScenario(req.body) }, 201)))
  router.get('/scenarios/:id', asyncRoute(async (req, res) => ok(res, { scenario: service.getScenario(req.params.id) })))
  router.put('/scenarios/:id', requireOwner, asyncRoute(async (req, res) =>
    ok(res, { scenario: service.updateScenario(req.params.id, req.body) })))
  router.delete('/scenarios/:id', requireOwner, asyncRoute(async (req, res) => {
    service.deleteScenario(req.params.id)
    ok(res, {})
  }))
  router.post('/scenarios/:id/duplicate', requireOwner, asyncRoute(async (req, res) =>
    ok(res, { scenario: service.duplicateScenario(req.params.id, req.body?.newId) }, 201)))

  router.get('/sessions', asyncRoute(async (req, res) => ok(res, { sessions: service.listSessions() })))
  router.post('/sessions', requireOwner, asyncRoute(async (req, res) =>
    ok(res, { session: service.createSession(req.body?.scenarioId, { loop: req.body?.loop, loopPauseSec: req.body?.loopPauseSec }) }, 201)))
  router.get('/sessions/:id', asyncRoute(async (req, res) => ok(res, { session: service.getSession(req.params.id) })))
  router.delete('/sessions/:id', requireOwner, asyncRoute(async (req, res) => {
    service.deleteSession(req.params.id)
    ok(res, {})
  }))

  for (const action of ['boot', 'start', 'pause', 'stop', 'reset']) {
    router.post(`/sessions/:id/${action}`, requireOwner, asyncRoute(async (req, res) =>
      ok(res, { session: await service.act(req.params.id, action) })))
  }
  router.post('/sessions/:id/progress', requireOwner, asyncRoute(async (req, res) =>
    ok(res, { session: await service.progress(req.params.id, req.body) })))

  return router
}

module.exports = createRouter(defaultService)
module.exports.createRouter = createRouter
