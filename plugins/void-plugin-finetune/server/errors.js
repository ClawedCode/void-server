// Status errors built with ctx.lib.HttpError (the core error handler answers with err.status). The plugin
// entry binds ctx.lib once with useCore, so modules can throw them without holding ctx.
let HttpError = null

const useCore = (lib) => { HttpError = lib.HttpError }

const withStatus = (status) => (message) => {
  if (!HttpError) throw new Error('void-plugin-finetune: core helpers are not bound; the plugin entry calls useCore(ctx.lib)')
  return new HttpError(status, message)
}

module.exports = {
  useCore,
  bad: withStatus(400),
  notFound: withStatus(404),
  conflict: withStatus(409)
}
