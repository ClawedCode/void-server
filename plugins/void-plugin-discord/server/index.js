// Discord presence plugin: server entry. Touches void-server only through ctx.
// The bot runs as the plugin's worker (worker capability): the loader starts it after load while the
// plugin is enabled and the plugin-workers feature is on, and stops it on disable, reload and shutdown.
// With the bus capability it hears the livecode plugin's session-opened event and can announce it.
const { createRuntime } = require('./runtime')
const { createRouter } = require('./routes')

module.exports = async function discordPlugin (app, ctx) {
  const { express, ai, secrets, notify, worker, bus } = ctx.services
  if (!ai || !secrets || !worker) throw new Error('void-plugin-discord needs the ai, secrets and worker capabilities')

  const runtime = await createRuntime({
    dataDir: ctx.dataDir,
    mountPath: ctx.mountPath,
    lib: ctx.lib,
    ai,
    secrets,
    notify,
    log: ctx.log
  })

  worker.register({ start: runtime.start, stop: runtime.stop })

  // Bus events reach the plugin whether or not its worker runs; the runtime skips them (archived) while stopped
  bus?.on('livecode.session-opened', (session) => runtime.announceSession(session))

  app.use(ctx.apiPath, createRouter({
    express,
    runtime,
    ai,
    lib: ctx.lib,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner,
    workerStatus: worker.status
  }))
  ctx.log.info(`🤖 Discord presence API mounted at ${ctx.apiPath}`)
}
