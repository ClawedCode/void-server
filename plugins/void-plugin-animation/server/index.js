// Animation plugin: server entry. Touches void-server only through ctx (media, ipfs, ai and broadcast
// capabilities). Skills and assets are read once at load; invalid ones are listed by GET /status, never fatal.
// VOID_ANIMATION_FAKE_REVIEW=1 (unset by default, for browser checks on a throwaway server) makes AI reviews
// use support/fake-review.js instead of any AI preset.
const fs = require('fs')
const path = require('path')
const { useCore } = require('./errors')
const { loadAssetLibrary } = require('./assets')
const { loadSkills } = require('./skills')
const { createCreationStore } = require('./creations')
const { createWorkspace } = require('./workspace')
const { createReviewer } = require('./reviewer')
const { createRouter } = require('./routes')

const FAKE_REVIEW = path.join(__dirname, '..', 'support', 'fake-review.js')

module.exports = async function animationPlugin (app, ctx) {
  useCore(ctx.lib)
  const { express, media, ipfs, ai } = ctx.services
  if (!media || !ipfs || !ai) throw new Error('void-plugin-animation needs the media, ipfs and ai capabilities')
  const fakeReview = process.env.VOID_ANIMATION_FAKE_REVIEW === '1' && fs.existsSync(FAKE_REVIEW)
  if (fakeReview) ctx.log.warn('⚠️ VOID_ANIMATION_FAKE_REVIEW=1: AI reviews use the test reviewer and coder, not the AI provider')
  const fake = fakeReview ? require(FAKE_REVIEW).createFakeReview() : null
  const reviewMedia = fake ? { ...media, ...fake.media } : media
  const reviewAi = fake ? fake.ai : ai

  const library = loadAssetLibrary()
  const { skills, invalid } = loadSkills(undefined, { library })
  library.errors.forEach(e => ctx.log.warn(`⚠️ Asset ${e.file} skipped: ${e.message}`))
  invalid.forEach(s => ctx.log.warn(`⚠️ Skill ${s.dir} skipped: ${s.errors.join('; ')}`))

  const store = createCreationStore({ dir: ctx.dataDir, lib: ctx.lib })
  let reviewer = null
  const workspace = createWorkspace({
    media,
    ipfs,
    store,
    skills,
    invalidSkills: invalid,
    library,
    endStaleReview: (creation) => reviewer.endStale(creation.id)
  })
  reviewer = createReviewer({
    store,
    media: reviewMedia,
    ai: reviewAi,
    skills,
    parseJson: ctx.lib.parseJsonFromModel,
    withLock: ctx.lib.withLock,
    broadcast: ctx.services.broadcast,
    find: workspace.get,
    log: ctx.log
  })
  const reviewPresets = () => ({ vision: reviewMedia.visionPresets(), coder: reviewAi.presets() })

  app.use(ctx.apiPath, createRouter({
    express, workspace, reviewer, reviewPresets, fakeReview, ipfs, lib: ctx.lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, log: ctx.log
  }))
  ctx.log.info(`🎨 Animation API mounted at ${ctx.apiPath}: ${skills.size} skill(s), ${library.assets.size} asset(s)`)
}
