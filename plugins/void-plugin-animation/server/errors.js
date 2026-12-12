// Status errors built with ctx.lib.HttpError (err.status, read by the plugin router and the core error
// handler), and the core id check. The plugin entry binds ctx.lib once with useCore, so modules can use
// them without holding ctx. extra fields (line, origin, reasons) are passed to the client as they are.
let core = null

const useCore = (lib) => { core = lib }

const bound = () => {
  if (!core) throw new Error('void-plugin-animation: core helpers are not bound; the plugin entry calls useCore(ctx.lib)')
  return core
}

const withStatus = (status) => (message, extra = {}) => Object.assign(new (bound().HttpError)(status, message), extra)

module.exports = {
  useCore,
  isSafeId: (id) => bound().isSafeId(id),
  bad: withStatus(400),
  notFound: withStatus(404),
  conflict: withStatus(409),
  unprocessable: withStatus(422)
}
