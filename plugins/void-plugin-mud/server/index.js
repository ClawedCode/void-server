// MUD game-master plugin: server entry. Touches void-server only through ctx.
const path = require('path')
const { dataDirs } = require('./data-dirs')
const { seedIfEmpty } = require('./seed')
const { createContentService } = require('./services/content-service')
const { createLibraryRouter } = require('./routes/library')
const { createPlayerService } = require('./services/player-service')
const { createPlayersRouter } = require('./routes/players')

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

  // Task 14 replaces this with the real stage runner
  const generate = async () => { throw new ctx.lib.HttpError(503, 'AI stages not configured yet') }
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
