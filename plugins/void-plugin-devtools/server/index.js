// Devtools plugin: server entry. Owner-only operations on the machine and checkout void-server runs from:
// processes of the server's own user (list, SIGTERM/SIGKILL with protections), git for the checkout (status, diff,
// stage, unstage, commit) and an agent console that runs the owner's CLI harness presets in the checkout through
// the shared harness runner (checkout capability). Commands run with execFile and fixed argument arrays only.
const { createRunner } = require('./exec')
const { createProcesses } = require('./processes')
const { createGit } = require('./git')
const { createAgentSessions } = require('./sessions')
const { createRouter } = require('./routes')

module.exports = async function devtoolsPlugin (app, ctx) {
  const { express, checkout } = ctx.services
  if (!checkout) throw new Error('void-plugin-devtools needs the checkout capability')
  const run = createRunner()
  const sessions = createAgentSessions({ dir: ctx.lib.resolveInside(ctx.dataDir, 'sessions'), checkout, lib: ctx.lib })
  await sessions.init()
  if (checkout.isTestCheckout) ctx.log.warn(`⚠️ VOID_TEST_CHECKOUT_DIR is set: git and the agent console use ${checkout.root}, not this checkout`)
  app.use(ctx.apiPath, createRouter({
    express,
    processes: createProcesses({ run }),
    git: createGit({ root: checkout.root, run }),
    sessions,
    checkout,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner
  }))
  ctx.log.info(`🛠️ Devtools API mounted at ${ctx.apiPath}`)
}
