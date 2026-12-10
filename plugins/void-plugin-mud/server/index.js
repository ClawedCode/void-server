// MUD game-master plugin: server entry. Touches void-server only through ctx.
const path = require('path')
const { dataDirs } = require('./data-dirs')
const { seedIfEmpty } = require('./seed')
const { createContentService } = require('./services/content-service')
const { createLibraryRouter } = require('./routes/library')
const { createPlayerService } = require('./services/player-service')
const { createPlayersRouter } = require('./routes/players')
const { createRunStage } = require('./ai/run-stage')

const STARTER_DIR = path.join(__dirname, '..', 'starter')

module.exports = async function mudPlugin(app, ctx) {
  const { express } = ctx.services
  const dirs = dataDirs(ctx)

  const seeded = await seedIfEmpty(dirs, STARTER_DIR)
  if (seeded.length) ctx.log.info(`🌱 Seeded ${seeded.length} starter files into ${dirs.root}`)

  const router = express.Router()
  router.use(ctx.guards.requireOwner)
  router.use(express.json({ limit: '4mb' }))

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
    broadcast: ctx.services.broadcast,
    aiLimit
  }))

  router.use('/players', createPlayersRouter({
    express,
    service: createPlayerService({ dirs }),
    asyncRoute: ctx.lib.asyncRoute,
    broadcast: ctx.services.broadcast
  }))

  app.use(ctx.apiPath, router)
  ctx.log.info(`🗡️ MUD API mounted at ${ctx.apiPath}`)
}
