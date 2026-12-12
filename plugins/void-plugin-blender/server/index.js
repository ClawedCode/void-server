// Blender studio plugin: server entry. Touches void-server only through ctx.
// Renders bundled procedural scenes (blender/studio.py) with the owner's own Blender, headless: a toon-shaded
// character on a simple rig, a bouncing shape and an extruded title, as a PNG still or an MP4 (frames encoded
// with ffmpeg). How Blender is found and run, and what owner input can reach, is in blender.js; jobs, the
// quality gates and cancel are in renders.js. Nothing runs until the owner asks for a render.
const path = require('path')
const { useCore } = require('./errors')
const { createRunner, createBlender } = require('./blender')
const { createSettings } = require('./settings')
const { createRenders } = require('./renders')
const { createRouter } = require('./routes')

const SCRIPT = path.join(__dirname, '..', 'blender', 'studio.py')

// `options` is a test seam (a fake runner, candidate paths, executable check or ffmpeg); the loader passes none
module.exports = async function blenderPlugin (app, ctx, options = {}) {
  useCore(ctx.lib)
  const { express, media, broadcast } = ctx.services
  if (!media || !broadcast) throw new Error('void-plugin-blender needs the media and broadcast capabilities')
  const { resolveInside } = ctx.lib
  const ffmpeg = options.ffmpeg || ctx.services.ffmpegService
  const run = options.run || createRunner()

  const settings = createSettings({ file: resolveInside(ctx.dataDir, 'settings.json'), lib: ctx.lib })
  const blender = createBlender({
    getSettings: settings.get,
    run,
    ...(options.candidates ? { candidates: options.candidates } : {}),
    ...(options.isExecutable ? { isExecutable: options.isExecutable } : {})
  })
  const renders = createRenders({
    dir: resolveInside(ctx.dataDir, 'renders'),
    workRoot: resolveInside(ctx.dataDir, 'work'),
    lib: ctx.lib,
    blender,
    run,
    script: SCRIPT,
    ffmpeg,
    media,
    emit: (payload) => broadcast('render', payload),
    log: ctx.log,
    scrub: ctx.lib.scrubSecrets
  })
  await renders.init()

  app.use(ctx.apiPath, createRouter({ express, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, blender, ffmpeg, settings, renders }))
  ctx.log.info(`🎬 Blender studio API mounted at ${ctx.apiPath}`)
}
