// Animation plugin: server entry. Touches void-server only through ctx (media and ipfs capabilities).
// Skills and assets are read once at load; invalid ones are listed by GET /status, never fatal.
const { useCore } = require('./errors')
const { loadAssetLibrary } = require('./assets')
const { loadSkills } = require('./skills')
const { createCreationStore } = require('./creations')
const { createWorkspace } = require('./workspace')
const { createRouter } = require('./routes')

module.exports = async function animationPlugin (app, ctx) {
  useCore(ctx.lib)
  const { express, media, ipfs } = ctx.services
  if (!media || !ipfs) throw new Error('void-plugin-animation needs the media and ipfs capabilities')

  const library = loadAssetLibrary()
  const { skills, invalid } = loadSkills(undefined, { library })
  library.errors.forEach(e => ctx.log.warn(`⚠️ Asset ${e.file} skipped: ${e.message}`))
  invalid.forEach(s => ctx.log.warn(`⚠️ Skill ${s.dir} skipped: ${s.errors.join('; ')}`))

  const workspace = createWorkspace({
    media,
    ipfs,
    store: createCreationStore({ dir: ctx.dataDir, lib: ctx.lib }),
    skills,
    invalidSkills: invalid,
    library
  })

  app.use(ctx.apiPath, createRouter({ express, workspace, ipfs, lib: ctx.lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, log: ctx.log }))
  ctx.log.info(`🎨 Animation API mounted at ${ctx.apiPath}: ${skills.size} skill(s), ${library.assets.size} asset(s)`)
}
