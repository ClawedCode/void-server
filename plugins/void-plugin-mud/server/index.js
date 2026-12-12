// MUD game-master plugin: server entry. Touches void-server only through ctx.
const fs = require('fs')
const path = require('path')
const { useCore } = require('./lib/json-store')
const { dataDirs } = require('./data-dirs')
const { seedIfEmpty } = require('./seed')
const { createContentService } = require('./services/content-service')
const { createLibraryRouter } = require('./routes/library')
const { createPlayerService } = require('./services/player-service')
const { createPlayersRouter } = require('./routes/players')
const { createRunStage } = require('./ai/run-stage')
const { createTurnNarrator } = require('./services/turn-narrator')
const { createValidator } = require('./engine/validator')
const { createGameRepository } = require('./services/game-repository')
const { createGameFactory } = require('./services/game-factory')
const { createOrchestrator } = require('./services/orchestrator')
const { createGamesRouter } = require('./routes/games')
const { createHtmlGenerator } = require('./services/html-generator')
const { createRendersRouter } = require('./routes/renders')
const { createStagingStore } = require('./world/staging-store')
const { createWorldSource } = require('./world/world-source')
const { createWorldGenerator, createRequestCheck } = require('./world/world-generator')
const { createBatchQueue } = require('./world/batch-queue')
const { createBalanceStore } = require('./world/balance-store')
const { validateWorld } = require('./world/world-validator')
const { createWorldRouter } = require('./routes/world')

const STARTER_DIR = path.join(__dirname, '..', 'starter')
const FAKE_WORLD_AI = path.join(__dirname, '..', 'tests', 'support', 'fake-world-ai.js')

module.exports = async function mudPlugin(app, ctx) {
  useCore(ctx.lib)
  const { express } = ctx.services
  const dirs = dataDirs(ctx)

  const seeded = await seedIfEmpty(dirs, STARTER_DIR)
  if (seeded.length) ctx.log.info(`🌱 Seeded ${seeded.length} starter files into data/${path.basename(dirs.root)}`)

  const router = express.Router()
  router.use(ctx.guards.requireOwner)
  // Core parses bodies first using the manifest bodyLimit (4mb, for avatar uploads); this
  // parser only runs when the router is mounted without core (it skips already-parsed bodies)
  router.use(express.json({ limit: '4mb' }))

  // Owner-room events; a no-op when the broadcast capability is not granted
  const broadcast = ctx.services.broadcast || (() => {})

  // Applied to every LLM and render route
  const aiLimit = ctx.lib.rateLimit({ windowMs: 60_000, max: 30 })

  const runStage = ctx.services.ai
    ? createRunStage({ ai: ctx.services.ai })
    : async () => { throw new ctx.lib.HttpError(503, 'AI provider unavailable: ai capability not granted') }

  // Library content (items, clues, encounters, locations, invitations, affinity enrichment):
  // the content service builds the full prompt; it runs on the light tier
  const generate = ({ prompt }) => runStage('mudContentGenerate', { prompt })
  const content = createContentService({ dirs, generate })
  router.use('/library', createLibraryRouter({
    express,
    service: content,
    asyncRoute: ctx.lib.asyncRoute,
    broadcast,
    aiLimit
  }))

  const players = createPlayerService({ dirs })
  router.use('/players', createPlayersRouter({
    express,
    service: players,
    asyncRoute: ctx.lib.asyncRoute,
    broadcast
  }))

  // Games; every saved turn is rendered to a turn card (HTML always, PNG when the renderer runs)
  const repo = createGameRepository({ dirs, lib: ctx.lib })
  const narrator = createTurnNarrator({ runStage })
  const cards = createHtmlGenerator({ repo, content, players, dirs, render: ctx.services.render, log: ctx.log })
  const orchestrator = createOrchestrator({
    repo,
    narrator,
    validator: createValidator({ runStage }),
    renderer: cards,
    broadcast,
    content,
    players,
    runStage,
    log: ctx.log
  })
  router.use('/games', createGamesRouter({
    express,
    factory: createGameFactory({ content, players, repo, narrator }),
    orchestrator,
    repo,
    asyncRoute: ctx.lib.asyncRoute,
    broadcast,
    aiLimit,
    assertSafeId: ctx.lib.assertSafeId
  }))
  router.use('/games', createRendersRouter({
    express,
    generator: cards,
    asyncRoute: ctx.lib.asyncRoute,
    aiLimit,
    assertSafeId: ctx.lib.assertSafeId
  }))

  // World lab: batch generation into staging (run by the worker), world validation, balance play-throughs.
  // Test seam, off unless set: batch generation answers with a fixed test dressing instead of the AI provider
  const fakeAi = process.env.VOID_MUD_FAKE_AI === '1' && fs.existsSync(FAKE_WORLD_AI)
  if (fakeAi) ctx.log.warn('⚠️ VOID_MUD_FAKE_AI=1: batch world generation uses the test AI, not the AI provider')
  const staging = createStagingStore({ dirs, lib: ctx.lib })
  const worlds = createWorldSource({ content, staging })
  const queue = createBatchQueue({
    store: staging,
    generate: createWorldGenerator({
      content,
      worlds,
      runStage: fakeAi ? createRunStage({ ai: require(FAKE_WORLD_AI) }) : runStage,
      parseJson: ctx.lib.parseJsonFromModel
    }),
    validate: async (world) => validateWorld({ map: world.map, assets: worlds.withOwn(await worlds.libraryAssets(), world.assets) }),
    checkRequest: createRequestCheck(content),
    log: ctx.log
  })
  const { worker } = ctx.services
  if (worker) worker.register({ start: () => queue.start(), stop: () => queue.stop() })
  else await queue.start()
  router.use(createWorldRouter({
    express,
    staging,
    queue,
    worlds,
    balance: createBalanceStore({ dir: dirs.balanceDir, lib: ctx.lib }),
    content,
    audit: ctx.audit,
    asyncRoute: ctx.lib.asyncRoute,
    aiLimit,
    workerStatus: () => (worker ? worker.status() : null),
    fakeAi
  }))

  app.use(ctx.apiPath, router)
  ctx.log.info(`🗡️ MUD API mounted at ${ctx.apiPath}`)
}
