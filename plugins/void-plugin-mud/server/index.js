// MUD game-master plugin: server entry. Touches void-server only through ctx.
const path = require('path')
const { dataDirs } = require('./data-dirs')
const { seedIfEmpty } = require('./seed')

const STARTER_DIR = path.join(__dirname, '..', 'starter')

module.exports = async function mudPlugin(app, ctx) {
  const { express } = ctx.services
  const dirs = dataDirs(ctx)

  const seeded = await seedIfEmpty(dirs, STARTER_DIR)
  if (seeded.length) ctx.log.info(`🌱 Seeded ${seeded.length} starter files into ${dirs.root}`)

  const router = express.Router()
  router.use(ctx.guards.requireOwner)
  router.use(express.json({ limit: '4mb' }))

  // Applied by later tasks to every LLM and render route
  const aiLimit = ctx.lib.rateLimit({ windowMs: 60_000, max: 30 })

  app.use(ctx.apiPath, router)
  ctx.log.info(`🗡️ MUD API mounted at ${ctx.apiPath}`)
}
