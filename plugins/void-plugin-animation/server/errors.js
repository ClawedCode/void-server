// Status errors built with ctx.lib.HttpError (err.status, read by the plugin router and the core error
// handler). The plugin entry binds ctx.lib once with useCore, so modules can throw them without holding ctx.
// extra fields (line, origin, reasons) are passed to the client as they are.
let HttpError = null

const useCore = (lib) => { HttpError = lib.HttpError }

const withStatus = (status) => (message, extra = {}) => {
  if (!HttpError) throw new Error('void-plugin-animation: core helpers are not bound; the plugin entry calls useCore(ctx.lib)')
  return Object.assign(new HttpError(status, message), extra)
}

module.exports = {
  useCore,
  bad: withStatus(400),
  notFound: withStatus(404),
  conflict: withStatus(409),
  unprocessable: withStatus(422)
}
