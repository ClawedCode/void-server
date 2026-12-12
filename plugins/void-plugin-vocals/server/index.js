// Vocals plugin: server entry. Touches void-server only through ctx.
// Speaks text with a local TTS engine (macOS say, espeak-ng or piper; see engines.js for how they are run),
// optionally vocodes the speech onto a synth or library carrier (vocoder.js, carrier.js), and saves finished
// takes into the audio library through the audio capability. Nothing runs until the owner asks for a take.
const { useCore } = require('./errors')
const { createEngines } = require('./engines')
const { createSettings } = require('./settings')
const { createTakes } = require('./takes')
const { createRouter } = require('./routes')

// `engineOptions` is a test seam (a fake runner, PATH lookup, platform or temp root); the loader passes none
module.exports = async function vocalsPlugin (app, ctx, engineOptions = {}) {
  useCore(ctx.lib)
  const { express, audio, broadcast } = ctx.services
  if (!audio || !broadcast) throw new Error('void-plugin-vocals needs the audio and broadcast capabilities')
  const { resolveInside } = ctx.lib

  const settings = createSettings({ file: resolveInside(ctx.dataDir, 'settings.json'), lib: ctx.lib })
  const engines = createEngines({ getSettings: settings.get, ...engineOptions })
  const takes = createTakes({
    dir: resolveInside(ctx.dataDir, 'takes'),
    lib: ctx.lib,
    engines,
    audio,
    emit: (payload) => broadcast('take', payload),
    log: ctx.log,
    scrub: ctx.lib.scrubSecrets
  })
  await takes.init()

  app.use(ctx.apiPath, createRouter({ express, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, engines, settings, takes, audio }))
  ctx.log.info(`🎤 Vocals API mounted at ${ctx.apiPath}`)
}
