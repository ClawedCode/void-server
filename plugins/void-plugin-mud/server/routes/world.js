// World lab routes (mounted under /api/mud, behind the plugin's owner guard):
//   staging   batch generation into staging/<id>/, review (diff + validator report), promote, discard
//   balance   world validation, headless play-through runs, run history and comparison
// Promote and discard are audited as plugin.mud.staging.promote / plugin.mud.staging.discard.
const { HttpError, assertSafeId } = require('../lib/json-store')
const { validateWorld } = require('../world/world-validator')
const { diffWorld } = require('../world/world-diff')
const { runPlaythrough, compareRuns } = require('../world/playthrough')
const { summaryOf } = require('../world/balance-store')
const { isGameInstance } = require('../world/world-generator')
const { MAX_SEED } = require('../world/batch-queue')

const worldRef = (source, id) => {
  if (source !== 'map' && source !== 'staging') throw new HttpError(400, "source must be 'map' or 'staging'")
  return { source, id: assertSafeId(id, `${source === 'map' ? 'map' : 'staging'} id`) }
}

/**
 * @param {object} deps
 * @param {object} deps.staging - staging store
 * @param {object} deps.queue - batch queue
 * @param {object} deps.worlds - world source
 * @param {object} deps.balance - balance run store
 * @param {object} deps.content - content service (maps index)
 * @param {Function} deps.audit - ctx.audit
 * @param {() => object|null} deps.workerStatus - the batch worker's status, null without the worker capability
 * @param {boolean} deps.fakeAi - the VOID_MUD_FAKE_AI test seam is on
 */
const createWorldRouter = ({ express, staging, queue, worlds, balance, content, audit, asyncRoute, aiLimit, workerStatus, fakeAi }) => {
  const router = express.Router()

  // ---- staging ----

  router.get('/staging', asyncRoute(async (req, res) => {
    res.json({ entries: (await staging.list()).reverse(), queue: await queue.status(), worker: workerStatus(), fakeAi })
  }))

  router.post('/staging/batch', aiLimit, asyncRoute(async (req, res) => {
    const entries = await queue.enqueue(req.body?.requests)
    res.status(202).json({ entries })
  }))

  // An entry, plus its validator report once generated and, while it awaits review, the diff against the library
  router.get('/staging/:id', asyncRoute(async (req, res) => {
    const entry = await staging.get(req.params.id)
    const generated = ['ready', 'promoted'].includes(entry.status)
    const report = generated ? await staging.readReport(entry.id) : null
    let diff = null
    if (entry.status === 'ready') {
      const [world, assets] = await Promise.all([staging.readWorld(entry.id), worlds.libraryAssets()])
      const current = entry.request.replaceMapId ? await content.maps.get(entry.request.replaceMapId).catch(() => null) : null
      diff = diffWorld({ map: current, assets }, world)
    }
    res.json({ entry, report, diff })
  }))

  router.post('/staging/:id/promote', asyncRoute(async (req, res) => {
    const acceptErrors = req.body?.acceptErrors === true
    const entry = await staging.promote(req.params.id, { acceptErrors })
    audit(req, 'staging.promote', entry.id, {
      mapId: entry.mapId,
      replaced: Boolean(entry.request.replaceMapId),
      rooms: entry.summary?.rooms ?? null,
      errors: entry.summary?.errors ?? null,
      acceptErrors
    })
    res.json({ entry })
  }))

  router.delete('/staging/:id', asyncRoute(async (req, res) => {
    const entry = await staging.discard(req.params.id)
    audit(req, 'staging.discard', entry.id, { status: entry.status, mapId: entry.mapId })
    res.json({ success: true })
  }))

  // ---- balance ----

  // Worlds a run can use: library maps (not games' copies), and staged worlds that have been generated
  router.get('/balance/worlds', asyncRoute(async (req, res) => {
    const [maps, entries] = await Promise.all([content.maps.index(), staging.list()])
    res.json({
      worlds: [
        ...maps.filter(m => !isGameInstance(m)).map(m => ({ source: 'map', id: m.id, name: m.name || m.id, theme: m.theme })),
        ...entries.filter(e => ['ready', 'promoted'].includes(e.status))
          .map(e => ({ source: 'staging', id: e.id, name: `Staged ${e.request.theme} (seed ${e.request.seed})`, theme: e.request.theme }))
      ]
    })
  }))

  router.get('/balance/report', asyncRoute(async (req, res) => {
    res.json({ report: validateWorld(await worlds.load(worldRef(req.query.source, req.query.id))) })
  }))

  router.get('/balance/runs', asyncRoute(async (req, res) => {
    res.json({ runs: await balance.list() })
  }))

  router.post('/balance/runs', asyncRoute(async (req, res) => {
    const { source, id, policy, seed = Date.now() % MAX_SEED, maxSteps } = req.body || {}
    const ref = worldRef(source, id)
    const world = await worlds.load(ref)
    const result = runPlaythrough({ world, policy, seed, maxSteps })
    const run = await balance.save(result, { ...ref, name: world.map.name || ref.id })
    res.status(201).json({ run })
  }))

  router.get('/balance/runs/:id', asyncRoute(async (req, res) => {
    res.json({ run: await balance.get(req.params.id) })
  }))

  router.delete('/balance/runs/:id', asyncRoute(async (req, res) => {
    await balance.remove(req.params.id)
    res.json({ success: true })
  }))

  router.get('/balance/compare', asyncRoute(async (req, res) => {
    const [a, b] = await Promise.all([balance.get(req.query.a), balance.get(req.query.b)])
    res.json({ a: summaryOf(a), b: summaryOf(b), rows: compareRuns(a, b) })
  }))

  return router
}

module.exports = { createWorldRouter }
